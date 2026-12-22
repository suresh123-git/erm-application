import { Inject, Injectable } from '@nestjs/common';
import { createGzip } from 'node:zlib';
import { z } from 'zod';
import { AuditService } from '../audit/audit.service.js';
import { SecurityEventService } from '../audit/security-event.service.js';
import { badRequest, conflict, notFound } from '../common/errors.js';
import { newId } from '../common/ids.js';
import { Db, Tx } from '../database/db.service.js';
import { BLOB_STORE, BlobStore, sha256 } from '../evidence/storage.js';
import { tenantCalendar } from './calendar.js';

export const settingsUpdate = z.object({
  timeZone: z.string().min(1).max(64).optional(),
  fiscalYearStartMonth: z.number().int().min(1).max(12).optional(),
});
export const statusChange = z.object({ status: z.enum(['active', 'suspended', 'closed']), reason: z.string().trim().min(5).max(500) });
export const limitsUpdate = z.object({
  requestsPerMinute: z.number().int().positive().optional(),
  userRequestsPerMinute: z.number().int().positive().optional(),
  storageBytes: z.number().int().positive().optional(),
});
export const purgeInput = z.object({ confirmCode: z.string().min(2).max(40) });

/** Columns holding encrypted credentials: exported as "[redacted]", never in the clear or sealed. */
const REDACT = new Set(['secret_enc', 'url_enc']);

@Injectable()
export class TenantLifecycleService {
  constructor(
    private readonly db: Db,
    private readonly audit: AuditService,
    private readonly events: SecurityEventService,
    @Inject(BLOB_STORE) private readonly store: BlobStore,
  ) {}

  // ---------- settings (tenant admin) ----------
  async settings(q: Tx) {
    const t = await q.one('SELECT id, code, name, region, data_residency, time_zone, fiscal_year_start_month, status FROM tenant WHERE id = $1', [q.tenantId]);
    return { ...t, calendar: await tenantCalendar(q) };
  }

  async updateSettings(q: Tx, input: z.infer<typeof settingsUpdate>) {
    if (input.timeZone && !(await q.one('SELECT 1 FROM pg_timezone_names WHERE name = $1', [input.timeZone]))) {
      throw badRequest('invalid_time_zone', 'Use an IANA time zone name such as Asia/Kolkata');
    }
    const before = await q.one<{ timeZone: string; fiscalYearStartMonth: number }>('SELECT time_zone, fiscal_year_start_month FROM tenant WHERE id = $1', [q.tenantId]);
    await q.query('UPDATE tenant SET time_zone = coalesce($2, time_zone), fiscal_year_start_month = coalesce($3, fiscal_year_start_month), updated_at = now() WHERE id = $1', [
      q.tenantId, input.timeZone ?? null, input.fiscalYearStartMonth ?? null,
    ]);
    await this.audit.record(q, { objectType: 'TENANT', objectId: q.tenantId!, action: 'update', before: { ...before }, after: { ...before, ...input } });
    // The transaction started in the old zone: switch it so the answer shows the new local date.
    const tz = (await q.one<{ tz: string }>('SELECT time_zone AS tz FROM tenant WHERE id = $1', [q.tenantId]))!.tz;
    await q.query("SELECT set_config('TimeZone', $1, true)", [tz]);
    return this.settings(q);
  }

  // ---------- full export (data portability, offboarding) ----------
  /**
   * Every tenant table as gzipped NDJSON: a header line, then {"table", "row"} lines. Rows are read
   * with a cursor in batches, so large tenants never hold a full table in memory. Evidence files are
   * listed (document_version rows with hashes) and downloaded separately through the documents API.
   */
  async export(q: Tx, actor: string | null) {
    const tables = (await q.query<{ name: string }>(
      `SELECT c.table_name AS name FROM information_schema.columns c
         JOIN information_schema.tables t ON t.table_schema = c.table_schema AND t.table_name = c.table_name AND t.table_type = 'BASE TABLE'
        WHERE c.table_schema = 'public' AND c.column_name = 'tenant_id' AND c.table_name NOT IN ('tenant_export', 'rate_bucket')
        ORDER BY 1`,
    )).map((r) => r.name);
    const gzip = createGzip();
    const chunks: Buffer[] = [];
    gzip.on('data', (c: Buffer) => chunks.push(c));
    const done = new Promise<void>((resolve, reject) => {
      gzip.on('end', resolve);
      gzip.on('error', reject);
    });
    const write = (obj: unknown) => new Promise<void>((r) => (gzip.write(`${JSON.stringify(obj)}\n`) ? r() : gzip.once('drain', () => r())));
    await write({ format: 'erm-tenant-export', version: 1, tenantId: q.tenantId, exportedAt: new Date().toISOString(), tables });
    let rows = 0;
    for (const table of tables) {
      // Raw rows (snake_case) via a cursor; RLS limits every read to this tenant.
      const cursor = `exp_${table}`;
      await q.query(`DECLARE ${cursor} NO SCROLL CURSOR FOR SELECT * FROM ${table}`);
      for (;;) {
        const batch = await q.queryRaw(`FETCH 5000 FROM ${cursor}`);
        if (!batch.length) break;
        for (const r of batch) {
          for (const k of Object.keys(r)) if (REDACT.has(k)) r[k] = '[redacted]';
          await write({ table, row: r });
          rows++;
        }
      }
      await q.query(`CLOSE ${cursor}`);
    }
    gzip.end();
    await done;
    const body = Buffer.concat(chunks);
    const id = newId();
    const key = `${q.tenantId}/tenant-exports/${id}.ndjson.gz`;
    await this.store.put(key, body);
    await q.query('INSERT INTO tenant_export (tenant_id, id, storage_key, sha256, size_bytes, tables, rows, requested_by) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)', [
      q.tenantId, id, key, sha256(body), body.length, tables.length, rows, actor,
    ]);
    await this.events.record(q, 'tenant.exported', { exportId: id, tables: tables.length, rows });
    return q.one('SELECT id, status, sha256, size_bytes, tables, rows, created_at FROM tenant_export WHERE id = $1', [id]);
  }

  listExports(q: Tx) {
    return q.query('SELECT id, status, sha256, size_bytes, tables, rows, requested_by, created_at FROM tenant_export ORDER BY created_at DESC');
  }

  async downloadExport(q: Tx, id: string) {
    const e = await q.one<{ storageKey: string; sha256: string; createdAt: Date }>("SELECT storage_key, sha256, created_at FROM tenant_export WHERE id = $1 AND status = 'ready'", [id]);
    if (!e) throw notFound('Export');
    const body = await this.store.get(e.storageKey);
    if (sha256(body) !== e.sha256) throw new Error('export integrity check failed');
    await this.events.record(q, 'tenant.export_downloaded', { exportId: id });
    return { body, filename: `tenant-export-${new Date(e.createdAt).toISOString().slice(0, 10)}.ndjson.gz` };
  }

  // ---------- platform operations ----------
  async setStatus(tenantId: string, input: z.infer<typeof statusChange>) {
    const t = await this.db.global((g) => g.one<{ status: string; code: string }>('SELECT status, code FROM tenant WHERE id = $1', [tenantId]));
    if (!t) throw notFound('Tenant');
    if (t.status === 'closed' && input.status !== 'closed') throw conflict('tenant_closed', 'A closed tenant cannot be reopened; restore from backup if this was a mistake');
    await this.db.updateTenantRow(tenantId, 'UPDATE tenant SET status = $2, status_reason = $3, status_changed_at = now(), updated_at = now() WHERE id = $1 RETURNING id', [tenantId, input.status, input.reason]);
    await this.db.txAs(tenantId, null, (q) => this.events.record(q, 'tenant.status_changed', { from: t.status, to: input.status, reason: input.reason }));
    return this.db.global((g) => g.one('SELECT id, code, status, status_reason, status_changed_at FROM tenant WHERE id = $1', [tenantId]));
  }

  async setLimits(tenantId: string, input: z.infer<typeof limitsUpdate>) {
    const r = await this.db.updateTenantRow(tenantId, 'UPDATE tenant SET limits = $2, updated_at = now() WHERE id = $1 RETURNING id, code, limits', [tenantId, input]);
    if (!r) throw notFound('Tenant');
    await this.db.txAs(tenantId, null, (q) => this.events.record(q, 'tenant.limits_changed', { ...input }));
    return r;
  }

  async purge(tenantId: string, confirmCode: string) {
    try {
      // Data first, in the tenant's own database; then the directory row, if that is elsewhere.
      const result = await this.db.atHome(tenantId, (g) => g.one<{ result: unknown }>('SELECT app_purge_tenant($1, $2) AS result', [tenantId, confirmCode]).then((r) => r!.result));
      if ((await this.db.home(tenantId)) !== 'shared') await this.db.global((g) => g.query('SELECT app_purge_tenant($1, $2)', [tenantId, confirmCode]));
      return result;
    } catch (e) {
      const msg = (e as Error).message;
      if (/confirmation|30 days|not found/.test(msg)) throw conflict('purge_refused', msg);
      throw e;
    }
  }
}
