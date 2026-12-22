import { Injectable } from '@nestjs/common';
import { z } from 'zod';
import { AuditService } from '../audit/audit.service.js';
import { badRequest, conflict, notFound, preconditionFailed } from '../common/errors.js';
import { newId } from '../common/ids.js';
import { NumberRangeService } from '../customizing/customizing.js';
import { Tx } from '../database/db.service.js';
import { assertDifferentActors, AuthzService, coversOrg } from '../iam/authz.service.js';
import { IssueService } from '../issues/issues.js';
import { NotificationService } from '../notifications/notifications.js';
import { VendorService } from '../tprm/vendors.service.js';

const hours = z.number().positive().max(24 * 365);
const rating = z.number().int().min(1).max(5);
const criticality = z.enum(['critical', 'high', 'medium', 'low']);

export const processCreate = z.object({
  name: z.string().trim().min(3).max(200),
  description: z.string().max(4000).optional(),
  orgUnitId: z.string().uuid(),
  ownerId: z.string().uuid(),
});
export const processUpdate = processCreate.partial().extend({ status: z.enum(['active', 'retired']).optional() });
export const dependencyInput = z.object({ dependsType: z.enum(['process', 'vendor_service', 'asset']), dependsId: z.string().uuid(), note: z.string().max(1000).optional() });

/** Impact over time: ratings at each point after disruption, which may not fall as time passes. */
const impactPoint = z.object({ afterHours: hours, financial: rating, regulatory: rating, customer: rating, reputation: rating });
export const biaInput = z
  .object({
    impacts: z.array(impactPoint).min(2).max(12),
    proposedRtoHours: hours,
    proposedRpoHours: z.number().min(0).max(24 * 365),
    mtpdHours: hours,
    peakPeriods: z.string().max(1000).optional(),
    minimumStaff: z.number().int().min(0).max(100_000).optional(),
    rationale: z.string().trim().min(10).max(4000),
  })
  .superRefine((b, ctx) => {
    for (let i = 1; i < b.impacts.length; i++) {
      const [p, c] = [b.impacts[i - 1]!, b.impacts[i]!];
      if (c.afterHours <= p.afterHours) ctx.addIssue({ code: 'custom', path: ['impacts', i, 'afterHours'], message: 'impact points must be in increasing time order' });
      for (const k of ['financial', 'regulatory', 'customer', 'reputation'] as const) {
        if (c[k] < p[k]) ctx.addIssue({ code: 'custom', path: ['impacts', i, k], message: `${k} impact cannot fall as the outage gets longer` });
      }
    }
    if (b.proposedRtoHours > b.mtpdHours) ctx.addIssue({ code: 'custom', path: ['proposedRtoHours'], message: 'the recovery time objective must not exceed the maximum tolerable period of disruption' });
    // The MTPD is the point where impact becomes unacceptable: a rating of 4 or more on some dimension.
    const intolerable = b.impacts.find((p) => Math.max(p.financial, p.regulatory, p.customer, p.reputation) >= 4);
    if (intolerable && b.mtpdHours > intolerable.afterHours) {
      ctx.addIssue({ code: 'custom', path: ['mtpdHours'], message: `impact is rated severe after ${intolerable.afterHours} h, so the MTPD cannot be longer than that` });
    }
  });
export const decisionInput = z.object({ decision: z.enum(['approve', 'reject']), comment: z.string().trim().max(2000).optional() });

const planContent = z.object({
  scope: z.string().trim().min(10).max(10_000),
  activation: z.string().trim().min(10).max(10_000),
  roles: z.array(z.object({ role: z.string().min(2).max(200), name: z.string().max(200).optional(), deputy: z.string().max(200).optional() })).min(1).max(100),
  steps: z.array(z.object({ order: z.number().int().min(1), action: z.string().min(3).max(2000), owner: z.string().max(200).optional(), withinHours: hours.optional() })).min(1).max(300),
  contacts: z.array(z.object({ name: z.string().min(2).max(200), phone: z.string().max(50).optional(), email: z.string().email().max(254).optional() })).max(200).default([]),
  workarounds: z.string().max(10_000).optional(),
});
export const planCreate = z.object({
  kind: z.enum(['bcp', 'drp', 'crisis', 'pandemic']),
  title: z.string().trim().min(3).max(300),
  processIds: z.array(z.string().uuid()).max(200).default([]),
  content: planContent,
  ownerId: z.string().uuid(),
  orgUnitId: z.string().uuid(),
});
// Written out rather than derived with .partial(): a derived schema would keep processIds' default
// of [] and silently drop every process from the new version.
export const planRevise = z.object({ title: z.string().trim().min(3).max(300).optional(), processIds: z.array(z.string().uuid()).max(200).optional(), content: planContent.optional() });

export const exerciseCreate = z.object({
  planId: z.string().uuid(),
  kind: z.enum(['tabletop', 'walkthrough', 'simulation', 'dr_failover', 'full_interruption']),
  scheduledFor: z.iso.date(),
  leadId: z.string().uuid(),
});
export const exerciseComplete = z.object({
  conductedOn: z.iso.date(),
  participants: z.number().int().min(0).max(100_000),
  results: z.array(z.object({ processId: z.string().uuid(), achievedRtoHours: z.number().min(0).max(24 * 365), achievedRpoHours: z.number().min(0).max(24 * 365).optional() })).max(200),
  lessons: z.string().trim().min(10).max(10_000),
  gapsFound: z.array(z.string().trim().min(5).max(500)).max(50).default([]),
});

/** Criticality from the BIA: how bad things are at the 24-hour mark (or the first point after it). */
export function criticalityFromBia(impacts: z.infer<typeof impactPoint>[], mtpdHours: number): z.infer<typeof criticality> {
  if (mtpdHours <= 4) return 'critical';
  const at = impacts.find((p) => p.afterHours >= 24) ?? impacts[impacts.length - 1]!;
  const worst = Math.max(at.financial, at.regulatory, at.customer, at.reputation);
  return worst >= 5 ? 'critical' : worst === 4 ? 'high' : worst === 3 ? 'medium' : 'low';
}

const PCOLS = `p.id, p.process_no, p.name, p.description, p.org_unit_id, p.owner_id, p.rto_hours::float8, p.rpo_hours::float8, p.mtpd_hours::float8,
  p.criticality, p.current_bia_id, p.status, p.version, p.created_at, p.updated_at`;

interface ProcessRow { id: string; processNo: string; name: string; orgUnitId: string; ownerId: string; rtoHours: number | null; rpoHours: number | null; criticality: string | null; status: string; version: number }

@Injectable()
export class BcmService {
  constructor(
    private readonly audit: AuditService,
    private readonly authz: AuthzService,
    private readonly ranges: NumberRangeService,
    private readonly issues: IssueService,
    private readonly notifications: NotificationService,
    private readonly vendors: VendorService,
  ) {}

  // ---------- processes (BCM-01) ----------

  async process(q: Tx, user: string, id: string) {
    const p = await q.one<ProcessRow>(`SELECT ${PCOLS} FROM business_process p WHERE p.id = $1`, [id]);
    if (!p || !(await this.authz.has(q, user, 'BCM', 'DISPLAY', { orgUnitId: p.orgUnitId }))) throw notFound('Business process');
    return p;
  }

  /** A process with its dependencies and the places where they cannot meet its recovery target. */
  async processDetail(q: Tx, user: string, id: string) {
    const p = await this.process(q, user, id);
    const deps = await q.query<{ dependsType: string; dependsId: string; note: string | null; name: string | null; rtoHours: number | null }>(
      `SELECT d.depends_type, d.depends_id, d.note,
              coalesce(dp.name, s.name || ' (' || v.name || ')', a.name) AS name,
              dp.rto_hours::float8 AS rto_hours
         FROM process_dependency d
         LEFT JOIN business_process dp ON d.depends_type = 'process' AND dp.tenant_id = d.tenant_id AND dp.id = d.depends_id
         LEFT JOIN vendor_service s ON d.depends_type = 'vendor_service' AND s.tenant_id = d.tenant_id AND s.id = d.depends_id
         LEFT JOIN vendor v ON v.tenant_id = s.tenant_id AND v.id = s.vendor_id
         LEFT JOIN asset a ON d.depends_type = 'asset' AND a.tenant_id = d.tenant_id AND a.id = d.depends_id
        WHERE d.process_id = $1 ORDER BY d.depends_type, name`,
      [id],
    );
    const gaps: string[] = [];
    for (const d of deps) {
      if (d.dependsType === 'process' && p.rtoHours !== null) {
        if (d.rtoHours === null) gaps.push(`${d.name} has no approved recovery time, so ${p.name} cannot rely on it`);
        else if (d.rtoHours > p.rtoHours) gaps.push(`${d.name} recovers in ${d.rtoHours} h, later than this process's ${p.rtoHours} h target`);
      }
    }
    const plans = await q.query("SELECT id, plan_no, version, title, kind, status FROM continuity_plan WHERE $1 = ANY(process_ids) AND status IN ('approved', 'draft', 'in_review') ORDER BY plan_no, version", [id]);
    if (p.criticality && ['critical', 'high'].includes(p.criticality) && !plans.some((x) => x.status === 'approved')) gaps.push('No approved continuity plan covers this process');
    return { ...p, dependencies: deps, plans, gaps };
  }

  listProcesses(q: Tx, user: string, f: { criticality?: string; status?: string }) {
    return q.query(
      `SELECT ${PCOLS} FROM business_process p
        WHERE ${coversOrg('BCM', 'DISPLAY', 'p.org_unit_id', '$1')} AND ($2::text IS NULL OR p.criticality = $2) AND p.status = coalesce($3, 'active')
        ORDER BY p.process_no`,
      [user, f.criticality ?? null, f.status ?? null],
    );
  }

  async createProcess(q: Tx, actor: string, input: z.infer<typeof processCreate>) {
    await this.authz.assert(q, actor, 'BCM', 'CHANGE', { orgUnitId: input.orgUnitId });
    const id = newId();
    const no = await this.ranges.next(q, 'PROCESS');
    await q.query('INSERT INTO business_process (tenant_id, id, process_no, name, description, org_unit_id, owner_id) VALUES ($1, $2, $3, $4, $5, $6, $7)', [
      q.tenantId, id, no, input.name, input.description ?? null, input.orgUnitId, input.ownerId,
    ]);
    await this.audit.record(q, { objectType: 'PROCESS', objectId: id, action: 'create', after: { processNo: no, ...input } });
    return this.processDetail(q, actor, id);
  }

  async updateProcess(q: Tx, actor: string, id: string, version: number, input: z.infer<typeof processUpdate>) {
    const before = await this.process(q, actor, id);
    await this.authz.assert(q, actor, 'BCM', 'CHANGE', { orgUnitId: before.orgUnitId });
    if (input.orgUnitId) await this.authz.assert(q, actor, 'BCM', 'CHANGE', { orgUnitId: input.orgUnitId });
    const r = await q.one(
      `UPDATE business_process SET name = coalesce($3, name), description = coalesce($4, description), org_unit_id = coalesce($5, org_unit_id),
              owner_id = coalesce($6, owner_id), status = coalesce($7, status), version = version + 1, updated_at = now()
        WHERE id = $1 AND version = $2 RETURNING id`,
      [id, version, input.name ?? null, input.description ?? null, input.orgUnitId ?? null, input.ownerId ?? null, input.status ?? null],
    );
    if (!r) throw preconditionFailed();
    if (input.status && input.status !== before.status) await this.retierDependents(q, id);
    const after = await this.process(q, actor, id);
    await this.audit.record(q, { objectType: 'PROCESS', objectId: id, action: 'update', before: { ...before }, after: { ...after } });
    return this.processDetail(q, actor, id);
  }

  async addDependency(q: Tx, actor: string, id: string, input: z.infer<typeof dependencyInput>) {
    const p = await this.process(q, actor, id);
    await this.authz.assert(q, actor, 'BCM', 'CHANGE', { orgUnitId: p.orgUnitId });
    const table = { process: 'business_process', vendor_service: 'vendor_service', asset: 'asset' }[input.dependsType];
    if (!(await q.one(`SELECT 1 FROM ${table} WHERE id = $1`, [input.dependsId]))) throw badRequest('invalid_dependency', `No such ${input.dependsType.replace('_', ' ')}`);
    if (input.dependsType === 'process') {
      if (input.dependsId === id) throw badRequest('invalid_dependency', 'A process cannot depend on itself');
      // Refuse cycles: the new dependency must not already (transitively) depend on this process.
      const cycle = await q.one(
        `WITH RECURSIVE up(pid) AS (SELECT $1::uuid UNION SELECT d.depends_id FROM process_dependency d JOIN up ON d.process_id = up.pid WHERE d.depends_type = 'process')
         SELECT 1 FROM up WHERE pid = $2`,
        [input.dependsId, id],
      );
      if (cycle) throw conflict('dependency_cycle', 'That would make the processes depend on each other in a loop');
    }
    await q.query('INSERT INTO process_dependency (tenant_id, process_id, depends_type, depends_id, note) VALUES ($1, $2, $3, $4, $5) ON CONFLICT DO NOTHING', [
      q.tenantId, id, input.dependsType, input.dependsId, input.note ?? null,
    ]);
    if (input.dependsType === 'vendor_service') await this.retierServiceVendor(q, input.dependsId);
    await this.audit.record(q, { objectType: 'PROCESS', objectId: id, action: 'update', before: null, after: { dependencyAdded: input } });
    return this.processDetail(q, actor, id);
  }

  async removeDependency(q: Tx, actor: string, id: string, dependsType: string, dependsId: string) {
    const p = await this.process(q, actor, id);
    await this.authz.assert(q, actor, 'BCM', 'CHANGE', { orgUnitId: p.orgUnitId });
    const r = await q.one('DELETE FROM process_dependency WHERE process_id = $1 AND depends_type = $2 AND depends_id = $3 RETURNING 1', [id, dependsType, dependsId]);
    if (!r) throw notFound('Dependency');
    if (dependsType === 'vendor_service') await this.retierServiceVendor(q, dependsId);
    await this.audit.record(q, { objectType: 'PROCESS', objectId: id, action: 'update', before: { dependencyRemoved: { dependsType, dependsId } }, after: null });
    return this.processDetail(q, actor, id);
  }

  private async retierServiceVendor(q: Tx, serviceId: string) {
    const s = await q.one<{ vendorId: string }>('SELECT vendor_id FROM vendor_service WHERE id = $1', [serviceId]);
    if (s) await this.vendors.retier(q, s.vendorId);
  }

  /** Vendors whose services this process depends on: their tier depends on the process being critical. */
  private async retierDependents(q: Tx, processId: string) {
    const vs = await q.query<{ vendorId: string }>(
      "SELECT DISTINCT s.vendor_id FROM process_dependency d JOIN vendor_service s ON s.tenant_id = d.tenant_id AND s.id = d.depends_id WHERE d.process_id = $1 AND d.depends_type = 'vendor_service'",
      [processId],
    );
    for (const v of vs) await this.vendors.retier(q, v.vendorId);
  }

  // ---------- business impact analysis (BCM-02) ----------

  async bia(q: Tx, user: string, id: string) {
    const b = await q.one<{ id: string; processId: string; status: string; preparedBy: string; impacts: z.infer<typeof impactPoint>[]; proposedRtoHours: number; proposedRpoHours: number; mtpdHours: number; version: number }>(
      `SELECT id, process_id, version, status, impacts, proposed_rto_hours::float8, proposed_rpo_hours::float8, mtpd_hours::float8, peak_periods, minimum_staff,
              rationale, prepared_by, approved_by, approved_at, created_at FROM bia WHERE id = $1`,
      [id],
    );
    if (!b) throw notFound('BIA');
    await this.process(q, user, b.processId);
    return b;
  }

  listBias(q: Tx, user: string, processId: string) {
    return this.process(q, user, processId).then(() =>
      q.query('SELECT id, version, status, proposed_rto_hours::float8, proposed_rpo_hours::float8, mtpd_hours::float8, prepared_by, approved_by, approved_at, created_at FROM bia WHERE process_id = $1 ORDER BY version DESC', [processId]),
    );
  }

  async createBia(q: Tx, actor: string, processId: string, input: z.infer<typeof biaInput>) {
    const p = await this.process(q, actor, processId);
    await this.authz.assert(q, actor, 'BCM', 'CHANGE', { orgUnitId: p.orgUnitId });
    if (await q.one("SELECT 1 FROM bia WHERE process_id = $1 AND status IN ('draft', 'in_review')", [processId])) throw conflict('bia_open', 'This process already has a BIA in progress');
    const version = (await q.one<{ v: number }>('SELECT coalesce(max(version), 0) + 1 AS v FROM bia WHERE process_id = $1', [processId]))!.v;
    const id = newId();
    await q.query(
      `INSERT INTO bia (tenant_id, id, process_id, version, impacts, proposed_rto_hours, proposed_rpo_hours, mtpd_hours, peak_periods, minimum_staff, rationale, prepared_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
      [q.tenantId, id, processId, version, JSON.stringify(input.impacts), input.proposedRtoHours, input.proposedRpoHours, input.mtpdHours, input.peakPeriods ?? null, input.minimumStaff ?? null, input.rationale, actor],
    );
    await this.audit.record(q, { objectType: 'BIA', objectId: id, action: 'create', after: { processId, version, ...input } });
    return this.bia(q, actor, id);
  }

  async submitBia(q: Tx, actor: string, id: string) {
    const b = await this.bia(q, actor, id);
    const p = await this.process(q, actor, b.processId);
    await this.authz.assert(q, actor, 'BCM', 'CHANGE', { orgUnitId: p.orgUnitId });
    if (b.status !== 'draft') throw conflict('invalid_status', `Only a draft BIA can be submitted (this one is ${b.status})`);
    await q.query("UPDATE bia SET status = 'in_review' WHERE id = $1", [id]);
    await this.audit.record(q, { objectType: 'BIA', objectId: id, action: 'update', before: { status: 'draft' }, after: { status: 'in_review' } });
    const approvers = (await this.authz.holders(q, 'BCM', 'APPROVE', p.orgUnitId)).filter((u) => u !== b.preparedBy);
    await this.notifications.notify(q, approvers, 'approval.requested', { objectType: 'BIA', objectId: id, title: `BIA v${b.version} for ${p.name}` });
    return this.bia(q, actor, id);
  }

  /** Approval sets the process's recovery targets and criticality; the preparer cannot approve. */
  async decideBia(q: Tx, actor: string, id: string, input: z.infer<typeof decisionInput>) {
    const b = await this.bia(q, actor, id);
    const p = await this.process(q, actor, b.processId);
    await this.authz.assert(q, actor, 'BCM', 'APPROVE', { orgUnitId: p.orgUnitId });
    if (b.status !== 'in_review') throw conflict('invalid_status', `Only a BIA in review can be decided (this one is ${b.status})`);
    assertDifferentActors(actor, b.preparedBy, 'the person who prepared a BIA cannot approve it');
    if (input.decision === 'reject') {
      await q.query("UPDATE bia SET status = 'rejected' WHERE id = $1", [id]);
      await this.audit.record(q, { objectType: 'BIA', objectId: id, action: 'update', before: { status: 'in_review' }, after: { status: 'rejected', comment: input.comment } });
      return this.bia(q, actor, id);
    }
    const crit = criticalityFromBia(b.impacts, b.mtpdHours);
    await q.query("UPDATE bia SET status = 'superseded' WHERE process_id = $1 AND status = 'approved'", [b.processId]);
    await q.query("UPDATE bia SET status = 'approved', approved_by = $2, approved_at = now() WHERE id = $1", [id, actor]);
    await q.query(
      'UPDATE business_process SET rto_hours = $2, rpo_hours = $3, mtpd_hours = $4, criticality = $5, current_bia_id = $6, version = version + 1, updated_at = now() WHERE id = $1',
      [b.processId, b.proposedRtoHours, b.proposedRpoHours, b.mtpdHours, crit, id],
    );
    await this.retierDependents(q, b.processId);
    await this.audit.record(q, { objectType: 'BIA', objectId: id, action: 'update', before: { status: 'in_review' }, after: { status: 'approved', comment: input.comment } });
    await this.audit.record(q, {
      objectType: 'PROCESS', objectId: b.processId, action: 'update',
      before: { rtoHours: p.rtoHours, rpoHours: p.rpoHours, criticality: p.criticality },
      after: { rtoHours: b.proposedRtoHours, rpoHours: b.proposedRpoHours, mtpdHours: b.mtpdHours, criticality: crit, fromBia: id },
    });
    return this.bia(q, actor, id);
  }

  // ---------- continuity plans (BCM-03) ----------

  async plan(q: Tx, user: string, id: string) {
    const pl = await q.one<{ id: string; planNo: string; version: number; status: string; orgUnitId: string; createdBy: string; title: string; processIds: string[]; kind: string }>(
      `SELECT id, plan_no, version, kind, title, process_ids, content, status, owner_id, org_unit_id, approved_by, approved_at, next_review_on::text, created_by, created_at
         FROM continuity_plan WHERE id = $1`,
      [id],
    );
    if (!pl || !(await this.authz.has(q, user, 'BCM', 'DISPLAY', { orgUnitId: pl.orgUnitId }))) throw notFound('Continuity plan');
    return pl;
  }

  listPlans(q: Tx, user: string) {
    return q.query(
      `SELECT DISTINCT ON (plan_no) id, plan_no, version, kind, title, status, owner_id, approved_at, next_review_on::text FROM continuity_plan
        WHERE ${coversOrg('BCM', 'DISPLAY', 'org_unit_id', '$1')} AND status <> 'rejected'
        ORDER BY plan_no, (status = 'approved') DESC, version DESC`,
      [user],
    );
  }

  private async assertProcesses(q: Tx, ids: string[]) {
    if (!ids.length) return;
    const n = (await q.one<{ n: number }>('SELECT count(*)::int AS n FROM business_process WHERE id = ANY($1)', [ids]))!.n;
    if (n !== new Set(ids).size) throw badRequest('invalid_process', 'Some processes do not exist');
  }

  async createPlan(q: Tx, actor: string, input: z.infer<typeof planCreate>) {
    await this.authz.assert(q, actor, 'BCM', 'CHANGE', { orgUnitId: input.orgUnitId });
    await this.assertProcesses(q, input.processIds);
    const id = newId();
    const no = await this.ranges.next(q, 'CONTINUITY_PLAN');
    await q.query(
      'INSERT INTO continuity_plan (tenant_id, id, plan_no, version, kind, title, process_ids, content, owner_id, org_unit_id, created_by) VALUES ($1, $2, $3, 1, $4, $5, $6, $7, $8, $9, $10)',
      [q.tenantId, id, no, input.kind, input.title, input.processIds, JSON.stringify(input.content), input.ownerId, input.orgUnitId, actor],
    );
    await this.audit.record(q, { objectType: 'CONTINUITY_PLAN', objectId: id, action: 'create', after: { planNo: no, version: 1, kind: input.kind, title: input.title } });
    return this.plan(q, actor, id);
  }

  /** A new version of a plan, started from the latest one. The approved version stays in force meanwhile. */
  async revisePlan(q: Tx, actor: string, id: string, input: z.infer<typeof planRevise>) {
    const base = await this.plan(q, actor, id);
    await this.authz.assert(q, actor, 'BCM', 'CHANGE', { orgUnitId: base.orgUnitId });
    if (await q.one("SELECT 1 FROM continuity_plan WHERE plan_no = $1 AND status IN ('draft', 'in_review')", [base.planNo])) throw conflict('plan_open', 'A new version of this plan is already being written');
    if (input.processIds) await this.assertProcesses(q, input.processIds);
    const version = (await q.one<{ v: number }>('SELECT max(version) + 1 AS v FROM continuity_plan WHERE plan_no = $1', [base.planNo]))!.v;
    const nid = newId();
    await q.query(
      `INSERT INTO continuity_plan (tenant_id, id, plan_no, version, kind, title, process_ids, content, owner_id, org_unit_id, created_by)
       SELECT tenant_id, $2, plan_no, $3, kind, coalesce($4, title), coalesce($5, process_ids), coalesce($6, content), owner_id, org_unit_id, $7 FROM continuity_plan WHERE id = $1`,
      [id, nid, version, input.title ?? null, input.processIds ?? null, input.content ? JSON.stringify(input.content) : null, actor],
    );
    await this.audit.record(q, { objectType: 'CONTINUITY_PLAN', objectId: nid, action: 'create', after: { planNo: base.planNo, version, revisedFrom: id } });
    return this.plan(q, actor, nid);
  }

  async updateDraftPlan(q: Tx, actor: string, id: string, input: z.infer<typeof planRevise>) {
    const pl = await this.plan(q, actor, id);
    await this.authz.assert(q, actor, 'BCM', 'CHANGE', { orgUnitId: pl.orgUnitId });
    if (pl.status !== 'draft') throw conflict('invalid_status', 'Only a draft can be edited; start a new version instead');
    if (input.processIds) await this.assertProcesses(q, input.processIds);
    await q.query('UPDATE continuity_plan SET title = coalesce($2, title), process_ids = coalesce($3, process_ids), content = coalesce($4, content) WHERE id = $1', [
      id, input.title ?? null, input.processIds ?? null, input.content ? JSON.stringify(input.content) : null,
    ]);
    await this.audit.record(q, { objectType: 'CONTINUITY_PLAN', objectId: id, action: 'update', before: { title: pl.title }, after: { ...input } });
    return this.plan(q, actor, id);
  }

  async submitPlan(q: Tx, actor: string, id: string) {
    const pl = await this.plan(q, actor, id);
    await this.authz.assert(q, actor, 'BCM', 'CHANGE', { orgUnitId: pl.orgUnitId });
    if (pl.status !== 'draft') throw conflict('invalid_status', `Only a draft plan can be submitted (this one is ${pl.status})`);
    await q.query("UPDATE continuity_plan SET status = 'in_review' WHERE id = $1", [id]);
    await this.audit.record(q, { objectType: 'CONTINUITY_PLAN', objectId: id, action: 'update', before: { status: 'draft' }, after: { status: 'in_review' } });
    const approvers = (await this.authz.holders(q, 'BCM', 'APPROVE', pl.orgUnitId)).filter((u) => u !== pl.createdBy);
    await this.notifications.notify(q, approvers, 'approval.requested', { objectType: 'CONTINUITY_PLAN', objectId: id, title: `${pl.planNo} v${pl.version}: ${pl.title}` });
    return this.plan(q, actor, id);
  }

  async decidePlan(q: Tx, actor: string, id: string, input: z.infer<typeof decisionInput>) {
    const pl = await this.plan(q, actor, id);
    await this.authz.assert(q, actor, 'BCM', 'APPROVE', { orgUnitId: pl.orgUnitId });
    if (pl.status !== 'in_review') throw conflict('invalid_status', `Only a plan in review can be decided (this one is ${pl.status})`);
    assertDifferentActors(actor, pl.createdBy, 'the author of a plan version cannot approve it');
    if (input.decision === 'reject') {
      await q.query("UPDATE continuity_plan SET status = 'rejected' WHERE id = $1", [id]);
    } else {
      await q.query("UPDATE continuity_plan SET status = 'superseded' WHERE plan_no = $1 AND status = 'approved'", [pl.planNo]);
      await q.query("UPDATE continuity_plan SET status = 'approved', approved_by = $2, approved_at = now(), next_review_on = current_date + interval '12 months' WHERE id = $1", [id, actor]);
    }
    await this.audit.record(q, { objectType: 'CONTINUITY_PLAN', objectId: id, action: 'update', before: { status: 'in_review' }, after: { status: input.decision === 'approve' ? 'approved' : 'rejected', comment: input.comment } });
    return this.plan(q, actor, id);
  }

  // ---------- exercises (BCM-04) ----------

  async exercise(q: Tx, user: string, id: string) {
    const e = await q.one<{ id: string; exerciseNo: string; planId: string; status: string; leadId: string; version: number }>(
      `SELECT id, exercise_no, kind, plan_id, scheduled_for::text, status, conducted_on::text, participants, results, outcome, lessons, lead_id, version, created_at FROM bcm_exercise WHERE id = $1`,
      [id],
    );
    if (!e) throw notFound('Exercise');
    await this.plan(q, user, e.planId);
    const issues = await q.query("SELECT id, issue_no, title, severity, status FROM issue WHERE source_type = 'bcm_exercise' AND source_id = $1", [id]);
    return { ...e, issues };
  }

  listExercises(q: Tx, user: string) {
    return q.query(
      `SELECT e.id, e.exercise_no, e.kind, e.scheduled_for::text, e.status, e.outcome, p.plan_no, p.title AS plan_title FROM bcm_exercise e
         JOIN continuity_plan p ON p.tenant_id = e.tenant_id AND p.id = e.plan_id
        WHERE ${coversOrg('BCM', 'DISPLAY', 'p.org_unit_id', '$1')} ORDER BY e.scheduled_for DESC`,
      [user],
    );
  }

  async scheduleExercise(q: Tx, actor: string, input: z.infer<typeof exerciseCreate>) {
    const pl = await this.plan(q, actor, input.planId);
    await this.authz.assert(q, actor, 'BCM', 'CHANGE', { orgUnitId: pl.orgUnitId });
    if (pl.status !== 'approved') throw conflict('plan_not_approved', 'Exercises test the approved version of a plan');
    const id = newId();
    const no = await this.ranges.next(q, 'EXERCISE');
    await q.query('INSERT INTO bcm_exercise (tenant_id, id, exercise_no, kind, plan_id, scheduled_for, lead_id) VALUES ($1, $2, $3, $4, $5, $6, $7)', [
      q.tenantId, id, no, input.kind, input.planId, input.scheduledFor, input.leadId,
    ]);
    await this.audit.record(q, { objectType: 'EXERCISE', objectId: id, action: 'create', after: { exerciseNo: no, ...input } });
    return this.exercise(q, actor, id);
  }

  /**
   * Records what happened. Each result is compared with the process's approved RTO and RPO; any
   * miss, or any gap the team reports, makes the outcome "passed with gaps" or "failed" and raises
   * one issue for the exercise, owned by the plan owner.
   */
  async completeExercise(q: Tx, actor: string, id: string, version: number, input: z.infer<typeof exerciseComplete>) {
    const e = await this.exercise(q, actor, id);
    const pl = await this.plan(q, actor, e.planId);
    await this.authz.assert(q, actor, 'BCM', 'CHANGE', { orgUnitId: pl.orgUnitId });
    if (e.status !== 'planned') throw conflict('invalid_status', `This exercise is already ${e.status}`);
    const inScope = new Set(pl.processIds);
    const misses: { processId: string; processName: string; achieved: number; target: number; kind: 'RTO' | 'RPO' }[] = [];
    const results: Record<string, unknown>[] = [];
    for (const r of input.results) {
      if (!inScope.has(r.processId)) throw badRequest('invalid_process', 'A result names a process the plan does not cover');
      const p = (await q.one<{ name: string; rtoHours: number | null; rpoHours: number | null; ownerId: string }>('SELECT name, rto_hours::float8, rpo_hours::float8, owner_id FROM business_process WHERE id = $1', [r.processId]))!;
      const rtoMet = p.rtoHours === null ? null : r.achievedRtoHours <= p.rtoHours;
      const rpoMet = p.rpoHours === null || r.achievedRpoHours === undefined ? null : r.achievedRpoHours <= p.rpoHours;
      if (rtoMet === false) misses.push({ processId: r.processId, processName: p.name, achieved: r.achievedRtoHours, target: p.rtoHours!, kind: 'RTO' });
      if (rpoMet === false) misses.push({ processId: r.processId, processName: p.name, achieved: r.achievedRpoHours!, target: p.rpoHours!, kind: 'RPO' });
      results.push({ ...r, targetRtoHours: p.rtoHours, targetRpoHours: p.rpoHours, rtoMet, rpoMet });
    }
    // A failure: any target missed by more than double, or (with two or more processes) more than half of them missing a target.
    const missedProcesses = new Set(misses.map((m) => m.processId)).size;
    const failed = misses.some((m) => m.achieved > m.target * 2) || (results.length >= 2 && missedProcesses > results.length / 2);
    const outcome = failed ? 'failed' : misses.length || input.gapsFound.length ? 'passed_with_gaps' : 'passed';
    const row = await q.one(
      `UPDATE bcm_exercise SET status = 'completed', conducted_on = $3, participants = $4, results = $5, outcome = $6, lessons = $7, version = version + 1
        WHERE id = $1 AND version = $2 RETURNING id`,
      [id, version, input.conductedOn, input.participants, JSON.stringify(results), outcome, input.lessons],
    );
    if (!row) throw preconditionFailed();
    if (outcome !== 'passed') {
      const lines = [...misses.map((m) => `${m.processName}: ${m.kind} ${m.achieved} h against a target of ${m.target} h`), ...input.gapsFound];
      const owner = (await q.one<{ ownerId: string }>('SELECT owner_id FROM continuity_plan WHERE id = $1', [e.planId]))!.ownerId;
      await this.issues.raise(q, {
        sourceType: 'bcm_exercise', sourceId: id, title: `Exercise ${e.exerciseNo} on ${pl.planNo}: ${outcome === 'failed' ? 'failed' : 'gaps found'}`,
        description: lines.map((l) => `- ${l}`).join('\n'), severity: failed ? 'high' : 'medium', orgUnitId: pl.orgUnitId, ownerId: owner, dueInDays: failed ? 30 : 60,
      });
      for (const m of misses.filter((x) => x.kind === 'RTO')) {
        const pOwner = (await q.one<{ ownerId: string }>('SELECT owner_id FROM business_process WHERE id = $1', [m.processId]))!.ownerId;
        await this.notifications.notify(q, [pOwner], 'bcm.target_missed', { exerciseId: id, exerciseNo: e.exerciseNo, processName: m.processName, achieved: m.achieved, target: m.target });
      }
    }
    await this.audit.record(q, { objectType: 'EXERCISE', objectId: id, action: 'update', before: { status: 'planned' }, after: { status: 'completed', outcome, misses: misses.length } });
    return this.exercise(q, actor, id);
  }

  async cancelExercise(q: Tx, actor: string, id: string) {
    const e = await this.exercise(q, actor, id);
    const pl = await this.plan(q, actor, e.planId);
    await this.authz.assert(q, actor, 'BCM', 'CHANGE', { orgUnitId: pl.orgUnitId });
    if (e.status !== 'planned') throw conflict('invalid_status', `This exercise is already ${e.status}`);
    await q.query("UPDATE bcm_exercise SET status = 'cancelled', version = version + 1 WHERE id = $1", [id]);
    await this.audit.record(q, { objectType: 'EXERCISE', objectId: id, action: 'update', before: { status: 'planned' }, after: { status: 'cancelled' } });
    return this.exercise(q, actor, id);
  }

  /**
   * BCM-05: resilience metrics for dashboards and board packs. Percentages are over active
   * processes rated critical or high (the ones a regulator asks about), with counts beside them.
   */
  async metrics(q: Tx, user: string) {
    const r = await q.one<Record<string, number>>(
      `WITH p AS (
         SELECT p.* FROM business_process p WHERE p.status = 'active' AND ${coversOrg('BCM', 'DISPLAY', 'p.org_unit_id', '$1')}
       ), key AS (SELECT * FROM p WHERE criticality IN ('critical', 'high')),
       last_ex AS (
         SELECT DISTINCT ON (k.id) k.id, e.conducted_on, e.outcome, (res->>'rtoMet')::boolean AS rto_met
           FROM key k JOIN continuity_plan pl ON k.id = ANY(pl.process_ids)
           JOIN bcm_exercise e ON e.tenant_id = pl.tenant_id AND e.plan_id = pl.id AND e.status = 'completed'
           LEFT JOIN LATERAL jsonb_array_elements(e.results) res ON res->>'processId' = k.id::text
          ORDER BY k.id, e.conducted_on DESC
       )
       SELECT (SELECT count(*) FROM p)::int AS processes,
              (SELECT count(*) FROM p WHERE current_bia_id IS NULL)::int AS without_bia,
              (SELECT count(*) FROM key)::int AS key_processes,
              (SELECT count(*) FROM key k WHERE EXISTS (SELECT 1 FROM continuity_plan pl WHERE k.id = ANY(pl.process_ids) AND pl.status = 'approved'))::int AS key_with_plan,
              (SELECT count(*) FROM last_ex WHERE conducted_on >= current_date - 365)::int AS key_exercised_12m,
              (SELECT count(*) FROM last_ex WHERE rto_met)::int AS key_met_rto_last_exercise,
              (SELECT count(*) FROM last_ex WHERE rto_met = false)::int AS key_missed_rto_last_exercise,
              (SELECT count(*) FROM key k WHERE EXISTS (SELECT 1 FROM bia b WHERE b.id = k.current_bia_id AND b.approved_at < now() - interval '12 months'))::int AS key_bia_older_than_12m,
              (SELECT count(*) FROM continuity_plan pl WHERE pl.status = 'approved' AND pl.next_review_on < current_date AND ${coversOrg('BCM', 'DISPLAY', 'pl.org_unit_id', '$1')})::int AS plans_overdue_review,
              (SELECT count(*) FROM bcm_exercise e JOIN continuity_plan pl ON pl.tenant_id = e.tenant_id AND pl.id = e.plan_id
                WHERE e.status = 'planned' AND e.scheduled_for < current_date AND ${coversOrg('BCM', 'DISPLAY', 'pl.org_unit_id', '$1')})::int AS exercises_overdue,
              (SELECT count(*) FROM issue i WHERE i.source_type = 'bcm_exercise' AND i.status <> 'closed')::int AS open_exercise_issues`,
      [user],
    );
    const m = r!;
    const pct = (n: number) => (m.keyProcesses ? Math.round((n / m.keyProcesses) * 1000) / 10 : null);
    return {
      ...m,
      pctKeyWithPlan: pct(m.keyWithPlan!),
      pctKeyExercised12m: pct(m.keyExercised12m!),
      pctKeyMetRtoLastExercise: pct(m.keyMetRtoLastExercise!),
      asOf: new Date().toISOString(),
    };
  }

  /** Regulator-facing summary: critical processes, their targets, plan cover and latest exercise. */
  resilienceSummary(q: Tx, user: string) {
    return q.query(
      `SELECT p.process_no, p.name, p.criticality, p.rto_hours::float8, p.rpo_hours::float8, p.mtpd_hours::float8,
              (SELECT string_agg(pl.plan_no || ' v' || pl.version, ', ') FROM continuity_plan pl WHERE p.id = ANY(pl.process_ids) AND pl.status = 'approved') AS approved_plans,
              (SELECT max(e.conducted_on)::text FROM bcm_exercise e JOIN continuity_plan pl ON pl.tenant_id = e.tenant_id AND pl.id = e.plan_id
                WHERE p.id = ANY(pl.process_ids) AND e.status = 'completed') AS last_exercised_on,
              (SELECT e.outcome FROM bcm_exercise e JOIN continuity_plan pl ON pl.tenant_id = e.tenant_id AND pl.id = e.plan_id
                WHERE p.id = ANY(pl.process_ids) AND e.status = 'completed' ORDER BY e.conducted_on DESC LIMIT 1) AS last_outcome
         FROM business_process p
        WHERE p.status = 'active' AND ${coversOrg('BCM', 'DISPLAY', 'p.org_unit_id', '$1')}
        ORDER BY array_position(ARRAY['critical', 'high', 'medium', 'low'], p.criticality), p.process_no`,
      [user],
    );
  }
}
