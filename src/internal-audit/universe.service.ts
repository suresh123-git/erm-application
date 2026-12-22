import { Injectable } from '@nestjs/common';
import { z } from 'zod';
import { AuditService } from '../audit/audit.service.js';
import { badRequest, conflict, notFound, preconditionFailed } from '../common/errors.js';
import { newId } from '../common/ids.js';
import { NumberRangeService } from '../customizing/customizing.js';
import { Tx } from '../database/db.service.js';
import { assertDifferentActors, AuthzService, coversOrg } from '../iam/authz.service.js';
import { NotificationService } from '../notifications/notifications.js';
import { priority, proposePlan } from './rules.js';

const rating = z.number().int().min(1).max(5);
export const entityCreate = z.object({
  name: z.string().trim().min(3).max(200),
  kind: z.enum(['process', 'business_unit', 'application', 'vendor', 'regulation', 'project', 'other']),
  description: z.string().max(4000).optional(),
  orgUnitId: z.string().uuid(),
  auditeeId: z.string().uuid(),
  inherentRisk: rating,
  controlEnvironment: rating.default(3),
  regulatory: z.boolean().default(false),
  frequencyMonths: z.number().int().min(6).max(120).default(36),
  lastAuditedOn: z.iso.date().nullable().optional(),
  lastOpinion: z.enum(['satisfactory', 'needs_improvement', 'unsatisfactory']).nullable().optional(),
});
export const entityUpdate = entityCreate.partial().extend({ status: z.enum(['active', 'retired']).optional() });
export const entityLink = z.object({ objectType: z.enum(['RISK', 'CONTROL', 'PROCESS', 'VENDOR', 'ASSET']), objectId: z.string().uuid(), linked: z.boolean().default(true) });
const LINK_TABLE = { RISK: 'risk', CONTROL: 'control', PROCESS: 'business_process', VENDOR: 'vendor', ASSET: 'asset' } as const;

export const planCreate = z
  .object({ periodLabel: z.string().trim().min(2).max(40), periodStart: z.iso.date(), periodEnd: z.iso.date(), capacityDays: z.number().positive().max(100_000), notes: z.string().max(4000).optional() })
  .refine((p) => p.periodEnd > p.periodStart, { message: 'periodEnd must be after periodStart' });
export const planItems = z.object({
  items: z.array(z.object({ entityId: z.string().uuid(), quarter: z.number().int().min(1).max(4), plannedDays: z.number().positive().max(1000), rationale: z.string().trim().min(5).max(2000) })).max(500),
});
export const decisionInput = z.object({ decision: z.enum(['approve', 'reject']), comment: z.string().trim().max(2000).optional() });

export const grantInput = z.object({
  userId: z.string().uuid(),
  roleCode: z.enum(['AUDITOR', 'INTERNAL_AUDITOR']).default('AUDITOR'),
  orgUnitId: z.string().uuid(),
  includeChildren: z.boolean().default(true),
  validFrom: z.iso.date().optional(),
  validTo: z.iso.date(),
  reason: z.string().trim().min(10).max(2000),
  engagementId: z.string().uuid().optional(),
});

const ECOLS = `e.id, e.entity_no, e.name, e.kind, e.description, e.org_unit_id, e.auditee_id, e.inherent_risk, e.control_environment, e.regulatory,
  e.frequency_months, e.last_audited_on::text, e.last_opinion, e.status, e.version, e.created_at, e.updated_at`;

interface EntityRow { id: string; entityNo: string; name: string; orgUnitId: string; auditeeId: string; inherentRisk: number; controlEnvironment: number; regulatory: boolean; frequencyMonths: number; lastAuditedOn: string | null; lastOpinion: 'satisfactory' | 'needs_improvement' | 'unsatisfactory' | null; status: string; version: number }

@Injectable()
export class AuditUniverseService {
  constructor(
    private readonly audit: AuditService,
    private readonly authz: AuthzService,
    private readonly ranges: NumberRangeService,
    private readonly notifications: NotificationService,
  ) {}

  // ---------- universe ----------

  async entity(q: Tx, user: string, id: string) {
    const e = await q.one<EntityRow>(`SELECT ${ECOLS} FROM audit_entity e WHERE e.id = $1`, [id]);
    if (!e || !(await this.authz.has(q, user, 'AUDIT', 'DISPLAY', { orgUnitId: e.orgUnitId }))) throw notFound('Auditable entity');
    return e;
  }

  /** Facts that feed the ranking, for a set of entities, in one round trip. */
  private async facts(q: Tx, ids: string[]) {
    const rows = await q.query<{ entityId: string; openHighIssues: number; maxRiskRank: number | null }>(
      `WITH ranked AS (
         SELECT risk_id, percent_rank() OVER (ORDER BY score) AS pr FROM risk_score_current WHERE score_type = 'residual'
       )
       SELECT e.id AS entity_id,
              (SELECT count(*) FROM issue i JOIN audit_entity_link l ON l.tenant_id = i.tenant_id AND l.entity_id = e.id
                 AND (i.source_id = l.object_id
                      OR (l.object_type = 'CONTROL' AND i.source_type = 'control_test' AND EXISTS (SELECT 1 FROM control_test ct WHERE ct.id = i.source_id AND ct.control_id = l.object_id)))
                WHERE i.status <> 'closed' AND i.severity IN ('high', 'critical'))::int AS open_high_issues,
              (SELECT max(r.pr) FROM ranked r JOIN audit_entity_link l ON l.object_type = 'RISK' AND l.object_id = r.risk_id WHERE l.entity_id = e.id)::float8 AS max_risk_rank
         FROM audit_entity e WHERE e.id = ANY($1)`,
      [ids],
    );
    return new Map(rows.map((r) => [r.entityId, r]));
  }

  private scored(e: EntityRow, f: { openHighIssues: number; maxRiskRank: number | null } | undefined) {
    return { ...e, priority: priority({ ...e, openHighIssues: f?.openHighIssues ?? 0, maxLinkedRiskScore: f?.maxRiskRank ?? null }) };
  }

  async entityDetail(q: Tx, user: string, id: string) {
    const e = await this.entity(q, user, id);
    const links = await q.query(
      `SELECT l.object_type, l.object_id, coalesce(r.risk_no, c.control_no, p.process_no, v.vendor_no, a.asset_no) AS ref, coalesce(r.title, c.title, p.name, v.name, a.name) AS title
         FROM audit_entity_link l
         LEFT JOIN risk r ON l.object_type = 'RISK' AND r.tenant_id = l.tenant_id AND r.id = l.object_id
         LEFT JOIN control c ON l.object_type = 'CONTROL' AND c.tenant_id = l.tenant_id AND c.id = l.object_id
         LEFT JOIN business_process p ON l.object_type = 'PROCESS' AND p.tenant_id = l.tenant_id AND p.id = l.object_id
         LEFT JOIN vendor v ON l.object_type = 'VENDOR' AND v.tenant_id = l.tenant_id AND v.id = l.object_id
         LEFT JOIN asset a ON l.object_type = 'ASSET' AND a.tenant_id = l.tenant_id AND a.id = l.object_id
        WHERE l.entity_id = $1 ORDER BY l.object_type, ref`,
      [id],
    );
    const engagements = await q.query('SELECT id, engagement_no, title, status, opinion, issued_at FROM audit_engagement WHERE entity_id = $1 ORDER BY planned_start DESC', [id]);
    return { ...this.scored(e, (await this.facts(q, [id])).get(id)), links, engagements };
  }

  /** The universe ranked by priority, highest first. */
  async ranked(q: Tx, user: string) {
    const rows = await q.query<EntityRow>(`SELECT ${ECOLS} FROM audit_entity e WHERE e.status = 'active' AND ${coversOrg('AUDIT', 'DISPLAY', 'e.org_unit_id', '$1')}`, [user]);
    const facts = await this.facts(q, rows.map((r) => r.id));
    return rows.map((r) => this.scored(r, facts.get(r.id))).sort((a, b) => b.priority.score - a.priority.score);
  }

  async createEntity(q: Tx, actor: string, input: z.infer<typeof entityCreate>) {
    await this.authz.assert(q, actor, 'AUDIT', 'PLAN', { orgUnitId: input.orgUnitId });
    const id = newId();
    const no = await this.ranges.next(q, 'AUDIT_ENTITY');
    await q.query(
      `INSERT INTO audit_entity (tenant_id, id, entity_no, name, kind, description, org_unit_id, auditee_id, inherent_risk, control_environment, regulatory, frequency_months, last_audited_on, last_opinion)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)`,
      [q.tenantId, id, no, input.name, input.kind, input.description ?? null, input.orgUnitId, input.auditeeId, input.inherentRisk, input.controlEnvironment, input.regulatory, input.frequencyMonths, input.lastAuditedOn ?? null, input.lastOpinion ?? null],
    );
    await this.audit.record(q, { objectType: 'AUDIT_ENTITY', objectId: id, action: 'create', after: { entityNo: no, ...input } });
    return this.entityDetail(q, actor, id);
  }

  async updateEntity(q: Tx, actor: string, id: string, version: number, input: z.infer<typeof entityUpdate>) {
    const before = await this.entity(q, actor, id);
    await this.authz.assert(q, actor, 'AUDIT', 'PLAN', { orgUnitId: before.orgUnitId });
    if (input.orgUnitId) await this.authz.assert(q, actor, 'AUDIT', 'PLAN', { orgUnitId: input.orgUnitId });
    const cols: [string, unknown][] = [
      ['name', input.name], ['kind', input.kind], ['description', input.description], ['org_unit_id', input.orgUnitId], ['auditee_id', input.auditeeId],
      ['inherent_risk', input.inherentRisk], ['control_environment', input.controlEnvironment], ['regulatory', input.regulatory],
      ['frequency_months', input.frequencyMonths], ['last_audited_on', input.lastAuditedOn], ['last_opinion', input.lastOpinion], ['status', input.status],
    ];
    const set = cols.filter(([, v]) => v !== undefined);
    const r = await q.one(
      `UPDATE audit_entity SET ${[...set.map(([c], i) => `${c} = $${i + 3}`), 'version = version + 1', 'updated_at = now()'].join(', ')} WHERE id = $1 AND version = $2 RETURNING id`,
      [id, version, ...set.map(([, v]) => v)],
    );
    if (!r) throw preconditionFailed();
    const after = await this.entity(q, actor, id);
    await this.audit.record(q, { objectType: 'AUDIT_ENTITY', objectId: id, action: 'update', before: { ...before }, after: { ...after } });
    return this.entityDetail(q, actor, id);
  }

  async link(q: Tx, actor: string, id: string, input: z.infer<typeof entityLink>) {
    const e = await this.entity(q, actor, id);
    await this.authz.assert(q, actor, 'AUDIT', 'PLAN', { orgUnitId: e.orgUnitId });
    if (!(await q.one(`SELECT 1 FROM ${LINK_TABLE[input.objectType]} WHERE id = $1`, [input.objectId]))) throw badRequest('invalid_object', `No such ${input.objectType.toLowerCase()}`);
    if (input.linked) await q.query('INSERT INTO audit_entity_link (tenant_id, entity_id, object_type, object_id) VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING', [q.tenantId, id, input.objectType, input.objectId]);
    else await q.query('DELETE FROM audit_entity_link WHERE entity_id = $1 AND object_type = $2 AND object_id = $3', [id, input.objectType, input.objectId]);
    await this.audit.record(q, { objectType: 'AUDIT_ENTITY', objectId: id, action: 'update', before: null, after: { [input.linked ? 'linked' : 'unlinked']: { type: input.objectType, id: input.objectId } } });
    return this.entityDetail(q, actor, id);
  }

  // ---------- annual plan ----------

  async plan(q: Tx, user: string, id: string) {
    await this.authz.assert(q, user, 'AUDIT', 'DISPLAY');
    const p = await q.one<{ id: string; periodLabel: string; status: string; createdBy: string; capacityDays: number; version: number }>(
      'SELECT id, period_label, period_start::text, period_end::text, version, status, capacity_days::float8, notes, created_by, approved_by, approved_at, created_at FROM audit_plan WHERE id = $1',
      [id],
    );
    if (!p) throw notFound('Audit plan');
    const items = await q.query<{ plannedDays: number }>(
      `SELECT i.entity_id, e.entity_no, e.name, i.quarter, i.planned_days::float8, i.priority_score::float8, i.rationale,
              (SELECT ae.id FROM audit_engagement ae WHERE ae.plan_id = i.plan_id AND ae.entity_id = i.entity_id AND ae.status <> 'cancelled' LIMIT 1) AS engagement_id
         FROM audit_plan_item i JOIN audit_entity e ON e.tenant_id = i.tenant_id AND e.id = i.entity_id WHERE i.plan_id = $1 ORDER BY i.quarter, i.priority_score DESC`,
      [id],
    );
    const used = items.reduce((a, i) => a + i.plannedDays, 0);
    return { ...p, items, plannedDays: used, overCapacity: used > p.capacityDays };
  }

  listPlans(q: Tx) {
    return q.query('SELECT id, period_label, version, status, capacity_days::float8, approved_at FROM audit_plan ORDER BY period_start DESC, version DESC');
  }

  /** A new plan version for a period, proposed from the ranked universe; people then adjust it. */
  async createPlan(q: Tx, actor: string, input: z.infer<typeof planCreate>) {
    await this.authz.assert(q, actor, 'AUDIT', 'PLAN', { scope: 'tenant' });
    if (await q.one("SELECT 1 FROM audit_plan WHERE period_label = $1 AND status IN ('draft', 'in_review')", [input.periodLabel])) throw conflict('plan_open', 'A plan for this period is already being prepared');
    const version = (await q.one<{ v: number }>('SELECT coalesce(max(version), 0) + 1 AS v FROM audit_plan WHERE period_label = $1', [input.periodLabel]))!.v;
    const id = newId();
    await q.query('INSERT INTO audit_plan (tenant_id, id, period_label, period_start, period_end, version, capacity_days, notes, created_by) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)', [
      q.tenantId, id, input.periodLabel, input.periodStart, input.periodEnd, version, input.capacityDays, input.notes ?? null, actor,
    ]);
    const ranked = (await this.ranked(q, actor)).map((e) => ({ id: e.id, inherentRisk: e.inherentRisk, score: e.priority.score, due: e.priority.due, basis: e.priority.basis }));
    const proposal = proposePlan(ranked, input.capacityDays);
    for (const it of proposal.items) {
      const top = [...it.entity.basis].sort((a, b) => b.points - a.points).slice(0, 2).map((b) => b.factor).join('; ');
      await q.query('INSERT INTO audit_plan_item (tenant_id, plan_id, entity_id, quarter, planned_days, priority_score, rationale) VALUES ($1, $2, $3, $4, $5, $6, $7)', [
        q.tenantId, id, it.entity.id, it.quarter, it.days, it.entity.score, `${it.entity.due ? 'Due for audit. ' : ''}${top}`,
      ]);
    }
    await this.audit.record(q, { objectType: 'AUDIT_PLAN', objectId: id, action: 'create', after: { ...input, version, proposed: proposal.items.length, notPlanned: proposal.notPlanned.length } });
    return { ...(await this.plan(q, actor, id)), notPlanned: proposal.notPlanned.map((e) => ({ entityId: e.id, score: e.score, due: e.due })) };
  }

  async setItems(q: Tx, actor: string, id: string, input: z.infer<typeof planItems>) {
    const p = await this.plan(q, actor, id);
    await this.authz.assert(q, actor, 'AUDIT', 'PLAN', { scope: 'tenant' });
    if (p.status !== 'draft') throw conflict('invalid_status', 'Only a draft plan can be changed');
    const ids = input.items.map((i) => i.entityId);
    if (new Set(ids).size !== ids.length) throw badRequest('duplicate_entity', 'Each entity may appear once in a plan');
    const known = (await q.one<{ n: number }>("SELECT count(*)::int AS n FROM audit_entity WHERE id = ANY($1) AND status = 'active'", [ids]))!.n;
    if (known !== ids.length) throw badRequest('invalid_entity', 'Some entities do not exist or are retired');
    const scores = new Map((await this.ranked(q, actor)).map((e) => [e.id, e.priority.score]));
    await q.query('DELETE FROM audit_plan_item WHERE plan_id = $1', [id]);
    for (const i of input.items) {
      await q.query('INSERT INTO audit_plan_item (tenant_id, plan_id, entity_id, quarter, planned_days, priority_score, rationale) VALUES ($1, $2, $3, $4, $5, $6, $7)', [
        q.tenantId, id, i.entityId, i.quarter, i.plannedDays, scores.get(i.entityId) ?? 0, i.rationale,
      ]);
    }
    await this.audit.record(q, { objectType: 'AUDIT_PLAN', objectId: id, action: 'update', before: { items: p.items.length }, after: { items: input.items } });
    return this.plan(q, actor, id);
  }

  async submitPlan(q: Tx, actor: string, id: string) {
    const p = await this.plan(q, actor, id);
    await this.authz.assert(q, actor, 'AUDIT', 'PLAN', { scope: 'tenant' });
    if (p.status !== 'draft') throw conflict('invalid_status', `Only a draft plan can be submitted (this one is ${p.status})`);
    if (!p.items.length) throw conflict('empty_plan', 'The plan has no audits');
    await q.query("UPDATE audit_plan SET status = 'in_review' WHERE id = $1", [id]);
    await this.audit.record(q, { objectType: 'AUDIT_PLAN', objectId: id, action: 'update', before: { status: 'draft' }, after: { status: 'in_review' } });
    const root = (await q.one<{ id: string }>('SELECT id FROM org_unit WHERE parent_id IS NULL ORDER BY created_at LIMIT 1'))!.id;
    const approvers = (await this.authz.holders(q, 'AUDIT', 'APPROVE', root)).filter((u) => u !== p.createdBy);
    await this.notifications.notify(q, approvers, 'approval.requested', { objectType: 'AUDIT_PLAN', objectId: id, title: `Audit plan ${p.periodLabel} v${p.version}` });
    return this.plan(q, actor, id);
  }

  /** Approval stands for the audit committee's; the person who prepared the plan cannot record it. */
  async decidePlan(q: Tx, actor: string, id: string, input: z.infer<typeof decisionInput>) {
    const p = await this.plan(q, actor, id);
    await this.authz.assert(q, actor, 'AUDIT', 'APPROVE', { scope: 'tenant' });
    if (p.status !== 'in_review') throw conflict('invalid_status', `Only a plan in review can be decided (this one is ${p.status})`);
    assertDifferentActors(actor, p.createdBy, 'the person who prepared the audit plan cannot approve it');
    if (input.decision === 'approve') {
      await q.query("UPDATE audit_plan SET status = 'superseded' WHERE period_label = $1 AND status = 'approved'", [p.periodLabel]);
      await q.query("UPDATE audit_plan SET status = 'approved', approved_by = $2, approved_at = now() WHERE id = $1", [id, actor]);
    } else {
      await q.query("UPDATE audit_plan SET status = 'rejected' WHERE id = $1", [id]);
    }
    await this.audit.record(q, { objectType: 'AUDIT_PLAN', objectId: id, action: 'update', before: { status: 'in_review' }, after: { status: input.decision === 'approve' ? 'approved' : 'rejected', comment: input.comment } });
    return this.plan(q, actor, id);
  }

  // ---------- time-boxed auditor access (AUM-04) ----------

  /**
   * A grant is a role assignment with a mandatory end date of at most 180 days, scoped to an org
   * unit. While it is active, every request the grantee makes is logged (AuditorAccessLogger).
   */
  async grant(q: Tx, actor: string, input: z.infer<typeof grantInput>, assign: (input: { userId: string; roleId: string; scopeOrgId: string; includeChildren: boolean; validFrom?: string; validTo: string }) => Promise<{ id: string }>) {
    await this.authz.assert(q, actor, 'AUDIT', 'GRANT', { orgUnitId: input.orgUnitId });
    const from = input.validFrom ?? new Date().toISOString().slice(0, 10);
    const days = (Date.parse(input.validTo) - Date.parse(from)) / 864e5;
    if (days < 0 || days > 180) throw badRequest('invalid_period', 'Access must end within 180 days of its start');
    if (Date.parse(input.validTo) < Date.parse(new Date().toISOString().slice(0, 10))) throw badRequest('invalid_period', 'The end date has passed');
    const role = await q.one<{ id: string }>('SELECT id FROM role WHERE code = $1', [input.roleCode]);
    if (!role) throw badRequest('invalid_role', 'No such role');
    if (input.engagementId && !(await q.one("SELECT 1 FROM audit_engagement WHERE id = $1 AND status NOT IN ('closed', 'cancelled')", [input.engagementId]))) throw badRequest('invalid_engagement', 'No such open engagement');
    if (await q.one('SELECT 1 FROM user_role WHERE user_id = $1 AND role_id = $2 AND scope_org_id = $3', [input.userId, role.id, input.orgUnitId])) {
      throw conflict('already_assigned', 'This person already holds that role there; remove it or choose another scope');
    }
    const a = await assign({ userId: input.userId, roleId: role.id, scopeOrgId: input.orgUnitId, includeChildren: input.includeChildren, validFrom: from, validTo: input.validTo });
    const id = newId();
    await q.query(
      'INSERT INTO audit_access_grant (tenant_id, id, user_id, assignment_id, engagement_id, org_unit_id, reason, valid_from, valid_to, granted_by) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)',
      [q.tenantId, id, input.userId, a.id, input.engagementId ?? null, input.orgUnitId, input.reason, from, input.validTo, actor],
    );
    await this.audit.record(q, { objectType: 'AUDIT_ACCESS', objectId: id, action: 'create', after: { ...input, validFrom: from } });
    return this.grantRow(q, id);
  }

  private async grantRow(q: Tx, id: string) {
    const g = await q.one<{ id: string; userId: string; assignmentId: string; revokedAt: Date | null; orgUnitId: string }>(
      `SELECT g.id, g.user_id, u.name AS user_name, u.email, g.assignment_id, g.engagement_id, g.org_unit_id, g.reason, g.valid_from::text, g.valid_to::text, g.granted_by, g.granted_at, g.revoked_by, g.revoked_at,
              (g.revoked_at IS NULL AND current_date BETWEEN g.valid_from AND g.valid_to) AS active,
              (SELECT count(*)::int FROM audit_access_log l WHERE l.grant_id = g.id) AS requests
         FROM audit_access_grant g JOIN app_user u ON u.tenant_id = g.tenant_id AND u.id = g.user_id WHERE g.id = $1`,
      [id],
    );
    if (!g) throw notFound('Access grant');
    return g;
  }

  async listGrants(q: Tx, actor: string) {
    await this.authz.assert(q, actor, 'AUDIT', 'GRANT');
    const ids = await q.query<{ id: string }>('SELECT id FROM audit_access_grant ORDER BY granted_at DESC LIMIT 500');
    return Promise.all(ids.map((r) => this.grantRow(q, r.id)));
  }

  async revokeGrant(q: Tx, actor: string, id: string, revoke: (assignmentId: string) => Promise<void>) {
    const g = await this.grantRow(q, id);
    await this.authz.assert(q, actor, 'AUDIT', 'GRANT', { orgUnitId: g.orgUnitId });
    if (g.revokedAt) throw conflict('already_revoked', 'This access was already revoked');
    if (await q.one('SELECT 1 FROM user_role WHERE id = $1', [g.assignmentId])) await revoke(g.assignmentId);
    await q.query('UPDATE audit_access_grant SET revoked_by = $2, revoked_at = now() WHERE id = $1', [id, actor]);
    await this.audit.record(q, { objectType: 'AUDIT_ACCESS', objectId: id, action: 'update', before: { revokedAt: null }, after: { revokedBy: actor } });
    return this.grantRow(q, id);
  }

  async accessLog(q: Tx, actor: string, id: string) {
    const g = await this.grantRow(q, id);
    await this.authz.assert(q, actor, 'AUDIT', 'GRANT', { orgUnitId: g.orgUnitId });
    return { grant: g, requests: await q.query('SELECT method, path, status, at FROM audit_access_log WHERE grant_id = $1 ORDER BY at DESC LIMIT 5000', [id]) };
  }

  /** Daily: grants past their end date have their role assignment removed, so nothing lingers. */
  async expireGrants(q: Tx) {
    const expired = await q.query<{ id: string; assignmentId: string }>('SELECT id, assignment_id FROM audit_access_grant WHERE revoked_at IS NULL AND valid_to < current_date');
    for (const g of expired) {
      await q.query('DELETE FROM user_role WHERE id = $1', [g.assignmentId]);
      await q.query('UPDATE audit_access_grant SET revoked_at = now() WHERE id = $1', [g.id]);
      await this.audit.record(q, { objectType: 'AUDIT_ACCESS', objectId: g.id, action: 'update', before: null, after: { expired: true } });
    }
    return expired.length;
  }
}
