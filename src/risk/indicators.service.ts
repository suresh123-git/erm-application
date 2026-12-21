import { Injectable } from '@nestjs/common';
import { z } from 'zod';
import { AuditService } from '../audit/audit.service.js';
import { badRequest, notFound, preconditionFailed } from '../common/errors.js';
import { newId } from '../common/ids.js';
import type { Tx } from '../database/db.service.js';
import { AuthzService, coversOrg } from '../iam/authz.service.js';
import { AppetiteService } from './appetite.service.js';
import { IssueService } from '../issues/issues.js';
import { NotificationService } from '../notifications/notifications.js';

export const indicatorCreate = z
  .object({
    code: z.string().regex(/^[A-Z][A-Z0-9_-]{1,39}$/),
    kind: z.enum(['KRI', 'KCI']),
    name: z.string().trim().min(3).max(200),
    description: z.string().max(4000).optional(),
    riskId: z.string().uuid().nullable().default(null),
    orgUnitId: z.string().uuid(),
    unit: z.string().trim().min(1).max(30),
    frequency: z.enum(['daily', 'weekly', 'monthly', 'quarterly']),
    direction: z.enum(['higher_is_worse', 'lower_is_worse']),
    amber: z.number(),
    red: z.number(),
    ownerId: z.string().uuid(),
    source: z.enum(['manual', 'api', 'csv']).default('manual'),
  })
  .refine((i) => (i.direction === 'higher_is_worse' ? i.red >= i.amber : i.red <= i.amber), { message: 'Red must be beyond amber in the worse direction', path: ['red'] });
export const indicatorUpdate = z.object({
  name: z.string().trim().min(3).max(200).optional(),
  description: z.string().max(4000).nullable().optional(),
  amber: z.number().optional(),
  red: z.number().optional(),
  ownerId: z.string().uuid().optional(),
  active: z.boolean().optional(),
});
export const valueInput = z.object({ periodEnd: z.iso.date(), value: z.number().finite() });
export const bulkValues = z.object({ values: z.array(valueInput.extend({ code: z.string().min(2).max(40) })).min(1).max(1000) });

interface Indicator { id: string; code: string; kind: string; name: string; riskId: string | null; orgUnitId: string; ownerId: string; direction: string; amber: string; red: string; active: boolean; version: number }
const COLS = 'i.id, i.code, i.kind, i.name, i.description, i.risk_id, i.org_unit_id, i.unit, i.frequency, i.direction, i.amber, i.red, i.owner_id, i.source, i.active, i.version';

export type Rag = 'green' | 'amber' | 'red';
/** RAG status: red and amber thresholds apply in the indicator's worse direction. */
export function rag(direction: string, amber: number, red: number, value: number): Rag {
  const worse = (v: number, t: number) => (direction === 'higher_is_worse' ? v >= t : v <= t);
  return worse(value, red) ? 'red' : worse(value, amber) ? 'amber' : 'green';
}

@Injectable()
export class IndicatorService {
  constructor(
    private readonly audit: AuditService,
    private readonly authz: AuthzService,
    private readonly notifications: NotificationService,
    private readonly issues: IssueService,
    private readonly appetite: AppetiteService,
  ) {}

  async get(q: Tx, user: string, id: string): Promise<Indicator> {
    const i = await q.one<Indicator>(`SELECT ${COLS} FROM indicator i WHERE i.id = $1 AND (i.owner_id = $2 OR ${coversOrg('INDICATOR', 'DISPLAY', 'i.org_unit_id', '$2')})`, [id, user]);
    if (!i) throw notFound('Indicator');
    return i;
  }

  list(q: Tx, user: string, riskId?: string) {
    return q.query(
      `SELECT ${COLS}, v.value AS last_value, v.status AS last_status, v.period_end AS last_period
         FROM indicator i
         LEFT JOIN LATERAL (SELECT value, status, period_end FROM indicator_value x WHERE x.tenant_id = i.tenant_id AND x.indicator_id = i.id ORDER BY period_end DESC LIMIT 1) v ON true
        WHERE (i.owner_id = $1 OR ${coversOrg('INDICATOR', 'DISPLAY', 'i.org_unit_id', '$1')}) AND ($2::uuid IS NULL OR i.risk_id = $2)
        ORDER BY i.code`,
      [user, riskId ?? null],
    );
  }

  async create(q: Tx, actor: string, input: z.infer<typeof indicatorCreate>) {
    await this.authz.assert(q, actor, 'INDICATOR', 'CHANGE', { orgUnitId: input.orgUnitId });
    if (input.riskId && !(await q.one('SELECT 1 FROM risk WHERE id = $1', [input.riskId]))) throw badRequest('invalid_risk', 'The risk does not exist');
    const id = newId();
    await q.query(
      `INSERT INTO indicator (tenant_id, id, code, kind, name, description, risk_id, org_unit_id, unit, frequency, direction, amber, red, owner_id, source, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16)`,
      [q.tenantId, id, input.code, input.kind, input.name, input.description ?? null, input.riskId, input.orgUnitId, input.unit, input.frequency, input.direction, input.amber, input.red, input.ownerId, input.source, actor],
    );
    const row = await this.get(q, actor, id);
    await this.audit.record(q, { objectType: 'INDICATOR', objectId: id, action: 'create', after: { ...row } });
    return row;
  }

  async update(q: Tx, actor: string, id: string, version: number, input: z.infer<typeof indicatorUpdate>) {
    const before = await this.get(q, actor, id);
    await this.authz.assert(q, actor, 'INDICATOR', 'CHANGE', { orgUnitId: before.orgUnitId });
    const amber = input.amber ?? Number(before.amber);
    const red = input.red ?? Number(before.red);
    if (before.direction === 'higher_is_worse' ? red < amber : red > amber) throw badRequest('invalid_thresholds', 'Red must be beyond amber in the worse direction');
    const row = await q.one(
      `UPDATE indicator SET name = coalesce($3, name), description = CASE WHEN $4 THEN $5 ELSE description END, amber = $6, red = $7,
              owner_id = coalesce($8, owner_id), active = coalesce($9, active), version = version + 1, updated_at = now()
        WHERE id = $1 AND version = $2 RETURNING id`,
      [id, version, input.name ?? null, input.description !== undefined, input.description ?? null, amber, red, input.ownerId ?? null, input.active ?? null],
    );
    if (!row) throw preconditionFailed();
    const after = await this.get(q, actor, id);
    await this.audit.record(q, { objectType: 'INDICATOR', objectId: id, action: 'update', before: { ...before }, after: { ...after } });
    return after;
  }

  /**
   * Records a value (a re-capture for the same period is a correction and is audited), derives RAG,
   * and alerts: amber tells the owner; red also tells risk managers covering the org unit; three or
   * more breached periods in a row escalate as a persistent breach.
   */
  async capture(q: Tx, actor: string, ind: Indicator, periodEnd: string, value: number, source: 'manual' | 'api' | 'csv') {
    if (!ind.active) throw badRequest('indicator_inactive', `Indicator ${ind.code} is inactive`);
    if (ind.ownerId !== actor) await this.authz.assert(q, actor, 'INDICATOR', 'CAPTURE', { orgUnitId: ind.orgUnitId });
    const status = rag(ind.direction, Number(ind.amber), Number(ind.red), value);
    const prev = await q.one<{ value: string; status: string }>('SELECT value, status FROM indicator_value WHERE indicator_id = $1 AND period_end = $2', [ind.id, periodEnd]);
    await q.query(
      `INSERT INTO indicator_value (tenant_id, indicator_id, period_end, value, status, source, captured_by) VALUES ($1, $2, $3, $4, $5, $6, $7)
       ON CONFLICT (tenant_id, indicator_id, period_end) DO UPDATE SET value = EXCLUDED.value, status = EXCLUDED.status, source = EXCLUDED.source,
         captured_by = EXCLUDED.captured_by, captured_at = now()`,
      [q.tenantId, ind.id, periodEnd, value, status, source, actor],
    );
    if (prev) {
      await this.audit.record(q, { objectType: 'INDICATOR', objectId: ind.id, action: 'update', before: { [`value:${periodEnd}`]: prev.value }, after: { [`value:${periodEnd}`]: String(value) } });
    }
    let streak = 0;
    if (status !== 'green') {
      const recent = await q.query<{ status: string }>('SELECT status FROM indicator_value WHERE indicator_id = $1 AND period_end <= $2 ORDER BY period_end DESC LIMIT 12', [ind.id, periodEnd]);
      for (const r of recent) {
        if (r.status === 'green') break;
        streak++;
      }
      const payload = { indicatorId: ind.id, code: ind.code, name: ind.name, periodEnd, value, status, consecutiveBreaches: streak };
      const recipients = [ind.ownerId];
      if (status === 'red') {
        const role = await q.one<{ id: string }>("SELECT id FROM role WHERE code = 'RISK_MANAGER'");
        if (role) recipients.push(...(await this.authz.roleHolders(q, role.id, ind.orgUnitId)));
      }
      await this.notifications.notify(q, recipients, streak >= 3 ? 'kri.persistent_breach' : `kri.${status}`, payload);
    }
    // A persistent red breach becomes an issue (one open issue per indicator at a time).
    let issue = null;
    if (status === 'red' && streak >= 3) {
      issue = await this.issues.raise(q, {
        sourceType: 'kri', sourceId: ind.id, title: `${ind.code} breached red for ${streak} periods`,
        description: `${ind.name}: ${value} at ${periodEnd} (red threshold ${ind.red}).`, severity: 'high', orgUnitId: ind.orgUnitId, ownerId: ind.ownerId,
      });
    }
    // Appetite limits judge the newest value only; a late correction to an old period does not reopen a breach.
    const newest = await q.one<{ periodEnd: string }>('SELECT period_end FROM indicator_value WHERE indicator_id = $1 ORDER BY period_end DESC LIMIT 1', [ind.id]);
    const appetite = newest?.periodEnd === periodEnd ? await this.appetite.evaluateKri(q, ind.id, value) : 'not_latest';
    return { indicatorId: ind.id, code: ind.code, periodEnd, value, status, consecutiveBreaches: streak, corrected: !!prev, issue, appetite };
  }

  /** Bulk feed (API or CSV): each row succeeds or fails on its own, and the response says which. */
  async captureMany(q: Tx, actor: string, rows: { code: string; periodEnd: string; value: number }[], source: 'api' | 'csv') {
    const results: unknown[] = [];
    const errors: { row: number; code: string; error: string }[] = [];
    const cache = new Map<string, Indicator | null>();
    for (const [n, r] of rows.entries()) {
      if (!cache.has(r.code)) cache.set(r.code, (await q.one<Indicator>(`SELECT ${COLS} FROM indicator i WHERE i.code = $1`, [r.code])) ?? null);
      const ind = cache.get(r.code);
      if (!ind) {
        errors.push({ row: n + 1, code: r.code, error: 'unknown indicator' });
        continue;
      }
      try {
        await q.query('SAVEPOINT cap');
        results.push(await this.capture(q, actor, ind, r.periodEnd, r.value, source));
        await q.query('RELEASE SAVEPOINT cap');
      } catch (e) {
        await q.query('ROLLBACK TO SAVEPOINT cap');
        errors.push({ row: n + 1, code: r.code, error: (e as Error).message });
      }
    }
    return { accepted: results.length, rejected: errors.length, results, errors };
  }

  /** Parses "code,period_end,value" CSV (header required). Rejects the whole file on a malformed line. */
  parseCsv(text: string) {
    const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    const header = lines.shift()?.toLowerCase().replace(/\s/g, '');
    if (header !== 'code,period_end,value') throw badRequest('invalid_csv', 'The first line must be: code,period_end,value');
    if (lines.length > 5000) throw badRequest('invalid_csv', 'At most 5000 rows per file');
    return lines.map((l, i) => {
      const [code, periodEnd, raw] = l.split(',').map((c) => c.trim().replace(/^"|"$/g, ''));
      const value = Number(raw);
      const ok = valueInput.safeParse({ periodEnd, value });
      if (!code || !ok.success || raw === '') throw badRequest('invalid_csv', `Line ${i + 2} is not valid: ${l.slice(0, 80)}`);
      return { code, periodEnd: periodEnd!, value };
    });
  }

  series(q: Tx, id: string, from?: string, to?: string) {
    return q.query(
      `SELECT period_end, value, status, source, captured_at FROM indicator_value
        WHERE indicator_id = $1 AND ($2::date IS NULL OR period_end >= $2) AND ($3::date IS NULL OR period_end <= $3) ORDER BY period_end`,
      [id, from ?? null, to ?? null],
    );
  }
}
