import { Injectable } from '@nestjs/common';
import { z } from 'zod';
import { AuditService } from '../audit/audit.service.js';
import { badRequest, conflict, notFound, preconditionFailed } from '../common/errors.js';
import { newId } from '../common/ids.js';
import { NumberRangeService } from '../customizing/customizing.js';
import { Tx } from '../database/db.service.js';
import { AuthzService, coversOrg } from '../iam/authz.service.js';
import { IssueService } from '../issues/issues.js';
import { NotificationService } from '../notifications/notifications.js';

const source = z.string().regex(/^[a-z][a-z0-9_]{1,30}$/);
const ASSET_KINDS = ['application', 'server', 'database', 'cloud_resource', 'endpoint', 'network_device', 'saas', 'data_store', 'other'] as const;
const level = z.enum(['critical', 'high', 'medium', 'low']);
const dataClass = z.enum(['public', 'internal', 'confidential', 'personal', 'sensitive_personal']);
export const SEVERITIES = ['critical', 'high', 'medium', 'low', 'info'] as const;
type Severity = (typeof SEVERITIES)[number];

export const assetInput = z.object({
  name: z.string().trim().min(2).max(300),
  kind: z.enum(ASSET_KINDS),
  environment: z.enum(['production', 'staging', 'development', 'dr']).default('production'),
  criticality: level.default('medium'),
  dataClass: dataClass.default('internal'),
  internetFacing: z.boolean().default(false),
  orgUnitId: z.string().uuid(),
  ownerId: z.string().uuid().nullable().optional(),
  attributes: z.record(z.string(), z.unknown()).default({}),
});
export const assetUpdate = z.object({
  name: z.string().trim().min(2).max(300).optional(),
  criticality: level.optional(),
  dataClass: dataClass.optional(),
  internetFacing: z.boolean().optional(),
  orgUnitId: z.string().uuid().optional(),
  ownerId: z.string().uuid().nullable().optional(),
  status: z.enum(['active', 'retired']).optional(),
});
export const linkInput = z.object({ objectType: z.enum(['RISK', 'CONTROL']), objectId: z.string().uuid(), linked: z.boolean().default(true) });

/**
 * A snapshot or delta from a CMDB or cloud inventory (CYB-01). Synced assets are matched on
 * (source, externalId). With complete=true the batch is the source's whole inventory, and its
 * assets missing from it are retired. Fields people curate here (criticality, owner, org unit)
 * are only set when an asset is first seen, unless the batch says to overwrite them.
 */
export const assetSync = z.object({
  source,
  complete: z.boolean().default(false),
  overwriteCurated: z.boolean().default(false),
  defaultOrgUnitId: z.string().uuid(),
  assets: z.array(z.object({
    externalId: z.string().min(1).max(500),
    name: z.string().trim().min(1).max(300),
    kind: z.enum(ASSET_KINDS).default('other'),
    environment: z.enum(['production', 'staging', 'development', 'dr']).default('production'),
    criticality: level.optional(),
    dataClass: dataClass.optional(),
    internetFacing: z.boolean().optional(),
    ownerEmail: z.string().email().max(254).optional(),
    attributes: z.record(z.string(), z.unknown()).default({}),
  })).max(5000),
});

const normalizedFinding = z.object({
  externalId: z.string().min(1).max(500),
  kind: z.enum(['vulnerability', 'misconfiguration', 'siem_alert']).default('vulnerability'),
  assetExternalId: z.string().max(500).optional(),
  assetSource: source.optional(),
  title: z.string().trim().min(3).max(500),
  detail: z.string().max(20_000).optional(),
  cve: z.string().regex(/^CVE-\d{4}-\d{4,}$/).optional(),
  cvss: z.number().min(0).max(10).optional(),
  severity: z.enum(SEVERITIES).optional(),
  knownExploited: z.boolean().default(false),
  observedAt: z.iso.datetime({ offset: true }).optional(),
  fixed: z.boolean().default(false),
});
type NormalizedFinding = z.infer<typeof normalizedFinding>;

/** AWS Security Hub findings (ASFF): only the fields we use. */
const asffFinding = z.object({
  Id: z.string().min(1).max(500),
  Title: z.string().min(1).max(500),
  Description: z.string().max(20_000).optional(),
  Severity: z.object({ Label: z.enum(['INFORMATIONAL', 'LOW', 'MEDIUM', 'HIGH', 'CRITICAL']) }),
  Types: z.array(z.string()).default([]),
  Resources: z.array(z.object({ Id: z.string().max(500) })).min(1),
  Vulnerabilities: z.array(z.object({ Id: z.string(), Cvss: z.array(z.object({ BaseScore: z.number() })).optional(), ExploitAvailable: z.enum(['YES', 'NO']).optional() })).optional(),
  Workflow: z.object({ Status: z.string() }).optional(),
  RecordState: z.enum(['ACTIVE', 'ARCHIVED']).optional(),
  UpdatedAt: z.string().optional(),
});

export const findingIngest = z.discriminatedUnion('format', [
  z.object({ format: z.literal('normalized'), source, complete: z.boolean().default(false), findings: z.array(normalizedFinding).max(5000) }),
  z.object({ format: z.literal('asff'), source: source.default('aws_security_hub'), complete: z.boolean().default(false), findings: z.array(asffFinding).max(5000) }),
]);

export const findingDecision = z.object({
  status: z.enum(['open', 'fixed', 'risk_accepted', 'false_positive']),
  note: z.string().trim().min(10).max(4000),
  acceptedUntil: z.iso.date().optional(),
  riskId: z.string().uuid().optional(),
});

/** CVSS v3 base score bands. */
export function severityFromCvss(cvss: number): Severity {
  return cvss >= 9 ? 'critical' : cvss >= 7 ? 'high' : cvss >= 4 ? 'medium' : cvss > 0 ? 'low' : 'info';
}

export function fromAsff(f: z.infer<typeof asffFinding>): NormalizedFinding {
  const vuln = f.Vulnerabilities?.[0];
  const cve = vuln && /^CVE-\d{4}-\d{4,}$/.test(vuln.Id) ? vuln.Id : undefined;
  const cvss = vuln?.Cvss?.length ? Math.max(...vuln.Cvss.map((c) => c.BaseScore)) : undefined;
  const sev = { INFORMATIONAL: 'info', LOW: 'low', MEDIUM: 'medium', HIGH: 'high', CRITICAL: 'critical' } as const;
  return {
    externalId: f.Id,
    kind: vuln ? 'vulnerability' : f.Types.some((t) => t.startsWith('TTPs') || t.includes('Threat')) ? 'siem_alert' : 'misconfiguration',
    assetExternalId: f.Resources[0]!.Id,
    assetSource: 'aws',
    title: f.Title,
    detail: f.Description,
    cve,
    cvss,
    severity: sev[f.Severity.Label],
    knownExploited: vuln?.ExploitAvailable === 'YES',
    observedAt: f.UpdatedAt && !Number.isNaN(Date.parse(f.UpdatedAt)) ? new Date(f.UpdatedAt).toISOString() : undefined,
    fixed: f.RecordState === 'ARCHIVED' || ['RESOLVED', 'SUPPRESSED'].includes(f.Workflow?.Status ?? ''),
  };
}

/**
 * Severity we act on: the stated one, or the CVSS band. A known-exploited vulnerability is treated
 * one level worse, and on an internet-facing asset it is critical.
 */
export function effectiveSeverity(f: { severity?: Severity; cvss?: number; knownExploited: boolean }, asset: { internetFacing: boolean } | null): Severity {
  let s: Severity = f.severity ?? (f.cvss !== undefined ? severityFromCvss(f.cvss) : 'medium');
  if (f.knownExploited && s !== 'info') {
    s = asset?.internetFacing ? 'critical' : (['critical', 'critical', 'high', 'medium'] as const)[['critical', 'high', 'medium', 'low'].indexOf(s)]!;
  }
  return s;
}

const ACOLS = `a.id, a.asset_no, a.name, a.kind, a.environment, a.criticality, a.data_class, a.internet_facing, a.org_unit_id, a.owner_id, a.source, a.external_id,
  a.attributes, a.status, a.last_seen_at, a.version, a.created_at, a.updated_at`;
const FCOLS = `f.id, f.finding_no, f.kind, f.source, f.external_id, f.asset_id, f.title, f.detail, f.cve, f.cvss::float8, f.severity, f.known_exploited, f.status,
  f.first_seen_at, f.last_seen_at, f.due_at, f.closed_at, f.decision_note, f.decided_by, f.accepted_until::text, f.accepted_risk_id, f.issue_id, f.version`;

interface AssetRow { id: string; assetNo: string; name: string; orgUnitId: string; ownerId: string | null; internetFacing: boolean; version: number; status: string }

@Injectable()
export class CyberService {
  constructor(
    private readonly audit: AuditService,
    private readonly authz: AuthzService,
    private readonly ranges: NumberRangeService,
    private readonly issues: IssueService,
    private readonly notifications: NotificationService,
  ) {}

  // ---------- assets ----------

  async asset(q: Tx, user: string, id: string) {
    const a = await q.one<AssetRow>(`SELECT ${ACOLS} FROM asset a WHERE a.id = $1`, [id]);
    if (!a || !(await this.authz.has(q, user, 'ASSET', 'DISPLAY', { orgUnitId: a.orgUnitId }))) throw notFound('Asset');
    return a;
  }

  async assetDetail(q: Tx, user: string, id: string) {
    const a = await this.asset(q, user, id);
    const links = await q.query(
      `SELECT l.object_type, l.object_id, coalesce(r.risk_no, c.control_no) AS ref, coalesce(r.title, c.title) AS title FROM asset_link l
         LEFT JOIN risk r ON l.object_type = 'RISK' AND r.tenant_id = l.tenant_id AND r.id = l.object_id
         LEFT JOIN control c ON l.object_type = 'CONTROL' AND c.tenant_id = l.tenant_id AND c.id = l.object_id
        WHERE l.asset_id = $1 ORDER BY l.object_type, ref`,
      [id],
    );
    const findings = await q.query(`SELECT ${FCOLS} FROM security_finding f WHERE f.asset_id = $1 AND f.status = 'open' ORDER BY f.due_at NULLS LAST`, [id]);
    const processes = await q.query(
      "SELECT p.id, p.process_no, p.name, p.criticality FROM process_dependency d JOIN business_process p ON p.tenant_id = d.tenant_id AND p.id = d.process_id WHERE d.depends_type = 'asset' AND d.depends_id = $1",
      [id],
    );
    return { ...a, links, openFindings: findings, processes };
  }

  listAssets(q: Tx, user: string, f: { kind?: string; criticality?: string; source?: string; search?: string; status?: string }) {
    return q.query(
      `SELECT ${ACOLS}, (SELECT count(*)::int FROM security_finding sf WHERE sf.asset_id = a.id AND sf.status = 'open') AS open_findings FROM asset a
        WHERE ${coversOrg('ASSET', 'DISPLAY', 'a.org_unit_id', '$1')} AND a.status = coalesce($2, 'active')
          AND ($3::text IS NULL OR a.kind = $3) AND ($4::text IS NULL OR a.criticality = $4) AND ($5::text IS NULL OR a.source = $5)
          AND ($6::text IS NULL OR a.name ILIKE '%' || $6 || '%')
        ORDER BY a.asset_no LIMIT 1000`,
      [user, f.status ?? null, f.kind ?? null, f.criticality ?? null, f.source ?? null, f.search ?? null],
    );
  }

  async createAsset(q: Tx, actor: string, input: z.infer<typeof assetInput>) {
    await this.authz.assert(q, actor, 'ASSET', 'CHANGE', { orgUnitId: input.orgUnitId });
    const id = newId();
    const no = await this.ranges.next(q, 'ASSET');
    await q.query(
      `INSERT INTO asset (tenant_id, id, asset_no, name, kind, environment, criticality, data_class, internet_facing, org_unit_id, owner_id, attributes)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
      [q.tenantId, id, no, input.name, input.kind, input.environment, input.criticality, input.dataClass, input.internetFacing, input.orgUnitId, input.ownerId ?? null, input.attributes],
    );
    await this.audit.record(q, { objectType: 'ASSET', objectId: id, action: 'create', after: { assetNo: no, ...input } });
    return this.assetDetail(q, actor, id);
  }

  async updateAsset(q: Tx, actor: string, id: string, version: number, input: z.infer<typeof assetUpdate>) {
    const before = await this.asset(q, actor, id);
    await this.authz.assert(q, actor, 'ASSET', 'CHANGE', { orgUnitId: before.orgUnitId });
    if (input.orgUnitId) await this.authz.assert(q, actor, 'ASSET', 'CHANGE', { orgUnitId: input.orgUnitId });
    const r = await q.one(
      `UPDATE asset SET name = coalesce($3, name), criticality = coalesce($4, criticality), data_class = coalesce($5, data_class),
              internet_facing = coalesce($6, internet_facing), org_unit_id = coalesce($7, org_unit_id),
              owner_id = CASE WHEN $8::boolean THEN $9::uuid ELSE owner_id END, status = coalesce($10, status), version = version + 1, updated_at = now()
        WHERE id = $1 AND version = $2 RETURNING id`,
      [id, version, input.name ?? null, input.criticality ?? null, input.dataClass ?? null, input.internetFacing ?? null, input.orgUnitId ?? null, input.ownerId !== undefined, input.ownerId ?? null, input.status ?? null],
    );
    if (!r) throw preconditionFailed();
    const after = await this.asset(q, actor, id);
    await this.audit.record(q, { objectType: 'ASSET', objectId: id, action: 'update', before: { ...before }, after: { ...after } });
    return this.assetDetail(q, actor, id);
  }

  async link(q: Tx, actor: string, id: string, input: z.infer<typeof linkInput>) {
    const a = await this.asset(q, actor, id);
    await this.authz.assert(q, actor, 'ASSET', 'CHANGE', { orgUnitId: a.orgUnitId });
    const table = input.objectType === 'RISK' ? 'risk' : 'control';
    if (!(await q.one(`SELECT 1 FROM ${table} WHERE id = $1`, [input.objectId]))) throw badRequest('invalid_object', `No such ${table}`);
    if (input.linked) {
      await q.query('INSERT INTO asset_link (tenant_id, asset_id, object_type, object_id) VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING', [q.tenantId, id, input.objectType, input.objectId]);
    } else {
      await q.query('DELETE FROM asset_link WHERE asset_id = $1 AND object_type = $2 AND object_id = $3', [id, input.objectType, input.objectId]);
    }
    await this.audit.record(q, { objectType: 'ASSET', objectId: id, action: 'update', before: null, after: { [input.linked ? 'linked' : 'unlinked']: { type: input.objectType, id: input.objectId } } });
    return this.assetDetail(q, actor, id);
  }

  /** CYB-01. Returns counts; every change is audited once per batch, not once per asset. */
  async syncAssets(q: Tx, actor: string, input: z.infer<typeof assetSync>) {
    await this.authz.assert(q, actor, 'ASSET', 'SYNC', { orgUnitId: input.defaultOrgUnitId });
    const ids = input.assets.map((a) => a.externalId);
    if (new Set(ids).size !== ids.length) throw badRequest('duplicate_external_id', 'Each asset may appear once per batch');
    const emails = [...new Set(input.assets.flatMap((a) => (a.ownerEmail ? [a.ownerEmail.toLowerCase()] : [])))];
    const owners = new Map((await q.query<{ id: string; email: string }>("SELECT id, lower(email) AS email FROM app_user WHERE lower(email) = ANY($1) AND status = 'active'", [emails])).map((u) => [u.email, u.id]));
    let created = 0;
    let updated = 0;
    const unknownOwners = new Set<string>();
    for (const a of input.assets) {
      const ownerId = a.ownerEmail ? (owners.get(a.ownerEmail.toLowerCase()) ?? null) : null;
      if (a.ownerEmail && !ownerId) unknownOwners.add(a.ownerEmail);
      const existing = await q.one<{ id: string }>('SELECT id FROM asset WHERE source = $1 AND external_id = $2', [input.source, a.externalId]);
      if (!existing) {
        const no = await this.ranges.next(q, 'ASSET');
        await q.query(
          `INSERT INTO asset (tenant_id, id, asset_no, name, kind, environment, criticality, data_class, internet_facing, org_unit_id, owner_id, source, external_id, attributes, last_seen_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, now())`,
          [q.tenantId, newId(), no, a.name, a.kind, a.environment, a.criticality ?? 'medium', a.dataClass ?? 'internal', a.internetFacing ?? false, input.defaultOrgUnitId, ownerId, input.source, a.externalId, a.attributes],
        );
        created++;
      } else {
        const o = input.overwriteCurated;
        await q.query(
          `UPDATE asset SET name = $2, kind = $3, environment = $4, attributes = $5, last_seen_at = now(), status = 'active',
                  internet_facing = coalesce($6, internet_facing),
                  criticality = CASE WHEN $7::boolean THEN coalesce($8, criticality) ELSE criticality END,
                  data_class = CASE WHEN $7::boolean THEN coalesce($9, data_class) ELSE data_class END,
                  owner_id = CASE WHEN $7::boolean OR owner_id IS NULL THEN coalesce($10, owner_id) ELSE owner_id END,
                  version = version + 1, updated_at = now()
            WHERE id = $1`,
          [existing.id, a.name, a.kind, a.environment, a.attributes, a.internetFacing ?? null, o, a.criticality ?? null, a.dataClass ?? null, ownerId],
        );
        updated++;
      }
    }
    let retired = 0;
    if (input.complete) {
      retired = (await q.query("UPDATE asset SET status = 'retired', version = version + 1, updated_at = now() WHERE source = $1 AND status = 'active' AND NOT (external_id = ANY($2)) RETURNING id", [input.source, ids])).length;
    }
    const result = { source: input.source, received: input.assets.length, created, updated, retired, unknownOwners: [...unknownOwners].sort() };
    await this.audit.record(q, { objectType: 'ASSET_SYNC', objectId: newId(), action: 'create', after: result });
    return result;
  }

  // ---------- security findings (CYB-02) ----------

  private async slaHours(q: Tx) {
    return (await q.one<{ s: Record<string, number> }>('SELECT vuln_sla_hours AS s FROM tenant WHERE id = $1', [q.tenantId]))!.s;
  }

  async ingest(q: Tx, actor: string, input: z.infer<typeof findingIngest>) {
    await this.authz.assert(q, actor, 'SECURITY_FINDING', 'INGEST');
    const findings: NormalizedFinding[] = input.format === 'asff' ? input.findings.map(fromAsff) : input.findings;
    const ids = findings.map((f) => f.externalId);
    if (new Set(ids).size !== ids.length) throw badRequest('duplicate_external_id', 'Each finding may appear once per batch');
    const sla = await this.slaHours(q);
    const stats = { source: input.source, received: findings.length, created: 0, updated: 0, reopened: 0, fixed: 0, unmatchedAssets: 0 };
    for (const f of findings) {
      const asset = f.assetExternalId
        ? await q.one<{ id: string; internetFacing: boolean }>('SELECT id, internet_facing FROM asset WHERE source = $1 AND external_id = $2', [f.assetSource ?? input.source, f.assetExternalId])
        : null;
      if (f.assetExternalId && !asset) stats.unmatchedAssets++;
      const sev = effectiveSeverity(f, asset ?? null);
      const seen = f.observedAt ?? new Date().toISOString();
      const prior = await q.one<{ id: string; status: string; firstSeenAt: Date; severity: Severity }>('SELECT id, status, first_seen_at, severity FROM security_finding WHERE source = $1 AND external_id = $2', [input.source, f.externalId]);
      if (!prior) {
        if (f.fixed) continue; // Nothing to record about something already fixed that we never saw open.
        const due = sev === 'info' ? null : new Date(Date.parse(seen) + (sla[sev] ?? 2160) * 3600_000);
        const no = await this.ranges.next(q, 'SECURITY_FINDING');
        await q.query(
          `INSERT INTO security_finding (tenant_id, id, finding_no, kind, source, external_id, asset_id, title, detail, cve, cvss, severity, known_exploited, first_seen_at, last_seen_at, due_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $14, $15)`,
          [q.tenantId, newId(), no, f.kind, input.source, f.externalId, asset?.id ?? null, f.title, f.detail ?? null, f.cve ?? null, f.cvss ?? null, sev, f.knownExploited, seen, due],
        );
        stats.created++;
        continue;
      }
      if (f.fixed) {
        if (prior.status === 'open') {
          await q.query("UPDATE security_finding SET status = 'fixed', closed_at = now(), last_seen_at = $2, version = version + 1 WHERE id = $1", [prior.id, seen]);
          stats.fixed++;
        }
        continue;
      }
      // Seen again after it was marked fixed: the fix did not hold. Accepted and false-positive findings stay as decided.
      const reopen = prior.status === 'fixed';
      // A worse severity tightens the deadline from first sighting; a better one never extends it.
      const worse = SEVERITIES.indexOf(sev) < SEVERITIES.indexOf(prior.severity);
      const due = sev === 'info' ? null : new Date(new Date(prior.firstSeenAt).getTime() + (sla[sev] ?? 2160) * 3600_000);
      await q.query(
        `UPDATE security_finding SET title = $2, detail = $3, cvss = $4, known_exploited = $5, asset_id = coalesce($6, asset_id), last_seen_at = $7,
                severity = CASE WHEN $8::boolean THEN $9 ELSE severity END,
                due_at = CASE WHEN $8::boolean THEN least(due_at, $10) WHEN $11::boolean THEN coalesce(due_at, $10) ELSE due_at END,
                status = CASE WHEN $11::boolean THEN 'open' ELSE status END, closed_at = CASE WHEN $11::boolean THEN NULL ELSE closed_at END,
                version = version + 1
          WHERE id = $1`,
        [prior.id, f.title, f.detail ?? null, f.cvss ?? null, f.knownExploited, asset?.id ?? null, seen, worse, sev, due, reopen],
      );
      if (reopen) stats.reopened++;
      else stats.updated++;
    }
    if (input.complete) {
      stats.fixed += (await q.query("UPDATE security_finding SET status = 'fixed', closed_at = now(), version = version + 1 WHERE source = $1 AND status = 'open' AND NOT (external_id = ANY($2)) RETURNING id", [input.source, ids])).length;
    }
    await this.audit.record(q, { objectType: 'FINDING_INGEST', objectId: newId(), action: 'create', after: stats });
    return stats;
  }

  async finding(q: Tx, user: string, id: string) {
    const f = await q.one<{ id: string; findingNo: string; assetId: string | null; status: string; severity: Severity; version: number; title: string }>(
      `SELECT ${FCOLS}, a.asset_no, a.name AS asset_name, a.org_unit_id AS asset_org_unit_id FROM security_finding f LEFT JOIN asset a ON a.tenant_id = f.tenant_id AND a.id = f.asset_id WHERE f.id = $1`,
      [id],
    );
    if (!f) throw notFound('Security finding');
    const org = (f as { assetOrgUnitId?: string | null }).assetOrgUnitId;
    if (!(await this.authz.has(q, user, 'SECURITY_FINDING', 'DISPLAY', org ? { orgUnitId: org } : {}))) throw notFound('Security finding');
    return f;
  }

  listFindings(q: Tx, user: string, f: { status?: string; severity?: string; overdue?: boolean; assetId?: string; riskId?: string }) {
    return q.query(
      `SELECT ${FCOLS}, a.asset_no, a.name AS asset_name FROM security_finding f LEFT JOIN asset a ON a.tenant_id = f.tenant_id AND a.id = f.asset_id
        WHERE (a.id IS NULL OR ${coversOrg('SECURITY_FINDING', 'DISPLAY', 'a.org_unit_id', '$1')})
          AND f.status = coalesce($2, 'open') AND ($3::text IS NULL OR f.severity = $3) AND (NOT $4::boolean OR f.due_at < now())
          AND ($5::uuid IS NULL OR f.asset_id = $5)
          AND ($6::uuid IS NULL OR EXISTS (SELECT 1 FROM asset_link l WHERE l.asset_id = f.asset_id AND l.object_type = 'RISK' AND l.object_id = $6))
        ORDER BY array_position(ARRAY['critical', 'high', 'medium', 'low', 'info'], f.severity), f.due_at NULLS LAST LIMIT 1000`,
      [user, f.status ?? null, f.severity ?? null, f.overdue ?? false, f.assetId ?? null, f.riskId ?? null],
    );
  }

  /**
   * Accepting a finding's risk lapses on a date (at most 180 days ahead). For critical and high
   * findings the acceptance must point at a risk in the register, so it is visible where risk
   * acceptance is governed.
   */
  async decide(q: Tx, actor: string, id: string, version: number, input: z.infer<typeof findingDecision>) {
    const f = await this.finding(q, actor, id);
    const org = (f as { assetOrgUnitId?: string | null }).assetOrgUnitId;
    await this.authz.assert(q, actor, 'SECURITY_FINDING', 'CHANGE', org ? { orgUnitId: org } : {});
    if (f.status === input.status) throw conflict('invalid_status', `The finding is already ${f.status}`);
    let until: string | null = null;
    let riskId: string | null = null;
    if (input.status === 'risk_accepted') {
      if (!input.acceptedUntil) throw badRequest('accepted_until_required', 'Say until when the risk is accepted');
      const days = (Date.parse(input.acceptedUntil) - Date.now()) / 864e5;
      if (days <= 0 || days > 180) throw badRequest('invalid_accepted_until', 'A risk acceptance must end within the next 180 days');
      until = input.acceptedUntil;
      if (['critical', 'high'].includes(f.severity)) {
        if (!input.riskId) throw badRequest('risk_required', 'Accepting a critical or high finding needs the risk it is accepted under');
        if (!(await q.one("SELECT 1 FROM risk WHERE id = $1 AND status <> 'retired'", [input.riskId]))) throw badRequest('invalid_risk', 'No such active risk');
        riskId = input.riskId;
      }
    }
    const r = await q.one(
      `UPDATE security_finding SET status = $3, decision_note = $4, decided_by = $5, accepted_until = $6, accepted_risk_id = $7,
              closed_at = CASE WHEN $3 = 'open' THEN NULL ELSE now() END, version = version + 1
        WHERE id = $1 AND version = $2 RETURNING id`,
      [id, version, input.status, input.note, actor, until, riskId],
    );
    if (!r) throw preconditionFailed();
    await this.audit.record(q, { objectType: 'SECURITY_FINDING', objectId: id, action: 'update', before: { status: f.status }, after: { status: input.status, note: input.note, acceptedUntil: until, riskId } });
    return this.finding(q, actor, id);
  }

  /**
   * Daily: lapsed acceptances reopen, and critical or high findings past their deadline become
   * issues for the asset owner (once each), with analysts told about every overdue one.
   */
  async sweep(q: Tx) {
    const lapsed = await q.query<{ id: string }>(
      "UPDATE security_finding SET status = 'open', closed_at = NULL, decision_note = coalesce(decision_note, '') || ' [acceptance lapsed]', version = version + 1 WHERE status = 'risk_accepted' AND accepted_until < current_date RETURNING id",
    );
    const overdue = await q.query<{ id: string; findingNo: string; title: string; severity: string; dueAt: Date; assetName: string | null; ownerId: string | null; orgUnitId: string | null }>(
      `SELECT f.id, f.finding_no, f.title, f.severity, f.due_at, a.name AS asset_name, a.owner_id, a.org_unit_id FROM security_finding f
         LEFT JOIN asset a ON a.tenant_id = f.tenant_id AND a.id = f.asset_id
        WHERE f.status = 'open' AND f.due_at < now() AND f.issue_id IS NULL AND f.severity IN ('critical', 'high')`,
    );
    const root = (await q.one<{ id: string }>('SELECT id FROM org_unit WHERE parent_id IS NULL ORDER BY created_at LIMIT 1'))!.id;
    let issues = 0;
    for (const f of overdue) {
      const org = f.orgUnitId ?? root;
      const analysts = await this.authz.holders(q, 'SECURITY_FINDING', 'CHANGE', org);
      const owner = f.ownerId ?? analysts[0];
      if (owner) {
        const issue = await this.issues.raise(q, {
          sourceType: 'security_finding', sourceId: f.id, title: `Overdue ${f.severity} finding ${f.findingNo}: ${f.title}`.slice(0, 300),
          description: `${f.assetName ? `On ${f.assetName}. ` : ''}The fix deadline was ${new Date(f.dueAt).toISOString().slice(0, 10)}.`,
          severity: f.severity === 'critical' ? 'critical' : 'high', orgUnitId: org, ownerId: owner, dueInDays: f.severity === 'critical' ? 7 : 14,
        });
        await q.query('UPDATE security_finding SET issue_id = $2 WHERE id = $1', [f.id, issue.id]);
        issues++;
      }
      await this.notifications.notify(q, [...new Set([...analysts, ...(f.ownerId ? [f.ownerId] : [])])], 'security.finding_overdue', {
        findingId: f.id, findingNo: f.findingNo, title: f.title, severity: f.severity, assetName: f.assetName ?? 'an unassigned asset', dueAt: new Date(f.dueAt).toISOString().slice(0, 10),
      });
    }
    return { lapsedAcceptances: lapsed.length, overdue: overdue.length, issues };
  }

  /**
   * CYB-03: cyber exposure per risk, through the assets linked to it. This is what feeds a KRI
   * ("open critical findings on assets behind risk R-12") or a risk owner's review.
   */
  exposureByRisk(q: Tx, user: string) {
    return q.query(
      `SELECT r.id AS risk_id, r.risk_no, r.title, count(DISTINCT l.asset_id)::int AS assets,
              count(f.id) FILTER (WHERE f.status = 'open')::int AS open_findings,
              count(f.id) FILTER (WHERE f.status = 'open' AND f.severity = 'critical')::int AS open_critical,
              count(f.id) FILTER (WHERE f.status = 'open' AND f.severity = 'high')::int AS open_high,
              count(f.id) FILTER (WHERE f.status = 'open' AND f.due_at < now())::int AS overdue,
              count(f.id) FILTER (WHERE f.status = 'open' AND f.known_exploited)::int AS known_exploited,
              count(f.id) FILTER (WHERE f.status = 'risk_accepted')::int AS accepted
         FROM asset_link l
         JOIN risk r ON r.tenant_id = l.tenant_id AND r.id = l.object_id
         JOIN asset a ON a.tenant_id = l.tenant_id AND a.id = l.asset_id AND a.status = 'active'
         LEFT JOIN security_finding f ON f.tenant_id = l.tenant_id AND f.asset_id = l.asset_id
        WHERE l.object_type = 'RISK' AND ${coversOrg('RISK', 'DISPLAY', 'r.org_unit_id', '$1')}
        GROUP BY r.id, r.risk_no, r.title
        ORDER BY open_critical DESC, overdue DESC, r.risk_no`,
      [user],
    );
  }

  /**
   * CYB-04: the CISO view. Open and overdue findings by severity, time to fix over the last
   * 90 days, deadline compliance, known-exploited and internet-facing exposure, and inventory
   * hygiene (assets without an owner, or not seen by a sync for 30 days).
   */
  async summary(q: Tx, user: string) {
    const scope = coversOrg('SECURITY_FINDING', 'DISPLAY', 'a.org_unit_id', '$1');
    const bySeverity = await q.query<{ severity: string; open: number; overdue: number; knownExploited: number; fixed90d: number; medianDaysToFix: number | null; fixedWithinSlaPct: number | null }>(
      `SELECT s.severity,
              count(f.id) FILTER (WHERE f.status = 'open')::int AS open,
              count(f.id) FILTER (WHERE f.status = 'open' AND f.due_at < now())::int AS overdue,
              count(f.id) FILTER (WHERE f.status = 'open' AND f.known_exploited)::int AS known_exploited,
              count(f.id) FILTER (WHERE f.status = 'fixed' AND f.closed_at > now() - interval '90 days')::int AS fixed_90d,
              round((percentile_cont(0.5) WITHIN GROUP (ORDER BY extract(epoch FROM f.closed_at - f.first_seen_at) / 86400)
                     FILTER (WHERE f.status = 'fixed' AND f.closed_at > now() - interval '90 days'))::numeric, 1)::float8 AS median_days_to_fix,
              round(100.0 * count(f.id) FILTER (WHERE f.status = 'fixed' AND f.closed_at > now() - interval '90 days' AND f.closed_at <= f.due_at)
                    / nullif(count(f.id) FILTER (WHERE f.status = 'fixed' AND f.closed_at > now() - interval '90 days' AND f.due_at IS NOT NULL), 0), 1)::float8 AS fixed_within_sla_pct
         FROM unnest(ARRAY['critical', 'high', 'medium', 'low', 'info']) WITH ORDINALITY s(severity, ord)
         LEFT JOIN (security_finding f LEFT JOIN asset a ON a.tenant_id = f.tenant_id AND a.id = f.asset_id)
           ON f.severity = s.severity AND (a.id IS NULL OR ${scope})
        GROUP BY s.severity, s.ord ORDER BY s.ord`,
      [user],
    );
    const exposure = (await q.one<Record<string, number>>(
      `SELECT count(DISTINCT a.id) FILTER (WHERE a.internet_facing AND f.severity IN ('critical', 'high'))::int AS internet_facing_assets_with_critical_or_high,
              count(DISTINCT a.id) FILTER (WHERE a.criticality = 'critical')::int AS critical_assets_with_open_findings,
              count(f.id) FILTER (WHERE f.asset_id IS NULL)::int AS findings_without_asset,
              count(f.id) FILTER (WHERE f.kind = 'siem_alert')::int AS open_siem_alerts
         FROM security_finding f LEFT JOIN asset a ON a.tenant_id = f.tenant_id AND a.id = f.asset_id
        WHERE f.status = 'open' AND (a.id IS NULL OR ${scope})`,
      [user],
    ))!;
    const inventory = (await q.one<Record<string, number>>(
      `SELECT count(*)::int AS assets, count(*) FILTER (WHERE owner_id IS NULL)::int AS without_owner,
              count(*) FILTER (WHERE source <> 'manual' AND (last_seen_at IS NULL OR last_seen_at < now() - interval '30 days'))::int AS not_seen_30d,
              count(*) FILTER (WHERE NOT EXISTS (SELECT 1 FROM asset_link l WHERE l.asset_id = a.id AND l.object_type = 'RISK') AND a.criticality IN ('critical', 'high'))::int AS key_assets_without_risk
         FROM asset a WHERE a.status = 'active' AND ${coversOrg('ASSET', 'DISPLAY', 'a.org_unit_id', '$1')}`,
      [user],
    ))!;
    const accepted = (await q.one<{ n: number; expiring30d: number }>(
      `SELECT count(*)::int AS n, count(*) FILTER (WHERE f.accepted_until <= current_date + 30)::int AS expiring_30d
         FROM security_finding f LEFT JOIN asset a ON a.tenant_id = f.tenant_id AND a.id = f.asset_id WHERE f.status = 'risk_accepted' AND (a.id IS NULL OR ${scope})`,
      [user],
    ))!;
    return { bySeverity, exposure, inventory, riskAccepted: { open: accepted.n, expiringIn30Days: accepted.expiring30d }, sla: await this.slaHours(q), asOf: new Date().toISOString() };
  }

  async setSla(q: Tx, actor: string, sla: Record<'critical' | 'high' | 'medium' | 'low', number>) {
    await this.authz.assert(q, actor, 'SECURITY_FINDING', 'CHANGE');
    if (!(sla.critical <= sla.high && sla.high <= sla.medium && sla.medium <= sla.low)) throw badRequest('invalid_sla', 'Deadlines must not be longer for more severe findings');
    const before = await this.slaHours(q);
    await q.query('UPDATE tenant SET vuln_sla_hours = $2 WHERE id = $1', [q.tenantId, sla]);
    await this.audit.record(q, { objectType: 'TENANT', objectId: q.tenantId!, action: 'update', before: { vulnSlaHours: before }, after: { vulnSlaHours: sla } });
    return sla;
  }

  getSla(q: Tx) {
    return this.slaHours(q);
  }
}
