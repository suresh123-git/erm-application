import { Injectable } from '@nestjs/common';
import { z } from 'zod';
import { AuditService } from '../audit/audit.service.js';
import { badRequest, conflict, forbidden, notFound, preconditionFailed } from '../common/errors.js';
import { newId } from '../common/ids.js';
import { Tx } from '../database/db.service.js';
import { assertDifferentActors, AuthzService, coversOrg } from '../iam/authz.service.js';
import { NotificationService } from '../notifications/notifications.js';
import { BRSR_ATTRIBUTES, derive, type Formula } from './catalog.js';

const code = z.string().regex(/^[A-Z][A-Z0-9_]{1,39}$/);
const formula = z.object({ num: z.array(code).min(1).max(10), den: z.array(code).max(10).optional(), scale: z.number().positive().max(1e9).optional() });
export const metricCreate = z.object({
  code,
  name: z.string().trim().min(3).max(200),
  pillar: z.enum(['E', 'S', 'G']),
  topic: z.string().trim().min(2).max(100),
  unit: z.string().trim().min(1).max(40),
  aggregation: z.enum(['sum', 'avg', 'max', 'min']).optional(),
  formula: formula.optional(),
  decimals: z.number().int().min(0).max(6).default(2),
  higherIsBetter: z.boolean().optional(),
  brsrAttribute: z.number().int().min(1).max(9).optional(),
  brsrRef: z.string().max(40).optional(),
  ghgScope: z.number().int().min(1).max(3).optional(),
  description: z.string().max(2000).optional(),
}).refine((m) => !!m.aggregation !== !!m.formula, { message: 'Give an aggregation for a collected metric or a formula for a derived one, not both' });
export const metricUpdate = z.object({ name: z.string().trim().min(3).max(200).optional(), description: z.string().max(2000).nullable().optional(), active: z.boolean().optional(), higherIsBetter: z.boolean().nullable().optional() });
export const periodCreate = z.object({ code: z.string().regex(/^[A-Z0-9][A-Z0-9_-]{1,19}$/), startsOn: z.iso.date(), endsOn: z.iso.date(), dueOn: z.iso.date() });
export const targetInput = z.object({ metricCode: code, periodId: z.string().uuid(), value: z.number(), note: z.string().max(1000).optional() });
export const requestInput = z.object({ periodId: z.string().uuid(), metricCodes: z.array(code).min(1).max(100), orgUnitIds: z.array(z.string().uuid()).min(1).max(200), ownerId: z.string().uuid() });
export const submitInput = z.object({
  value: z.number().finite(),
  method: z.string().trim().max(2000).optional(),
  evidenceIds: z.array(z.string().uuid()).max(20).default([]),
  comment: z.string().trim().max(2000).optional(),
  // Changing an approved value is a restatement: it needs a reason and goes through review again.
  restatementReason: z.string().trim().min(10).max(2000).optional(),
});
export const reviewInput = z.object({ decision: z.enum(['approve', 'reject']), comment: z.string().trim().max(2000).optional() });
export const climateInput = z.object({
  climateType: z.enum(['physical_acute', 'physical_chronic', 'transition_policy', 'transition_technology', 'transition_market', 'transition_reputation']),
  timeHorizon: z.enum(['short', 'medium', 'long']),
  scenario: z.string().trim().max(100).optional(),
  financialImpact: z.number().nonnegative().max(1e15).optional(),
  currency: z.string().regex(/^[A-Z]{3}$/).default('INR'),
});

interface Metric { id: string; code: string; name: string; pillar: string; topic: string; unit: string; kind: 'input' | 'derived'; aggregation: string | null; formula: Formula | null; decimals: number; higherIsBetter: boolean | null; brsrAttribute: number | null; brsrRef: string | null; active: boolean }
interface Period { id: string; code: string; startsOn: string; endsOn: string; dueOn: string; status: string }
interface Value { id: string; periodId: string; metricId: string; orgUnitId: string; ownerId: string; value: string | null; status: string; submittedBy: string | null; evidenceIds: string[]; version: number }

const METRIC = 'id, code, name, pillar, topic, unit, kind, aggregation, formula, decimals, higher_is_better, brsr_attribute, brsr_ref, ghg_scope, description, source, active';
const VALUE = `v.id, v.period_id, v.metric_id, v.org_unit_id, v.owner_id, v.value::text AS value, v.method, v.evidence_ids, v.comment, v.status, v.submitted_by, v.submitted_at,
  v.reviewed_by, v.reviewed_at, v.review_comment, v.restatements, v.version`;
const round = (n: number | null, d: number) => (n === null ? null : Math.round(n * 10 ** d) / 10 ** d);

/**
 * ESG data (ESG-01, ESG-02). Metrics are collected per org unit and period from named people, with
 * method and evidence, and approved by someone else. Approved values are the only ones reported; a
 * changed approved value is a restatement, kept in the history with its reason. Reports roll values
 * up an org tree, compute intensities and shares from the approved inputs, compare with the prior
 * period and with targets, and lay out the nine BRSR Core attributes with what is ready for assurance.
 */
@Injectable()
export class EsgService {
  constructor(
    private readonly audit: AuditService,
    private readonly authz: AuthzService,
    private readonly notifications: NotificationService,
  ) {}

  // ---------- catalog ----------

  metrics(q: Tx) {
    return q.query(`SELECT ${METRIC} FROM esg_metric ORDER BY pillar, topic, code`);
  }

  private async metricsByCode(q: Tx): Promise<Map<string, Metric>> {
    return new Map((await q.query<Metric>(`SELECT ${METRIC} FROM esg_metric`)).map((m) => [m.code, m]));
  }

  async createMetric(q: Tx, user: string, input: z.infer<typeof metricCreate>) {
    const all = await this.metricsByCode(q);
    if (all.has(input.code)) throw conflict('metric_exists', `Metric ${input.code} exists`);
    if (input.formula) {
      for (const c of [...input.formula.num, ...(input.formula.den ?? [])]) {
        const m = all.get(c);
        if (!m) throw badRequest('invalid_formula', `Formula uses unknown metric ${c}`);
        if (m.kind !== 'input') throw badRequest('invalid_formula', `Formula inputs must be collected metrics; ${c} is derived`);
      }
    }
    const id = newId();
    await q.query(
      `INSERT INTO esg_metric (tenant_id, id, code, name, pillar, topic, unit, kind, aggregation, formula, decimals, higher_is_better, brsr_attribute, brsr_ref, ghg_scope, description)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16)`,
      [q.tenantId, id, input.code, input.name, input.pillar, input.topic, input.unit, input.formula ? 'derived' : 'input', input.aggregation ?? null, input.formula ? JSON.stringify(input.formula) : null,
        input.decimals, input.higherIsBetter ?? null, input.brsrAttribute ?? null, input.brsrRef ?? null, input.ghgScope ?? null, input.description ?? null],
    );
    await this.audit.record(q, { objectType: 'ESG_METRIC', objectId: id, action: 'create', after: input });
    return q.one(`SELECT ${METRIC} FROM esg_metric WHERE id = $1`, [id]);
  }

  async updateMetric(q: Tx, id: string, input: z.infer<typeof metricUpdate>) {
    const r = await q.one(
      `UPDATE esg_metric SET name = coalesce($2, name), description = CASE WHEN $3::boolean THEN $4 ELSE description END, active = coalesce($5, active),
              higher_is_better = CASE WHEN $6::boolean THEN $7 ELSE higher_is_better END WHERE id = $1 RETURNING ${METRIC}`,
      [id, input.name ?? null, input.description !== undefined, input.description ?? null, input.active ?? null, input.higherIsBetter !== undefined, input.higherIsBetter ?? null],
    );
    if (!r) throw notFound('Metric');
    await this.audit.record(q, { objectType: 'ESG_METRIC', objectId: id, action: 'update', before: null, after: input });
    return r;
  }

  // ---------- periods and targets ----------

  periods(q: Tx) {
    return q.query("SELECT id, code, starts_on::text, ends_on::text, due_on::text, status, locked_at FROM esg_period ORDER BY starts_on DESC");
  }

  private async period(q: Tx, id: string) {
    const p = await q.one<Period>('SELECT id, code, starts_on::text, ends_on::text, due_on::text, status FROM esg_period WHERE id = $1', [id]);
    if (!p) throw notFound('Period');
    return p;
  }

  async createPeriod(q: Tx, input: z.infer<typeof periodCreate>) {
    if (input.endsOn <= input.startsOn) throw badRequest('invalid_dates', 'The period ends before it starts');
    if (await q.one('SELECT 1 FROM esg_period WHERE code = $1', [input.code])) throw conflict('period_exists', `Period ${input.code} exists`);
    if (await q.one('SELECT code FROM esg_period WHERE daterange(starts_on, ends_on, \'[]\') && daterange($1::date, $2::date, \'[]\')', [input.startsOn, input.endsOn])) throw conflict('period_overlap', 'Periods may not overlap');
    const id = newId();
    await q.query('INSERT INTO esg_period (tenant_id, id, code, starts_on, ends_on, due_on) VALUES ($1, $2, $3, $4, $5, $6)', [q.tenantId, id, input.code, input.startsOn, input.endsOn, input.dueOn]);
    await this.audit.record(q, { objectType: 'ESG_PERIOD', objectId: id, action: 'create', after: input });
    return this.period(q, id);
  }

  /** Locks a period for reporting; values can no longer change. Refused while values await review. */
  async lockPeriod(q: Tx, user: string, id: string) {
    const p = await this.period(q, id);
    if (p.status === 'locked') throw conflict('already_locked', 'The period is locked');
    const waiting = await q.one<{ n: number }>("SELECT count(*)::int AS n FROM esg_value WHERE period_id = $1 AND status = 'submitted'", [id]);
    if (waiting!.n) throw conflict('values_waiting', `${waiting!.n} value(s) still wait for review`);
    await q.query("UPDATE esg_period SET status = 'locked', locked_by = $2, locked_at = now() WHERE id = $1", [id, user]);
    await this.audit.record(q, { objectType: 'ESG_PERIOD', objectId: id, action: 'transition', before: { status: 'open' }, after: { status: 'locked' } });
    return this.period(q, id);
  }

  async setTarget(q: Tx, user: string, input: z.infer<typeof targetInput>) {
    const m = (await this.metricsByCode(q)).get(input.metricCode);
    if (!m) throw badRequest('invalid_reference', `Unknown metric ${input.metricCode}`);
    await this.period(q, input.periodId);
    await q.query(
      'INSERT INTO esg_target (tenant_id, metric_id, period_id, value, note, set_by) VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT (tenant_id, metric_id, period_id) DO UPDATE SET value = EXCLUDED.value, note = EXCLUDED.note, set_by = EXCLUDED.set_by, set_at = now()',
      [q.tenantId, m.id, input.periodId, input.value, input.note ?? null, user],
    );
    await this.audit.record(q, { objectType: 'ESG_METRIC', objectId: m.id, action: 'update', before: null, after: { target: input } });
    return { metricCode: m.code, periodId: input.periodId, value: input.value };
  }

  // ---------- collection ----------

  /** Asks one person for metrics of some org units in a period; existing requests are left alone. */
  async request(q: Tx, user: string, input: z.infer<typeof requestInput>) {
    const p = await this.period(q, input.periodId);
    if (p.status !== 'open') throw conflict('period_locked', 'The period is locked');
    if (!(await q.one("SELECT 1 FROM app_user WHERE id = $1 AND status = 'active'", [input.ownerId]))) throw badRequest('invalid_reference', 'The data owner is not an active user');
    const all = await this.metricsByCode(q);
    const metrics = input.metricCodes.map((c) => {
      const m = all.get(c);
      if (!m || !m.active) throw badRequest('invalid_reference', `Unknown or inactive metric ${c}`);
      if (m.kind !== 'input') throw badRequest('derived_metric', `${c} is computed, not collected`);
      return m;
    });
    for (const ou of input.orgUnitIds) await this.authz.assert(q, user, 'ESG', 'COLLECT', { orgUnitId: ou });
    let created = 0;
    for (const ou of input.orgUnitIds) {
      for (const m of metrics) {
        const r = await q.query('INSERT INTO esg_value (tenant_id, id, period_id, metric_id, org_unit_id, owner_id) VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT (tenant_id, period_id, metric_id, org_unit_id) DO NOTHING RETURNING id', [
          q.tenantId, newId(), input.periodId, m.id, ou, input.ownerId,
        ]);
        created += r.length;
      }
    }
    if (created) await this.notifications.notify(q, [input.ownerId], 'esg.data_requested', { period: p.code, count: created, dueOn: p.dueOn });
    return { requested: created, skippedExisting: metrics.length * input.orgUnitIds.length - created };
  }

  /** What the person is asked to provide, with what they already sent. */
  mine(q: Tx, user: string) {
    return q.query(
      `SELECT ${VALUE}, m.code AS metric_code, m.name AS metric_name, m.unit, o.name AS org_unit, p.code AS period, p.due_on::text AS due_on FROM esg_value v
         JOIN esg_metric m ON m.tenant_id = v.tenant_id AND m.id = v.metric_id JOIN org_unit o ON o.tenant_id = v.tenant_id AND o.id = v.org_unit_id JOIN esg_period p ON p.tenant_id = v.tenant_id AND p.id = v.period_id
        WHERE v.owner_id = $1 AND p.status = 'open' ORDER BY p.due_on, m.code`,
      [user],
    );
  }

  private async value(q: Tx, id: string, lock = false) {
    const v = await q.one<Value>(`SELECT ${VALUE} FROM esg_value v WHERE v.id = $1${lock ? ' FOR UPDATE' : ''}`, [id]);
    if (!v) throw notFound('ESG value');
    return v;
  }

  async get(q: Tx, user: string, id: string) {
    const v = await this.value(q, id);
    if (v.ownerId !== user && !(await this.authz.has(q, user, 'ESG', 'DISPLAY', { orgUnitId: v.orgUnitId }))) throw forbidden('Missing permission ESG/DISPLAY');
    const history = await q.query('SELECT event, value::text AS value, evidence_ids, actor_id, comment, at FROM esg_value_history WHERE value_id = $1 ORDER BY at', [id]);
    // The names the screens show, and whether the year is locked, so the owner needs no ESG/DISPLAY to read them.
    const about = await q.one(
      `SELECT m.code AS metric_code, m.name AS metric_name, m.unit, o.name AS org_unit, p.code AS period, p.due_on::text AS due_on, p.status AS period_status FROM esg_value v
         JOIN esg_metric m ON m.tenant_id = v.tenant_id AND m.id = v.metric_id JOIN org_unit o ON o.tenant_id = v.tenant_id AND o.id = v.org_unit_id JOIN esg_period p ON p.tenant_id = v.tenant_id AND p.id = v.period_id
        WHERE v.id = $1`,
      [id],
    );
    return { ...v, ...about, history };
  }

  async list(q: Tx, user: string, f: { periodId: string; status?: string; metricCode?: string }) {
    return q.query(
      `SELECT ${VALUE}, m.code AS metric_code, m.name AS metric_name, m.unit, o.name AS org_unit FROM esg_value v
         JOIN esg_metric m ON m.tenant_id = v.tenant_id AND m.id = v.metric_id JOIN org_unit o ON o.tenant_id = v.tenant_id AND o.id = v.org_unit_id
        WHERE v.period_id = $2 AND ($3::text IS NULL OR v.status = $3) AND ($4::text IS NULL OR m.code = $4) AND ${coversOrg('ESG', 'DISPLAY', 'v.org_unit_id', '$1')}
        ORDER BY m.code, o.name`,
      [user, f.periodId, f.status ?? null, f.metricCode ?? null],
    );
  }

  async submit(q: Tx, user: string, id: string, version: number, input: z.infer<typeof submitInput>) {
    const v = await this.value(q, id, true);
    if (v.ownerId !== user) throw forbidden('Only the person asked for this value can submit it');
    if (v.version !== version) throw preconditionFailed();
    const p = await this.period(q, v.periodId);
    if (p.status !== 'open') throw conflict('period_locked', 'The period is locked; values can no longer change');
    if (v.status === 'submitted') throw conflict('awaiting_review', 'This value is waiting for review');
    const restating = v.status === 'approved';
    if (restating && !input.restatementReason) throw badRequest('restatement_reason_required', 'This value was approved: say why it changes (restatementReason)');
    const metric = (await q.one<{ unit: string }>('SELECT unit FROM esg_metric WHERE id = $1', [v.metricId]))!;
    if (metric.unit === '%' && (input.value < 0 || input.value > 100)) throw badRequest('out_of_range', 'A percentage is between 0 and 100');
    if (input.value < 0 && metric.unit !== '%') throw badRequest('out_of_range', 'ESG quantities cannot be negative');
    if (input.evidenceIds.length) {
      const found = await q.query<{ id: string }>("SELECT id FROM document WHERE id = ANY($1::uuid[]) AND status = 'active'", [input.evidenceIds]);
      if (found.length !== new Set(input.evidenceIds).size) throw badRequest('invalid_reference', 'Evidence must be documents uploaded to this workspace');
    }
    await q.query(
      `UPDATE esg_value SET value = $2, method = $3, evidence_ids = $4, comment = $5, status = 'submitted', submitted_by = $6, submitted_at = now(), reviewed_by = NULL, reviewed_at = NULL,
              review_comment = NULL, restatements = restatements + $7, version = version + 1 WHERE id = $1`,
      [id, input.value, input.method ?? null, input.evidenceIds, input.comment ?? null, user, restating ? 1 : 0],
    );
    await q.query('INSERT INTO esg_value_history (tenant_id, id, value_id, event, value, evidence_ids, actor_id, comment) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)', [
      q.tenantId, newId(), id, restating ? 'restated' : 'submitted', input.value, input.evidenceIds, user, restating ? input.restatementReason : (input.comment ?? null),
    ]);
    await this.audit.record(q, { objectType: 'ESG_VALUE', objectId: id, action: 'update', before: { value: v.value, status: v.status }, after: { value: input.value, status: 'submitted', restated: restating } });
    const m = (await q.one<{ name: string }>('SELECT name FROM esg_metric WHERE id = $1', [v.metricId]))!;
    const ou = (await q.one<{ name: string }>('SELECT name FROM org_unit WHERE id = $1', [v.orgUnitId]))!;
    await this.notifications.notify(q, (await this.authz.holders(q, 'ESG', 'APPROVE', v.orgUnitId)).filter((x) => x !== user), 'esg.value_submitted', { id, metric: m.name, orgUnit: ou.name, value: input.value, period: p.code });
    return this.get(q, user, id);
  }

  async review(q: Tx, user: string, id: string, version: number, input: z.infer<typeof reviewInput>) {
    const v = await this.value(q, id, true);
    await this.authz.assert(q, user, 'ESG', 'APPROVE', { orgUnitId: v.orgUnitId });
    if (v.version !== version) throw preconditionFailed();
    if (v.status !== 'submitted') throw conflict('not_submitted', 'Only a submitted value can be reviewed');
    assertDifferentActors(v.submittedBy, user, 'The person who submitted a value cannot approve it');
    if (input.decision === 'reject' && !input.comment) throw badRequest('comment_required', 'Say what needs to change');
    const status = input.decision === 'approve' ? 'approved' : 'rejected';
    await q.query('UPDATE esg_value SET status = $2, reviewed_by = $3, reviewed_at = now(), review_comment = $4, version = version + 1 WHERE id = $1', [id, status, user, input.comment ?? null]);
    await q.query('INSERT INTO esg_value_history (tenant_id, id, value_id, event, value, evidence_ids, actor_id, comment) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)', [
      q.tenantId, newId(), id, status, v.value, v.evidenceIds, user, input.comment ?? null,
    ]);
    await this.audit.record(q, { objectType: 'ESG_VALUE', objectId: id, action: 'transition', before: { status: 'submitted' }, after: { status } });
    if (status === 'rejected') {
      const m = (await q.one<{ name: string }>('SELECT name FROM esg_metric WHERE id = $1', [v.metricId]))!;
      await this.notifications.notify(q, [v.ownerId], 'esg.value_rejected', { id, metric: m.name, comment: input.comment });
    }
    return this.get(q, user, id);
  }

  // ---------- reporting ----------

  private async subtree(q: Tx, root: string): Promise<string[]> {
    return (await q.query<{ id: string }>('WITH RECURSIVE t AS (SELECT id FROM org_unit WHERE id = $1 UNION ALL SELECT o.id FROM org_unit o JOIN t ON o.parent_id = t.id) SELECT id FROM t', [root])).map((r) => r.id);
  }

  /** Approved inputs combined over the scope, then derived metrics; with coverage per metric. */
  private async compute(q: Tx, periodId: string, units: string[], metrics: Metric[]) {
    const agg = await q.query<{ metricId: string; sum: string | null; avg: string | null; max: string | null; min: string | null; approved: number; total: number; evidenced: number }>(
      `SELECT v.metric_id, sum(v.value) FILTER (WHERE v.status = 'approved')::text AS sum, avg(v.value) FILTER (WHERE v.status = 'approved')::text AS avg,
              max(v.value) FILTER (WHERE v.status = 'approved')::text AS max, min(v.value) FILTER (WHERE v.status = 'approved')::text AS min,
              count(*) FILTER (WHERE v.status = 'approved')::int AS approved, count(*)::int AS total,
              count(*) FILTER (WHERE v.status = 'approved' AND cardinality(v.evidence_ids) > 0)::int AS evidenced
         FROM esg_value v WHERE v.period_id = $1 AND v.org_unit_id = ANY($2::uuid[]) GROUP BY v.metric_id`,
      [periodId, units],
    );
    const byId = new Map(agg.map((a) => [a.metricId, a]));
    const values = new Map<string, number | null>();
    const coverage = new Map<string, { approved: number; requested: number; evidenced: number }>();
    for (const m of metrics.filter((x) => x.kind === 'input')) {
      const a = byId.get(m.id);
      const raw = a ? a[m.aggregation as 'sum' | 'avg' | 'max' | 'min'] : null;
      // Only complete data is reported: a metric with values still outstanding has no total yet.
      values.set(m.code, a && a.approved === a.total && raw !== null ? Number(raw) : null);
      coverage.set(m.code, { approved: a?.approved ?? 0, requested: a?.total ?? 0, evidenced: a?.evidenced ?? 0 });
    }
    for (const m of metrics.filter((x) => x.kind === 'derived')) values.set(m.code, derive(m.formula!, values));
    return { values, coverage };
  }

  async summary(q: Tx, user: string, periodId: string, orgUnitId?: string) {
    const root = orgUnitId ?? (await q.one<{ id: string }>('SELECT id FROM org_unit WHERE parent_id IS NULL'))!.id;
    await this.authz.assert(q, user, 'ESG', 'DISPLAY', { orgUnitId: root });
    const p = await this.period(q, periodId);
    const prior = await q.one<{ id: string; code: string }>('SELECT id, code FROM esg_period WHERE ends_on < $1 ORDER BY ends_on DESC LIMIT 1', [p.startsOn]);
    const metrics = (await q.query<Metric>(`SELECT ${METRIC} FROM esg_metric WHERE active ORDER BY pillar, topic, code`));
    const units = await this.subtree(q, root);
    const now = await this.compute(q, periodId, units, metrics);
    const before = prior ? await this.compute(q, prior.id, units, metrics) : null;
    const targets = new Map((await q.query<{ metricId: string; value: string }>('SELECT metric_id, value::text FROM esg_target WHERE period_id = $1', [periodId])).map((t) => [t.metricId, Number(t.value)]));
    const rows = metrics.map((m) => {
      const value = round(now.values.get(m.code) ?? null, m.decimals);
      const previous = before ? round(before.values.get(m.code) ?? null, m.decimals) : null;
      const target = targets.get(m.id) ?? null;
      const change = value !== null && previous !== null && previous !== 0 ? round(((value - previous) / Math.abs(previous)) * 100, 1) : null;
      const onTrack = value === null || target === null || m.higherIsBetter === null ? null : m.higherIsBetter ? value >= target : value <= target;
      return { code: m.code, name: m.name, pillar: m.pillar, topic: m.topic, unit: m.unit, kind: m.kind, value, previous, changePct: change, target, onTrack, brsrAttribute: m.brsrAttribute, brsrRef: m.brsrRef, coverage: now.coverage.get(m.code) ?? null };
    });
    return { period: p, priorPeriod: prior?.code ?? null, orgUnitId: root, metrics: rows };
  }

  /** The nine BRSR Core attributes, each with its metrics and whether its data is ready for assurance. */
  async brsrCore(q: Tx, user: string, periodId: string) {
    const s = await this.summary(q, user, periodId);
    const attributes = Object.entries(BRSR_ATTRIBUTES).map(([n, name]) => {
      const ms = s.metrics.filter((m) => m.brsrAttribute === Number(n));
      const inputs = ms.filter((m) => m.kind === 'input');
      const missing = inputs.filter((m) => m.value === null).map((m) => m.code);
      const unevidenced = inputs.filter((m) => m.coverage && m.coverage.approved > m.coverage.evidenced).map((m) => m.code);
      return { attribute: Number(n), name, metrics: ms, readyForAssurance: ms.length > 0 && !missing.length && !unevidenced.length, missing, withoutEvidence: unevidenced };
    });
    return { period: s.period, priorPeriod: s.priorPeriod, attributes, note: 'Attribute numbers and references follow SEBI\'s BRSR Core format of 12 July 2023; check them against the circular in force before filing.' };
  }

  async summaryCsv(q: Tx, user: string, periodId: string, orgUnitId?: string) {
    const s = await this.summary(q, user, periodId, orgUnitId);
    const esc = (v: unknown) => (v === null || v === undefined ? '' : /[",\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : String(v));
    const head = ['code', 'name', 'pillar', 'topic', 'unit', 'value', 'previous', 'change_pct', 'target', 'on_track', 'brsr_attribute', 'brsr_ref', 'approved', 'requested'];
    const lines = s.metrics.map((m) => [m.code, m.name, m.pillar, m.topic, m.unit, m.value, m.previous, m.changePct, m.target, m.onTrack, m.brsrAttribute, m.brsrRef, m.coverage?.approved, m.coverage?.requested].map(esc).join(','));
    return { filename: `esg-${s.period.code}.csv`, body: `\ufeff${[head.join(','), ...lines].join('\r\n')}\r\n` };
  }

  // ---------- climate risk ----------

  async setClimate(q: Tx, user: string, riskId: string, input: z.infer<typeof climateInput>) {
    const r = await q.one<{ orgUnitId: string; status: string }>('SELECT org_unit_id, status FROM risk WHERE id = $1', [riskId]);
    if (!r) throw notFound('Risk');
    await this.authz.assert(q, user, 'RISK', 'CHANGE', { orgUnitId: r.orgUnitId });
    await q.query(
      `INSERT INTO risk_climate (tenant_id, risk_id, climate_type, time_horizon, scenario, financial_impact, currency, updated_by) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       ON CONFLICT (tenant_id, risk_id) DO UPDATE SET climate_type = EXCLUDED.climate_type, time_horizon = EXCLUDED.time_horizon, scenario = EXCLUDED.scenario,
         financial_impact = EXCLUDED.financial_impact, currency = EXCLUDED.currency, updated_by = EXCLUDED.updated_by, updated_at = now()`,
      [q.tenantId, riskId, input.climateType, input.timeHorizon, input.scenario ?? null, input.financialImpact ?? null, input.currency, user],
    );
    await this.audit.record(q, { objectType: 'RISK', objectId: riskId, action: 'update', before: null, after: { climate: input } });
    return q.one('SELECT risk_id, climate_type, time_horizon, scenario, financial_impact::float8 AS financial_impact, currency, updated_at FROM risk_climate WHERE risk_id = $1', [riskId]);
  }

  /** Climate-tagged register risks by type and time horizon, with residual scores and estimated impact. */
  async climateReport(q: Tx, user: string) {
    const rows = await q.query<{ climateType: string; timeHorizon: string; risks: number; maxResidual: string | null; impact: number | null }>(
      `SELECT c.climate_type, c.time_horizon, count(*)::int AS risks, max(s.score)::text AS max_residual, sum(c.financial_impact)::float8 AS impact
         FROM risk_climate c JOIN risk r ON r.tenant_id = c.tenant_id AND r.id = c.risk_id
         LEFT JOIN risk_score_current s ON s.tenant_id = r.tenant_id AND s.risk_id = r.id AND s.score_type = 'residual'
        WHERE r.status <> 'retired' AND ${coversOrg('RISK', 'DISPLAY', 'r.org_unit_id', '$1')} GROUP BY 1, 2 ORDER BY 1, 2`,
      [user],
    );
    const risks = await q.query(
      `SELECT r.id, r.risk_no, r.title, c.climate_type, c.time_horizon, c.scenario, c.financial_impact::float8 AS financial_impact, c.currency, s.score AS residual_score
         FROM risk_climate c JOIN risk r ON r.tenant_id = c.tenant_id AND r.id = c.risk_id
         LEFT JOIN risk_score_current s ON s.tenant_id = r.tenant_id AND s.risk_id = r.id AND s.score_type = 'residual'
        WHERE r.status <> 'retired' AND ${coversOrg('RISK', 'DISPLAY', 'r.org_unit_id', '$1')} ORDER BY s.score DESC NULLS LAST LIMIT 500`,
      [user],
    );
    return { matrix: rows.map((r) => ({ ...r, maxResidual: r.maxResidual === null ? null : Number(r.maxResidual) })), risks };
  }
}
