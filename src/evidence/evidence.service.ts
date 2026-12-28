import { HttpStatus, Inject, Injectable, Optional } from '@nestjs/common';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import { AuditService } from '../audit/audit.service.js';
import { SecurityEventService } from '../audit/security-event.service.js';
import { APP_CONFIG, AppConfig } from '../common/config.js';
import { ApiError, badRequest, conflict, forbidden, notFound } from '../common/errors.js';
import { newId } from '../common/ids.js';
import { Db, type Tx } from '../database/db.service.js';
import { assertDifferentActors, AuthzService, coversOrg } from '../iam/authz.service.js';
import { NotificationService } from '../notifications/notifications.js';
import { AS_IS, CONVERTIBLE, PREVIEW_CONVERTER, PreviewConverter } from './preview.js';
import { BLOB_STORE, BlobStore, SCANNER, Scanner, sha256 } from './storage.js';

/** Objects evidence can attach to: where their org unit and their responsible person live. */
const OBJECTS: Record<string, { table: string; owner: string }> = {
  RISK: { table: 'risk', owner: 'owner_id' },
  CONTROL: { table: 'control', owner: 'owner_id' },
  CONTROL_TEST: { table: 'control_test', owner: 'tester_id' },
  ACTION_PLAN: { table: 'action_plan', owner: 'owner_id' },
  ISSUE: { table: 'issue', owner: 'owner_id' },
  AUDIT_WORKPAPER: { table: 'audit_workpaper', owner: 'preparer_id' },
  POLICY: { table: 'policy', owner: 'owner_id' },
  // ESG figures (ESG-02): the person asked for the value attaches its evidence.
  ESG_VALUE: { table: 'esg_value', owner: 'owner_id' },
};
export const EVIDENCE_OBJECTS = Object.keys(OBJECTS) as [string, ...string[]];

const ALLOWED: Record<string, string[]> = {
  'application/pdf': ['pdf'],
  'image/png': ['png'],
  'image/jpeg': ['jpg', 'jpeg'],
  'text/plain': ['txt', 'log'],
  'text/csv': ['csv'],
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': ['docx'],
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': ['xlsx'],
  'application/vnd.openxmlformats-officedocument.presentationml.presentation': ['pptx'],
  'message/rfc822': ['eml'],
};

export const requestCreate = z.object({
  objectType: z.enum(EVIDENCE_OBJECTS),
  objectId: z.string().uuid(),
  title: z.string().trim().min(3).max(300),
  description: z.string().max(4000).optional(),
  assigneeId: z.string().uuid(),
  dueDate: z.iso.date(),
});

export interface UploadedFile {
  originalname: string;
  mimetype: string;
  buffer: Buffer;
  size: number;
}

interface Doc { id: string; title: string; objectType: string; objectId: string; orgUnitId: string; currentVersion: number; retentionUntil: string | null; legalHold: boolean; status: string; createdBy: string }
const DCOLS = 'd.id, d.title, d.object_type, d.object_id, d.org_unit_id, d.current_version, d.retention_until, d.legal_hold, d.status, d.created_by, d.created_at';

@Injectable()
export class EvidenceService {
  constructor(
    @Inject(APP_CONFIG) private readonly cfg: AppConfig,
    @Inject(BLOB_STORE) private readonly store: BlobStore,
    @Inject(SCANNER) private readonly scanner: Scanner,
    @Optional() @Inject(PREVIEW_CONVERTER) private readonly converter: PreviewConverter | null,
    private readonly audit: AuditService,
    private readonly events: SecurityEventService,
    private readonly authz: AuthzService,
    private readonly notifications: NotificationService,
    private readonly db: Db,
  ) {}

  /** Security events about refused operations are written in their own transaction, so the refusal cannot roll them back. */
  private async securityEvent(q: Tx, type: Parameters<SecurityEventService['record']>[1], detail: Record<string, unknown>) {
    await this.db.txAs(q.tenantId!, q.userId, (own) => this.events.record(own, type, detail));
  }

  /** Org unit and responsible person of the object evidence attaches to. */
  async target(q: Tx, objectType: string, objectId: string) {
    const o = OBJECTS[objectType];
    if (!o) throw badRequest('invalid_object_type', `Evidence cannot attach to ${objectType}`);
    const row = await q.one<{ orgUnitId: string; ownerId: string }>(`SELECT org_unit_id, ${o.owner} AS owner_id FROM ${o.table} WHERE id = $1`, [objectId]);
    if (!row) throw notFound(objectType.toLowerCase().replace('_', ' '));
    return row;
  }

  private async canUpload(q: Tx, user: string, t: { orgUnitId: string; ownerId: string }) {
    if (t.ownerId === user && (await this.authz.has(q, user, 'EVIDENCE', 'UPLOAD'))) return;
    const assignee = await q.one("SELECT 1 FROM evidence_request WHERE assignee_id = $1 AND org_unit_id = $2 AND status IN ('open', 'rejected')", [user, t.orgUnitId]);
    if (assignee && (await this.authz.has(q, user, 'EVIDENCE', 'UPLOAD'))) return;
    await this.authz.assert(q, user, 'EVIDENCE', 'UPLOAD', { orgUnitId: t.orgUnitId });
  }

  /** Validates type and size, scans, hashes and stores a file; infected files are refused and logged. */
  private async storeFile(q: Tx, file: UploadedFile | undefined, documentId: string, version: number) {
    if (!file?.buffer) throw badRequest('file_required', 'Attach a file in the "file" field');
    const max = this.cfg.MAX_UPLOAD_MB * 1024 * 1024;
    if (file.size > max) throw new ApiError(HttpStatus.PAYLOAD_TOO_LARGE, 'file_too_large', `Files can be at most ${this.cfg.MAX_UPLOAD_MB} MB`);
    const ext = file.originalname.split('.').pop()?.toLowerCase() ?? '';
    if (!ALLOWED[file.mimetype]?.includes(ext)) throw new ApiError(HttpStatus.UNSUPPORTED_MEDIA_TYPE, 'file_type_not_allowed', 'Allowed: PDF, images, text, CSV, Office documents and email files');
    let scan: Awaited<ReturnType<Scanner['scan']>>;
    try {
      scan = await this.scanner.scan(file.buffer);
    } catch (err) {
      // Fail closed: no file is stored unscanned because the scanner is down.
      throw new ApiError(HttpStatus.SERVICE_UNAVAILABLE, 'scanner_unavailable', `The malware scanner is unavailable; try again shortly (${(err as Error).message})`);
    }
    if (scan === 'infected') {
      await this.securityEvent(q, 'evidence.malware_blocked', { filename: file.originalname.slice(0, 200), sha256: sha256(file.buffer) });
      throw new ApiError(HttpStatus.UNPROCESSABLE_ENTITY, 'malware_detected', 'The file was blocked by the malware scanner');
    }
    // Storage quota per tenant (tenant.limits.storageBytes, else STORAGE_QUOTA_BYTES). The advisory
    // lock makes concurrent uploads of one tenant check the quota one at a time.
    await q.query("SELECT pg_advisory_xact_lock(hashtextextended($1::text || ':storage', 9))", [q.tenantId]);
    const quota = await q.one<{ used: string; limit: string | null }>("SELECT app_tenant_storage_bytes()::text AS used, (SELECT limits->>'storageBytes' FROM tenant WHERE id = $1) AS limit", [q.tenantId]);
    const limit = Number(quota?.limit ?? this.cfg.STORAGE_QUOTA_BYTES);
    if (Number(quota?.used ?? 0) + file.size > limit) {
      throw new ApiError(HttpStatus.INSUFFICIENT_STORAGE, 'storage_quota_exceeded', `This organisation has used its evidence storage (${Math.round(limit / 1024 ** 2)} MB). Purge documents past retention or ask for a larger quota.`);
    }
    const hash = sha256(file.buffer);
    const key = `${q.tenantId}/${documentId}/v${version}`;
    await this.store.put(key, file.buffer);
    const filename = file.originalname.replace(/[^\w.\- ()]/g, '_').slice(0, 200);
    await q.query(
      `INSERT INTO document_version (tenant_id, document_id, version, storage_key, filename, mime, size_bytes, sha256, scan_status, uploaded_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
      [q.tenantId, documentId, version, key, filename, file.mimetype, file.size, hash, scan, q.userId],
    );
    return { version, filename, sha256: hash, scanStatus: scan, sizeBytes: file.size };
  }

  async upload(q: Tx, actor: string, input: { objectType: string; objectId: string; title: string }, file?: UploadedFile) {
    const t = await this.target(q, input.objectType, input.objectId);
    await this.canUpload(q, actor, t);
    const rule = await q.one<{ years: number }>("SELECT years FROM retention_rule WHERE object_type IN ($1, 'DEFAULT') ORDER BY (object_type = 'DEFAULT') LIMIT 1", [input.objectType]);
    const id = newId();
    await q.query(
      `INSERT INTO document (tenant_id, id, title, object_type, object_id, org_unit_id, retention_until, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, current_date + make_interval(years => $7), $8)`,
      [q.tenantId, id, input.title, input.objectType, input.objectId, t.orgUnitId, rule?.years ?? 8, actor],
    );
    const v = await this.storeFile(q, file, id, 1);
    await q.query('UPDATE document SET current_version = 1 WHERE id = $1', [id]);
    await this.audit.record(q, { objectType: 'DOCUMENT', objectId: id, action: 'create', after: { ...input, ...v } });
    return this.get(q, actor, id);
  }

  async addVersion(q: Tx, actor: string, id: string, file?: UploadedFile) {
    const d = await this.get(q, actor, id);
    if (d.status !== 'active') throw conflict('document_purged', 'This document has been purged');
    await this.canUpload(q, actor, await this.target(q, d.objectType, d.objectId));
    const v = await this.storeFile(q, file, id, d.currentVersion + 1);
    await q.query('UPDATE document SET current_version = $2 WHERE id = $1', [id, v.version]);
    await this.audit.record(q, { objectType: 'DOCUMENT', objectId: id, action: 'update', before: { currentVersion: d.currentVersion }, after: { currentVersion: v.version, sha256: v.sha256 } });
    return this.get(q, actor, id);
  }

  async get(q: Tx, user: string, id: string): Promise<Doc & { versions: unknown[] }> {
    const d = await q.one<Doc>(`SELECT ${DCOLS} FROM document d WHERE d.id = $1 AND (d.created_by = $2 OR ${coversOrg('EVIDENCE', 'DISPLAY', 'd.org_unit_id', '$2')})`, [id, user]);
    if (!d) throw notFound('Document');
    const versions = await q.query('SELECT version, filename, mime, size_bytes, sha256, scan_status, uploaded_by, uploaded_at FROM document_version WHERE document_id = $1 ORDER BY version', [id]);
    return { ...d, versions };
  }

  list(q: Tx, user: string, objectType: string, objectId: string) {
    return q.query(
      `SELECT ${DCOLS} FROM document d WHERE d.object_type = $2 AND d.object_id = $3 AND d.status = 'active'
          AND (d.created_by = $1 OR ${coversOrg('EVIDENCE', 'DISPLAY', 'd.org_unit_id', '$1')}) ORDER BY d.created_at`,
      [user, objectType, objectId],
    );
  }

  /** Count of active documents on an object: used to enforce "evidence required" rules elsewhere. */
  async countFor(q: Tx, objectType: string, objectId: string): Promise<number> {
    const r = await q.one<{ n: number }>("SELECT count(*)::int AS n FROM document WHERE object_type = $1 AND object_id = $2 AND status = 'active'", [objectType, objectId]);
    return r?.n ?? 0;
  }

  // ---------- signed downloads ----------
  private key() {
    return this.cfg.DOWNLOAD_SIGNING_SECRET ?? `download:${this.cfg.PLATFORM_API_KEY}`;
  }

  /** A short-lived link that works without the bearer token, so browsers can download directly. */
  async downloadUrl(q: Tx, user: string, id: string, version?: number) {
    const d = await this.get(q, user, id);
    if (d.status !== 'active') throw conflict('document_purged', 'This document has been purged');
    const v = version ?? d.currentVersion;
    if (!d.versions.some((x) => (x as { version: number }).version === v)) throw notFound('Version');
    const exp = Math.floor(Date.now() / 1000) + 300;
    const payload = Buffer.from(JSON.stringify({ t: q.tenantId, d: id, v, u: user, exp })).toString('base64url');
    const sig = createHmac('sha256', this.key()).update(payload).digest('base64url');
    await this.audit.record(q, { objectType: 'DOCUMENT', objectId: id, action: 'update', before: null, after: { downloadLinkIssuedFor: `v${v}` } });
    return { url: `/v1/files/${payload}.${sig}`, expiresAt: new Date(exp * 1000).toISOString() };
  }

  verifyToken(token: string): { t: string; d: string; v: number } {
    const [payload, sig] = token.split('.');
    if (!payload || !sig) throw forbidden('Invalid download link');
    const expected = createHmac('sha256', this.key()).update(payload).digest();
    const given = Buffer.from(sig, 'base64url');
    if (given.length !== expected.length || !timingSafeEqual(given, expected)) throw forbidden('Invalid download link');
    const p = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as { t: string; d: string; v: number; exp: number };
    if (p.exp < Date.now() / 1000) throw forbidden('This download link has expired');
    return p;
  }

  /** Reads the blob and checks its hash, so a file altered in storage is never served. */
  async read(q: Tx, documentId: string, version: number) {
    const v = await q.one<{ storageKey: string; filename: string; mime: string; sha256: string }>(
      "SELECT v.storage_key, v.filename, v.mime, v.sha256 FROM document_version v JOIN document d ON d.tenant_id = v.tenant_id AND d.id = v.document_id WHERE v.document_id = $1 AND v.version = $2 AND d.status = 'active'",
      [documentId, version],
    );
    if (!v) throw notFound('Document');
    const data = await this.store.get(v.storageKey);
    if (sha256(data) !== v.sha256) {
      await this.securityEvent(q, 'evidence.integrity_failed', { documentId, version });
      throw new ApiError(HttpStatus.INTERNAL_SERVER_ERROR, 'integrity_failed', 'The stored file does not match its recorded hash');
    }
    return { ...v, data };
  }

  // ---------- previews (EVD-04) ----------

  /**
   * An inline view of a version the user may see. PDFs, images and text are shown as stored; Office
   * files are converted to PDF once and the PDF is kept next to the original.
   */
  async preview(q: Tx, actor: string, id: string, version?: number) {
    const d = await this.get(q, actor, id);
    const v = version ?? d.currentVersion;
    const f = await this.read(q, id, v);
    if (AS_IS.has(f.mime)) return { mime: f.mime, data: f.data, converted: false };
    if (!CONVERTIBLE.has(f.mime)) throw new ApiError(HttpStatus.UNSUPPORTED_MEDIA_TYPE, 'preview_not_supported', 'This file type has no preview; download it instead');
    if (!this.converter) throw new ApiError(HttpStatus.CONFLICT, 'preview_unavailable', 'Previews are not enabled on this server (PREVIEW_DRIVER); download the file instead');
    const row = await q.one<{ previewKey: string | null }>('SELECT preview_key FROM document_version WHERE document_id = $1 AND version = $2', [id, v]);
    if (row?.previewKey) return { mime: 'application/pdf', data: await this.store.get(row.previewKey), converted: true };
    let pdf: Buffer;
    try {
      pdf = await this.converter.toPdf(f.data, f.filename);
    } catch (err) {
      throw new ApiError(HttpStatus.UNPROCESSABLE_ENTITY, 'preview_failed', `The file could not be converted for preview (${(err as Error).message.slice(0, 120)})`);
    }
    if (!pdf.subarray(0, 5).equals(Buffer.from('%PDF-'))) throw new ApiError(HttpStatus.UNPROCESSABLE_ENTITY, 'preview_failed', 'The converter did not return a PDF');
    const key = `${q.tenantId}/${id}/v${v}.preview.pdf`;
    try {
      await this.store.put(key, pdf);
    } catch {
      // Another request converted it first; theirs is equivalent.
    }
    await q.query('UPDATE document_version SET preview_key = $3 WHERE document_id = $1 AND version = $2', [id, v, key]);
    return { mime: 'application/pdf', data: pdf, converted: true };
  }

  // ---------- retention and legal hold ----------
  async setLegalHold(q: Tx, actor: string, id: string, hold: boolean, reason: string) {
    const d = await this.get(q, actor, id);
    await this.authz.assert(q, actor, 'EVIDENCE', 'LEGAL_HOLD', { orgUnitId: d.orgUnitId });
    await q.query('UPDATE document SET legal_hold = $2 WHERE id = $1', [id, hold]);
    await this.audit.record(q, { objectType: 'DOCUMENT', objectId: id, action: 'update', before: { legalHold: d.legalHold }, after: { legalHold: hold, reason } });
    await this.events.record(q, hold ? 'evidence.legal_hold_placed' : 'evidence.legal_hold_lifted', { documentId: id, reason });
    return this.get(q, actor, id);
  }

  /** Deletes stored files only when retention has passed and no legal hold applies; metadata and hashes remain. */
  async purge(q: Tx, actor: string, id: string) {
    const d = await this.get(q, actor, id);
    await this.authz.assert(q, actor, 'EVIDENCE', 'LEGAL_HOLD', { orgUnitId: d.orgUnitId });
    if (d.status !== 'active') throw conflict('document_purged', 'Already purged');
    if (d.legalHold) throw conflict('legal_hold', 'This document is under legal hold');
    if (d.retentionUntil && d.retentionUntil >= new Date().toISOString().slice(0, 10)) {
      throw conflict('retention_active', `This document must be kept until ${d.retentionUntil}`);
    }
    for (const v of d.versions as { version: number }[]) {
      await this.store.remove(`${q.tenantId}/${id}/v${v.version}`);
      await this.store.remove(`${q.tenantId}/${id}/v${v.version}.preview.pdf`);
    }
    await q.query("UPDATE document SET status = 'purged' WHERE id = $1", [id]);
    await this.audit.record(q, { objectType: 'DOCUMENT', objectId: id, action: 'delete', before: { status: 'active' }, after: { status: 'purged' } });
  }

  retentionDue(q: Tx) {
    return q.query("SELECT d.id, d.title, d.object_type, d.object_id, d.retention_until FROM document d WHERE d.status = 'active' AND NOT d.legal_hold AND d.retention_until < current_date ORDER BY d.retention_until LIMIT 500");
  }

  // ---------- evidence requests ----------
  async request(q: Tx, actor: string, input: z.infer<typeof requestCreate>) {
    const t = await this.target(q, input.objectType, input.objectId);
    await this.authz.assert(q, actor, 'EVIDENCE', 'REQUEST', { orgUnitId: t.orgUnitId });
    assertDifferentActors(actor, input.assigneeId, 'you cannot request evidence from yourself');
    const id = newId();
    await q.query(
      `INSERT INTO evidence_request (tenant_id, id, object_type, object_id, org_unit_id, title, description, requested_by, assignee_id, due_date)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
      [q.tenantId, id, input.objectType, input.objectId, t.orgUnitId, input.title, input.description ?? null, actor, input.assigneeId, input.dueDate],
    );
    await this.audit.record(q, { objectType: 'EVIDENCE_REQUEST', objectId: id, action: 'create', after: { ...input } });
    await this.notifications.notify(q, [input.assigneeId], 'evidence.requested', { requestId: id, title: input.title, dueDate: input.dueDate });
    return this.getRequest(q, actor, id);
  }

  async getRequest(q: Tx, user: string, id: string) {
    const r = await q.one<{ id: string; objectType: string; objectId: string; orgUnitId: string; requestedBy: string; assigneeId: string; status: string }>(
      `SELECT id, object_type, object_id, org_unit_id, title, description, requested_by, assignee_id, due_date, status, document_id, response, decided_at
         FROM evidence_request r WHERE r.id = $1 AND (r.assignee_id = $2 OR r.requested_by = $2 OR ${coversOrg('EVIDENCE', 'DISPLAY', 'r.org_unit_id', '$2')})`,
      [id, user],
    );
    if (!r) throw notFound('Evidence request');
    return r;
  }

  requests(q: Tx, user: string) {
    return q.query(
      `SELECT id, object_type, object_id, title, description, requested_by, assignee_id, due_date, status, document_id, response, decided_at,
              (due_date < current_date AND status IN ('open', 'rejected')) AS overdue
         FROM evidence_request WHERE assignee_id = $1 OR requested_by = $1 ORDER BY due_date`,
      [user],
    );
  }

  async submitRequest(q: Tx, actor: string, id: string, documentId: string, response?: string) {
    const r = await this.getRequest(q, actor, id);
    if (r.assigneeId !== actor) throw forbidden('Only the assignee can submit evidence for this request');
    if (!['open', 'rejected'].includes(r.status)) throw conflict('invalid_status', 'This request is not waiting for evidence');
    const d = await q.one("SELECT 1 FROM document WHERE id = $1 AND object_type = $2 AND object_id = $3 AND status = 'active'", [documentId, r.objectType, r.objectId]);
    if (!d) throw badRequest('invalid_document', 'Upload the evidence to the same record first');
    await q.query("UPDATE evidence_request SET status = 'submitted', document_id = $2, response = $3 WHERE id = $1", [id, documentId, response ?? null]);
    await this.audit.record(q, { objectType: 'EVIDENCE_REQUEST', objectId: id, action: 'update', before: { status: r.status }, after: { status: 'submitted', documentId } });
    await this.notifications.notify(q, [r.requestedBy], 'evidence.submitted', { requestId: id });
    return this.getRequest(q, actor, id);
  }

  async decideRequest(q: Tx, actor: string, id: string, decision: 'accept' | 'reject', comment?: string) {
    const r = await this.getRequest(q, actor, id);
    if (r.status !== 'submitted') throw conflict('invalid_status', 'Only submitted evidence can be accepted or rejected');
    assertDifferentActors(r.assigneeId, actor, 'you cannot accept evidence you submitted');
    if (r.requestedBy !== actor) await this.authz.assert(q, actor, 'EVIDENCE', 'REQUEST', { orgUnitId: r.orgUnitId });
    const status = decision === 'accept' ? 'accepted' : 'rejected';
    await q.query('UPDATE evidence_request SET status = $2, decided_at = now(), response = coalesce($3, response) WHERE id = $1', [id, status, comment ?? null]);
    await this.audit.record(q, { objectType: 'EVIDENCE_REQUEST', objectId: id, action: 'update', before: { status: 'submitted' }, after: { status, comment } });
    await this.notifications.notify(q, [r.assigneeId], `evidence.${status}`, { requestId: id, comment });
    return this.getRequest(q, actor, id);
  }
}
