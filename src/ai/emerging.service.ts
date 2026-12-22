import { Injectable, Logger } from '@nestjs/common';
import { z } from 'zod';
import { AuditService } from '../audit/audit.service.js';
import { ApiError, badRequest, conflict, notFound, preconditionFailed } from '../common/errors.js';
import { newId } from '../common/ids.js';
import { NumberRangeService } from '../customizing/customizing.js';
import { Tx } from '../database/db.service.js';
import { AuthzService } from '../iam/authz.service.js';
import { NotificationService } from '../notifications/notifications.js';
import { RiskService } from '../risk/risks.service.js';
import { AiGateway } from './gateway.js';
import { SuggestionService } from './suggestions.service.js';

const horizon = z.enum(['0-1y', '1-3y', '3-5y', '5y+']);
export const emergingCreate = z.object({
  title: z.string().trim().min(3).max(300),
  description: z.string().trim().min(10).max(8000),
  categoryId: z.string().uuid().optional(),
  horizon,
  velocity: z.enum(['slow', 'medium', 'fast']).default('medium'),
  potentialImpact: z.number().int().min(1).max(5),
  ownerId: z.string().uuid(),
  reviewOn: z.iso.date(),
});
export const emergingUpdate = emergingCreate.partial().extend({ status: z.enum(['watch', 'assess']).optional() });
export const promoteInput = z.object({ orgUnitId: z.string().uuid(), categoryId: z.string().uuid().optional(), ownerId: z.string().uuid().optional() });
export const dismissInput = z.object({ reason: z.string().trim().min(10).max(2000) });
export const signalIngest = z.object({
  source: z.string().regex(/^[a-z][a-z0-9_]{1,30}$/),
  autoTag: z.boolean().default(true),
  signals: z.array(z.object({
    externalId: z.string().min(1).max(500),
    title: z.string().trim().min(5).max(500),
    url: z.string().url().max(1000).optional(),
    publishedAt: z.iso.datetime({ offset: true }),
    body: z.string().max(20_000).optional(),
  })).min(1).max(500),
});
export const tagInput = z.object({
  categoryId: z.string().uuid().nullable().optional(),
  emergingRiskId: z.string().uuid().nullable().optional(),
  trend: z.enum(['rising', 'stable', 'falling']).nullable().optional(),
});

const ER = `e.id, e.er_no, e.title, e.description, e.category_id, e.horizon, e.velocity, e.potential_impact, e.status, e.owner_id, e.review_on::text,
  e.promoted_risk_id, e.dismissed_reason, e.created_by, e.version, e.created_at, e.updated_at`;
interface Emerging { id: string; erNo: string; title: string; description: string; categoryId: string | null; status: string; ownerId: string; version: number }

/**
 * Horizon scanning (EMR-01, EMR-02): emerging risks are watched outside the register until they
 * are promoted into it or dismissed; external signals are ingested, tagged to the taxonomy and to
 * the emerging risks they bear on (by a person, or by AI as a suggestion), and counted per month
 * to show whether attention to each risk is rising.
 */
@Injectable()
export class EmergingRiskService {
  private readonly log = new Logger(EmergingRiskService.name);
  constructor(
    private readonly audit: AuditService,
    private readonly authz: AuthzService,
    private readonly ranges: NumberRangeService,
    private readonly notifications: NotificationService,
    private readonly risks: RiskService,
    private readonly gateway: AiGateway,
    private readonly suggestions: SuggestionService,
  ) {}

  async get(q: Tx, user: string, id: string) {
    await this.authz.assert(q, user, 'EMERGING_RISK', 'DISPLAY');
    const e = await q.one<Emerging>(`SELECT ${ER} FROM emerging_risk e WHERE e.id = $1`, [id]);
    if (!e) throw notFound('Emerging risk');
    const signals = await q.query('SELECT id, source, title, url, published_at, trend, tagged_by FROM ext_signal WHERE emerging_risk_id = $1 ORDER BY published_at DESC LIMIT 50', [id]);
    return { ...e, trend: await this.trend(q, id), signals };
  }

  async list(q: Tx, user: string, status?: string) {
    await this.authz.assert(q, user, 'EMERGING_RISK', 'DISPLAY');
    const rows = await q.query<{ id: string }>(`SELECT ${ER}, (SELECT count(*)::int FROM ext_signal s WHERE s.emerging_risk_id = e.id) AS signals FROM emerging_risk e WHERE ($1::text IS NULL OR e.status = $1) ORDER BY e.potential_impact DESC, e.er_no`, [status ?? null]);
    return Promise.all(rows.map(async (r) => ({ ...r, trend: (await this.trend(q, r.id)).direction })));
  }

  /**
   * Signals per month over the last six months. Rising: the last three months hold at least half
   * as many again as the three before (and at least three signals); falling: half or fewer.
   */
  async trend(q: Tx, id: string) {
    const months = await q.query<{ month: string; n: number; rising: number; falling: number }>(
      `SELECT to_char(m, 'YYYY-MM') AS month, count(s.id)::int AS n, count(s.id) FILTER (WHERE s.trend = 'rising')::int AS rising, count(s.id) FILTER (WHERE s.trend = 'falling')::int AS falling
         FROM generate_series(date_trunc('month', now()) - interval '5 months', date_trunc('month', now()), interval '1 month') m
         LEFT JOIN ext_signal s ON s.emerging_risk_id = $1 AND date_trunc('month', s.published_at) = m
        GROUP BY m ORDER BY m`,
      [id],
    );
    const prev = months.slice(0, 3).reduce((a, m) => a + m.n, 0);
    const last = months.slice(3).reduce((a, m) => a + m.n, 0);
    const direction = last >= 3 && last >= prev * 1.5 ? 'rising' : prev >= 3 && last <= prev * 0.5 ? 'falling' : 'stable';
    return { direction, lastThreeMonths: last, previousThreeMonths: prev, months };
  }

  async create(q: Tx, actor: string, input: z.infer<typeof emergingCreate>) {
    await this.authz.assert(q, actor, 'EMERGING_RISK', 'CHANGE');
    const id = newId();
    const no = await this.ranges.next(q, 'EMERGING_RISK');
    await q.query(
      `INSERT INTO emerging_risk (tenant_id, id, er_no, title, description, category_id, horizon, velocity, potential_impact, owner_id, review_on, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
      [q.tenantId, id, no, input.title, input.description, input.categoryId ?? null, input.horizon, input.velocity, input.potentialImpact, input.ownerId, input.reviewOn, actor],
    );
    await this.audit.record(q, { objectType: 'EMERGING_RISK', objectId: id, action: 'create', after: { erNo: no, ...input } });
    return this.get(q, actor, id);
  }

  async update(q: Tx, actor: string, id: string, version: number, input: z.infer<typeof emergingUpdate>) {
    await this.authz.assert(q, actor, 'EMERGING_RISK', 'CHANGE');
    const e = await this.get(q, actor, id);
    if (['promoted', 'dismissed'].includes(e.status)) throw conflict('invalid_status', `The emerging risk is ${e.status}`);
    const cols: [string, unknown][] = [['title', input.title], ['description', input.description], ['category_id', input.categoryId], ['horizon', input.horizon], ['velocity', input.velocity],
      ['potential_impact', input.potentialImpact], ['owner_id', input.ownerId], ['review_on', input.reviewOn], ['status', input.status]];
    const set = cols.filter(([, v]) => v !== undefined);
    const r = await q.one(`UPDATE emerging_risk SET ${[...set.map(([c], i) => `${c} = $${i + 3}`), 'version = version + 1', 'updated_at = now()'].join(', ')} WHERE id = $1 AND version = $2 RETURNING id`, [id, version, ...set.map(([, v]) => v)]);
    if (!r) throw preconditionFailed();
    await this.audit.record(q, { objectType: 'EMERGING_RISK', objectId: id, action: 'update', before: { status: e.status }, after: { ...input } });
    return this.get(q, actor, id);
  }

  /** Promotion creates a draft risk through the normal register rules (numbering, rights, duplicate check). */
  async promote(q: Tx, actor: string, id: string, input: z.infer<typeof promoteInput>) {
    const e = await this.get(q, actor, id);
    await this.authz.assert(q, actor, 'EMERGING_RISK', 'CHANGE');
    if (['promoted', 'dismissed'].includes(e.status)) throw conflict('invalid_status', `The emerging risk is already ${e.status}`);
    const categoryId = input.categoryId ?? e.categoryId;
    if (!categoryId) throw badRequest('category_required', 'Give the risk category for the register');
    const risk = (await this.risks.create(q, actor, { title: e.title, description: `${e.description}\n\nPromoted from emerging risk ${e.erNo}.`, orgUnitId: input.orgUnitId, categoryId, ownerId: input.ownerId ?? e.ownerId, drivers: [], impacts: [], objectiveIds: [], ext: {} })) as { id: string; riskNo: string };
    await q.query("UPDATE emerging_risk SET status = 'promoted', promoted_risk_id = $2, version = version + 1, updated_at = now() WHERE id = $1", [id, risk.id]);
    await this.audit.record(q, { objectType: 'EMERGING_RISK', objectId: id, action: 'update', before: { status: e.status }, after: { status: 'promoted', riskId: risk.id } });
    return { ...(await this.get(q, actor, id)), risk: { id: risk.id, riskNo: risk.riskNo } };
  }

  async dismiss(q: Tx, actor: string, id: string, reason: string) {
    const e = await this.get(q, actor, id);
    await this.authz.assert(q, actor, 'EMERGING_RISK', 'CHANGE');
    if (['promoted', 'dismissed'].includes(e.status)) throw conflict('invalid_status', `The emerging risk is already ${e.status}`);
    await q.query("UPDATE emerging_risk SET status = 'dismissed', dismissed_reason = $2, version = version + 1, updated_at = now() WHERE id = $1", [id, reason]);
    await this.audit.record(q, { objectType: 'EMERGING_RISK', objectId: id, action: 'update', before: { status: e.status }, after: { status: 'dismissed', reason } });
    return this.get(q, actor, id);
  }

  /** Daily: owners of emerging risks past their review date are reminded once a fortnight. */
  async remind(q: Tx) {
    const due = await q.query<{ id: string; erNo: string; title: string; ownerId: string; reviewOn: string }>(
      `SELECT e.id, e.er_no, e.title, e.owner_id, e.review_on::text FROM emerging_risk e WHERE e.status IN ('watch', 'assess') AND e.review_on <= current_date
          AND NOT EXISTS (SELECT 1 FROM notification n WHERE n.template_code = 'emerging.review_due' AND n.payload->>'id' = e.id::text AND n.created_at > now() - interval '14 days')`,
    );
    for (const d of due) await this.notifications.notify(q, [d.ownerId], 'emerging.review_due', { id: d.id, erNo: d.erNo, title: d.title, dueOn: d.reviewOn });
    return due.length;
  }

  // ---------- signals ----------

  async ingest(q: Tx, actor: string, input: z.infer<typeof signalIngest>) {
    await this.authz.assert(q, actor, 'EMERGING_RISK', 'CHANGE');
    const added: string[] = [];
    let duplicates = 0;
    for (const s of input.signals) {
      const id = newId();
      const r = await q.one(
        'INSERT INTO ext_signal (tenant_id, id, source, external_id, title, url, published_at, body) VALUES ($1, $2, $3, $4, $5, $6, $7, $8) ON CONFLICT (tenant_id, source, external_id) DO NOTHING RETURNING id',
        [q.tenantId, id, input.source, s.externalId, s.title, s.url ?? null, s.publishedAt, s.body ?? null],
      );
      if (r) added.push(id);
      else duplicates++;
    }
    let suggested = 0;
    let aiSkipped: string | null = null;
    if (input.autoTag && added.length) {
      for (const id of added.slice(0, 50)) {
        try {
          await this.suggestTags(q, actor, id);
          suggested++;
        } catch (e) {
          // AI being off or failing never blocks intake.
          aiSkipped = e instanceof ApiError ? e.code : 'ai_failed';
          if (['ai_unavailable', 'ai_disabled', 'ai_task_disabled', 'ai_budget_exhausted'].includes(aiSkipped)) break;
        }
      }
    }
    await this.audit.record(q, { objectType: 'EXT_SIGNAL_BATCH', objectId: newId(), action: 'create', after: { source: input.source, added: added.length, duplicates, suggested } });
    return { added: added.length, duplicates, tagSuggestions: suggested, aiSkipped };
  }

  async suggestTags(q: Tx, user: string, signalId: string) {
    await this.authz.assert(q, user, 'EMERGING_RISK', 'DISPLAY');
    const s = await q.one<{ title: string; body: string | null }>('SELECT title, body FROM ext_signal WHERE id = $1', [signalId]);
    if (!s) throw notFound('Signal');
    const categories = await q.query<{ id: string; name: string }>('SELECT id, name FROM risk_category WHERE active ORDER BY code');
    const emergingRisks = await q.query<{ id: string; title: string; description: string }>("SELECT id, title, description FROM emerging_risk WHERE status IN ('watch', 'assess')");
    const r = await this.gateway.run(q, user, 'signal_tags', { signal: s, categories, emergingRisks }, { type: 'SIGNAL', id: signalId });
    return this.suggestions.store(q, user, { kind: 'signal_tags', targetType: 'SIGNAL', targetId: signalId, callId: r.callId, payload: r.output, rationale: r.output.rationale });
  }

  async tag(q: Tx, actor: string, signalId: string, input: z.infer<typeof tagInput>, by: 'ai' | 'person' = 'person') {
    await this.authz.assert(q, actor, 'EMERGING_RISK', 'CHANGE');
    if (input.emergingRiskId && !(await q.one('SELECT 1 FROM emerging_risk WHERE id = $1', [input.emergingRiskId]))) throw badRequest('invalid_emerging_risk', 'No such emerging risk');
    if (input.categoryId && !(await q.one('SELECT 1 FROM risk_category WHERE id = $1', [input.categoryId]))) throw badRequest('invalid_category', 'No such category');
    const r = await q.one(
      `UPDATE ext_signal SET category_id = CASE WHEN $2::boolean THEN $3::uuid ELSE category_id END, emerging_risk_id = CASE WHEN $4::boolean THEN $5::uuid ELSE emerging_risk_id END,
              trend = CASE WHEN $6::boolean THEN $7 ELSE trend END, tagged_by = $8 WHERE id = $1 RETURNING id`,
      [signalId, input.categoryId !== undefined, input.categoryId ?? null, input.emergingRiskId !== undefined, input.emergingRiskId ?? null, input.trend !== undefined, input.trend ?? null, by],
    );
    if (!r) throw notFound('Signal');
    await this.audit.record(q, { objectType: 'EXT_SIGNAL', objectId: signalId, action: 'update', before: null, after: { ...input, by } });
    return q.one('SELECT id, source, title, url, published_at, category_id, emerging_risk_id, trend, tagged_by FROM ext_signal WHERE id = $1', [signalId]);
  }

  signals(q: Tx, f: { untagged?: boolean; emergingRiskId?: string }) {
    return q.query(
      `SELECT id, source, title, url, published_at, category_id, emerging_risk_id, trend, tagged_by FROM ext_signal
        WHERE (NOT $1::boolean OR tagged_by IS NULL) AND ($2::uuid IS NULL OR emerging_risk_id = $2) ORDER BY published_at DESC LIMIT 500`,
      [f.untagged ?? false, f.emergingRiskId ?? null],
    );
  }

  appliers(q: Tx, user: string) {
    return {
      signal_tags: async (s: { targetId: string; payload: Record<string, unknown> }) => {
        const p = s.payload as { categoryId: string | null; emergingRiskId: string | null; trend: 'rising' | 'stable' | 'falling' };
        await this.tag(q, user, s.targetId, { categoryId: p.categoryId, emergingRiskId: p.emergingRiskId, trend: p.trend }, 'ai');
        return p;
      },
    };
  }
}
