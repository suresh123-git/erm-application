import { Injectable } from '@nestjs/common';
import { z } from 'zod';
import { AuditService } from '../audit/audit.service.js';
import { badRequest, conflict, notFound, preconditionFailed } from '../common/errors.js';
import { newId } from '../common/ids.js';
import { NumberRangeService } from '../customizing/customizing.js';
import { Tx } from '../database/db.service.js';
import { assertDifferentActors, AuthzService, coversOrg } from '../iam/authz.service.js';
import { toXlsx } from '../reporting/render.js';
import { REVIEW_MONTHS, ServiceFacts, Tier, tierVendor } from './rules.js';

const tier = z.enum(['critical', 'high', 'medium', 'low']);
const country = z.string().regex(/^[A-Z]{2}$/);
export const vendorCreate = z.object({
  name: z.string().trim().min(2).max(200),
  legalName: z.string().trim().max(300).optional(),
  country: country.default('IN'),
  website: z.string().url().max(500).optional(),
  orgUnitId: z.string().uuid(),
  ownerId: z.string().uuid(),
  annualSpend: z.number().min(0).max(1e13).optional(),
  ext: z.record(z.string(), z.unknown()).default({}),
});
export const vendorUpdate = vendorCreate.partial().extend({
  status: z.enum(['prospective', 'active', 'offboarding', 'exited']).optional(),
  tierOverride: tier.nullable().optional(),
  tierOverrideReason: z.string().trim().min(10).max(2000).optional(),
});
export const serviceInput = z.object({
  name: z.string().trim().min(2).max(200),
  description: z.string().max(4000).optional(),
  dataAccess: z.enum(['none', 'internal', 'confidential', 'personal', 'sensitive_personal']).default('none'),
  materialOutsourcing: z.boolean().default(false),
  itService: z.boolean().default(false),
  cloud: z.boolean().default(false),
  dataLocation: country.default('IN'),
  substitutability: z.enum(['easy', 'moderate', 'hard']).default('moderate'),
  customerFacing: z.boolean().default(false),
  active: z.boolean().default(true),
});
const sla = z.object({ metric: z.string().min(2).max(200), target: z.string().min(1).max(100), penalty: z.string().max(300).optional() });
export const contractInput = z.object({
  title: z.string().trim().min(3).max(300),
  serviceIds: z.array(z.string().uuid()).max(50).default([]),
  startDate: z.iso.date(),
  endDate: z.iso.date().nullable().optional(),
  renewalNoticeDays: z.number().int().min(0).max(730).default(90),
  terminationNoticeDays: z.number().int().min(0).max(730).optional(),
  annualValue: z.number().min(0).max(1e13).optional(),
  currency: z.string().regex(/^[A-Z]{3}$/).default('INR'),
  slas: z.array(sla).max(50).default([]),
  auditRights: z.boolean().default(false),
  regulatorAccess: z.boolean().default(false),
  dataLocalisation: z.boolean().default(false),
  subcontractingNeedsApproval: z.boolean().default(false),
  breachNoticeHours: z.number().int().min(1).max(720).optional(),
  exitPlan: z.string().max(10_000).optional(),
  exitPlanTestedOn: z.iso.date().optional(),
}).refine((c) => !c.endDate || c.endDate >= c.startDate, { message: 'endDate must not be before startDate' });
export const contractUpdate = z.object({
  title: z.string().trim().min(3).max(300).optional(),
  endDate: z.iso.date().nullable().optional(),
  renewalNoticeDays: z.number().int().min(0).max(730).optional(),
  slas: z.array(sla).max(50).optional(),
  auditRights: z.boolean().optional(),
  regulatorAccess: z.boolean().optional(),
  dataLocalisation: z.boolean().optional(),
  subcontractingNeedsApproval: z.boolean().optional(),
  breachNoticeHours: z.number().int().min(1).max(720).optional(),
  exitPlan: z.string().max(10_000).optional(),
  exitPlanTestedOn: z.iso.date().optional(),
  status: z.enum(['draft', 'active', 'expired', 'terminated']).optional(),
});
export const subcontractorInput = z.object({ name: z.string().trim().min(2).max(200), service: z.string().trim().min(2).max(300), country });
export const subcontractorDecision = z.object({ decision: z.enum(['approved', 'rejected', 'removed']) });

const VCOLS = `v.id, v.vendor_no, v.name, v.legal_name, v.country, v.website, v.org_unit_id, v.owner_id, v.status, v.tier, v.tier_basis,
  v.tier_override, v.tier_override_reason, coalesce(v.tier_override, v.tier) AS effective_tier, v.annual_spend, v.residual_rating,
  v.last_assessed_on, v.next_review_on, v.ext, v.version, v.created_at`;

export interface Vendor { id: string; vendorNo: string; name: string; orgUnitId: string; ownerId: string; status: string; tier: Tier | null; effectiveTier: Tier | null; version: number; annualSpend: string | null }

@Injectable()
export class VendorService {
  constructor(
    private readonly audit: AuditService,
    private readonly authz: AuthzService,
    private readonly ranges: NumberRangeService,
  ) {}

  /** Out-of-scope vendors look like missing ones. */
  async get(q: Tx, user: string, id: string): Promise<Vendor> {
    const v = await q.one<Vendor>(`SELECT ${VCOLS} FROM vendor v WHERE v.id = $1`, [id]);
    if (!v || !(await this.authz.has(q, user, 'VENDOR', 'DISPLAY', { orgUnitId: v.orgUnitId }))) throw notFound('Vendor');
    return v;
  }

  async detail(q: Tx, user: string, id: string) {
    const v = await this.get(q, user, id);
    const [services, contracts, assessments, risks] = await Promise.all([
      q.query('SELECT id, name, description, data_access, material_outsourcing, it_service, cloud, data_location, substitutability, customer_facing, active FROM vendor_service WHERE vendor_id = $1 ORDER BY created_at', [id]),
      q.query('SELECT id, contract_no, title, start_date::text, end_date::text, status, audit_rights, regulator_access, data_localisation FROM vendor_contract WHERE vendor_id = $1 ORDER BY start_date', [id]),
      q.query('SELECT id, assessment_no, status, score, inherent_rating, residual_rating, due_date::text, submitted_at, reviewed_at FROM vendor_assessment WHERE vendor_id = $1 ORDER BY created_at DESC', [id]),
      q.query('SELECT r.id, r.risk_no, r.title FROM vendor_risk vr JOIN risk r ON r.tenant_id = vr.tenant_id AND r.id = vr.risk_id WHERE vr.vendor_id = $1', [id]),
    ]);
    return { ...v, services, contracts, assessments, risks };
  }

  list(q: Tx, user: string, f: { tier?: string; status?: string; search?: string }) {
    return q.query(
      `SELECT ${VCOLS} FROM vendor v
        WHERE ${coversOrg('VENDOR', 'DISPLAY', 'v.org_unit_id', '$1')}
          AND ($2::text IS NULL OR coalesce(v.tier_override, v.tier) = $2) AND ($3::text IS NULL OR v.status = $3)
          AND ($4::text IS NULL OR v.name ILIKE '%' || $4 || '%' OR v.vendor_no = $4)
        ORDER BY v.name LIMIT 500`,
      [user, f.tier ?? null, f.status ?? null, f.search ?? null],
    );
  }

  private async checkPeople(q: Tx, orgUnitId?: string, ownerId?: string) {
    if (orgUnitId && !(await q.one('SELECT 1 FROM org_unit WHERE id = $1', [orgUnitId]))) throw badRequest('invalid_org_unit', 'The org unit does not exist');
    if (ownerId && !(await q.one("SELECT 1 FROM app_user WHERE id = $1 AND status = 'active'", [ownerId]))) throw badRequest('invalid_owner', 'The owner must be an active user');
  }

  async create(q: Tx, actor: string, input: z.infer<typeof vendorCreate>) {
    await this.authz.assert(q, actor, 'VENDOR', 'CREATE', { orgUnitId: input.orgUnitId });
    await this.checkPeople(q, input.orgUnitId, input.ownerId);
    const dup = await q.one<{ vendorNo: string }>('SELECT vendor_no FROM vendor WHERE lower(name) = lower($1) OR similarity(name, $1) > 0.8 LIMIT 1', [input.name]);
    if (dup) throw conflict('duplicate_vendor', `A similar vendor already exists (${dup.vendorNo})`, { vendorNo: dup.vendorNo });
    const id = newId();
    const no = await this.ranges.next(q, 'VENDOR');
    await q.query(
      `INSERT INTO vendor (tenant_id, id, vendor_no, name, legal_name, country, website, org_unit_id, owner_id, annual_spend, ext, created_by, tier, tier_basis)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, 'low', '{"points": 0, "basis": []}')`,
      [q.tenantId, id, no, input.name, input.legalName ?? null, input.country, input.website ?? null, input.orgUnitId, input.ownerId, input.annualSpend ?? null, input.ext, actor],
    );
    await this.audit.record(q, { objectType: 'VENDOR', objectId: id, action: 'create', after: { vendorNo: no, ...input } });
    return this.get(q, actor, id);
  }

  async update(q: Tx, actor: string, id: string, version: number, input: z.infer<typeof vendorUpdate>) {
    const before = await this.get(q, actor, id);
    await this.authz.assert(q, actor, 'VENDOR', 'CHANGE', { orgUnitId: before.orgUnitId });
    if (input.orgUnitId) await this.authz.assert(q, actor, 'VENDOR', 'CHANGE', { orgUnitId: input.orgUnitId });
    await this.checkPeople(q, input.orgUnitId, input.ownerId);
    if (input.tierOverride && !input.tierOverrideReason) throw badRequest('validation_failed', 'A tier override needs a reason of at least 10 characters');
    const row = await q.one(
      `UPDATE vendor SET name = coalesce($3, name), legal_name = coalesce($4, legal_name), country = coalesce($5, country), website = coalesce($6, website),
              org_unit_id = coalesce($7, org_unit_id), owner_id = coalesce($8, owner_id), annual_spend = coalesce($9, annual_spend), ext = coalesce($10, ext),
              status = coalesce($11, status),
              tier_override = CASE WHEN $12::boolean THEN $13 ELSE tier_override END,
              tier_override_reason = CASE WHEN $12::boolean THEN $14 ELSE tier_override_reason END,
              version = version + 1, updated_at = now()
        WHERE id = $1 AND version = $2 RETURNING id`,
      [id, version, input.name ?? null, input.legalName ?? null, input.country ?? null, input.website ?? null, input.orgUnitId ?? null, input.ownerId ?? null,
        input.annualSpend ?? null, input.ext ?? null, input.status ?? null, input.tierOverride !== undefined, input.tierOverride ?? null, input.tierOverride ? input.tierOverrideReason : null],
    );
    if (!row) throw preconditionFailed();
    if (input.annualSpend !== undefined) await this.retier(q, id);
    const after = await this.get(q, actor, id);
    await this.audit.record(q, { objectType: 'VENDOR', objectId: id, action: 'update', before: { ...before }, after: { ...after } });
    return after;
  }

  /** Recomputes the inherent tier from the vendor's active services (TPR-01). */
  async retier(q: Tx, vendorId: string) {
    const services = await q.query<ServiceFacts>(
      'SELECT data_access, material_outsourcing, it_service, cloud, data_location, substitutability, customer_facing FROM vendor_service WHERE vendor_id = $1 AND active',
      [vendorId],
    );
    const v = (await q.one<{ annualSpend: string | null }>('SELECT annual_spend FROM vendor WHERE id = $1', [vendorId]))!;
    // A service that a critical business process depends on raises the tier.
    const critical = await q.one(
      `SELECT 1 FROM process_dependency d JOIN business_process p ON p.tenant_id = d.tenant_id AND p.id = d.process_id
         JOIN vendor_service s ON s.tenant_id = d.tenant_id AND s.id = d.depends_id
        WHERE d.depends_type = 'vendor_service' AND s.vendor_id = $1 AND s.active AND p.criticality = 'critical' AND p.status = 'active' LIMIT 1`,
      [vendorId],
    );
    const t = tierVendor(services, { annualSpend: v.annualSpend === null ? null : Number(v.annualSpend), supportsCriticalProcess: !!critical });
    await q.query('UPDATE vendor SET tier = $2, tier_basis = $3, updated_at = now() WHERE id = $1', [vendorId, t.tier, { points: t.points, basis: t.basis }]);
    return t;
  }

  async addService(q: Tx, actor: string, vendorId: string, input: z.infer<typeof serviceInput>) {
    const v = await this.get(q, actor, vendorId);
    await this.authz.assert(q, actor, 'VENDOR', 'CHANGE', { orgUnitId: v.orgUnitId });
    const id = newId();
    await q.query(
      `INSERT INTO vendor_service (tenant_id, id, vendor_id, name, description, data_access, material_outsourcing, it_service, cloud, data_location, substitutability, customer_facing, active)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)`,
      [q.tenantId, id, vendorId, input.name, input.description ?? null, input.dataAccess, input.materialOutsourcing, input.itService, input.cloud, input.dataLocation, input.substitutability, input.customerFacing, input.active],
    );
    await this.audit.record(q, { objectType: 'VENDOR', objectId: vendorId, action: 'update', before: null, after: { service: input.name, ...input } });
    const tierResult = await this.retier(q, vendorId);
    return { serviceId: id, tier: tierResult };
  }

  async updateService(q: Tx, actor: string, vendorId: string, serviceId: string, input: Partial<z.infer<typeof serviceInput>>) {
    const v = await this.get(q, actor, vendorId);
    await this.authz.assert(q, actor, 'VENDOR', 'CHANGE', { orgUnitId: v.orgUnitId });
    const before = await q.one('SELECT * FROM vendor_service WHERE id = $1 AND vendor_id = $2', [serviceId, vendorId]);
    if (!before) throw notFound('Vendor service');
    const map: [string, unknown][] = [['name', input.name], ['description', input.description], ['data_access', input.dataAccess], ['material_outsourcing', input.materialOutsourcing], ['it_service', input.itService], ['cloud', input.cloud], ['data_location', input.dataLocation], ['substitutability', input.substitutability], ['customer_facing', input.customerFacing], ['active', input.active]];
    const sets = map.filter(([, val]) => val !== undefined);
    if (sets.length) {
      await q.query(`UPDATE vendor_service SET ${sets.map(([c], i) => `${c} = $${i + 3}`).join(', ')} WHERE id = $1 AND vendor_id = $2`, [serviceId, vendorId, ...sets.map(([, val]) => val)]);
    }
    await this.audit.record(q, { objectType: 'VENDOR', objectId: vendorId, action: 'update', before: { service: before }, after: { service: { ...before, ...input } } });
    return { tier: await this.retier(q, vendorId) };
  }

  async linkRisk(q: Tx, actor: string, vendorId: string, riskId: string, link: boolean) {
    const v = await this.get(q, actor, vendorId);
    await this.authz.assert(q, actor, 'VENDOR', 'CHANGE', { orgUnitId: v.orgUnitId });
    if (!(await q.one('SELECT 1 FROM risk WHERE id = $1', [riskId]))) throw notFound('Risk');
    if (link) await q.query('INSERT INTO vendor_risk (tenant_id, vendor_id, risk_id) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING', [q.tenantId, vendorId, riskId]);
    else await q.query('DELETE FROM vendor_risk WHERE vendor_id = $1 AND risk_id = $2', [vendorId, riskId]);
    await this.audit.record(q, { objectType: 'VENDOR', objectId: vendorId, action: 'update', before: null, after: { [link ? 'riskLinked' : 'riskUnlinked']: riskId } });
    return { linked: link };
  }

  /** Called when an assessment completes: records the residual rating and the next review date. */
  async recordAssessment(q: Tx, vendorId: string, residual: Tier) {
    const v = (await q.one<{ effectiveTier: Tier }>('SELECT coalesce(tier_override, tier) AS effective_tier FROM vendor WHERE id = $1', [vendorId]))!;
    await q.query(
      `UPDATE vendor SET residual_rating = $2, last_assessed_on = current_date, next_review_on = (current_date + make_interval(months => $3))::date, version = version + 1, updated_at = now() WHERE id = $1`,
      [vendorId, residual, REVIEW_MONTHS[v.effectiveTier ?? 'low']],
    );
  }

  // ---------- contracts (TPR-05) ----------

  async createContract(q: Tx, actor: string, vendorId: string, input: z.infer<typeof contractInput>) {
    const v = await this.get(q, actor, vendorId);
    await this.authz.assert(q, actor, 'VENDOR', 'CHANGE', { orgUnitId: v.orgUnitId });
    if (input.serviceIds.length) {
      const n = (await q.one<{ n: number }>('SELECT count(*)::int AS n FROM vendor_service WHERE vendor_id = $1 AND id = ANY($2::uuid[])', [vendorId, input.serviceIds]))!.n;
      if (n !== input.serviceIds.length) throw badRequest('invalid_service', 'Every service must belong to this vendor');
    }
    const id = newId();
    const no = await this.ranges.next(q, 'CONTRACT');
    await q.query(
      `INSERT INTO vendor_contract (tenant_id, id, contract_no, vendor_id, title, service_ids, start_date, end_date, renewal_notice_days, termination_notice_days, annual_value, currency,
         slas, audit_rights, regulator_access, data_localisation, subcontracting_needs_approval, breach_notice_hours, exit_plan, exit_plan_tested_on, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21)`,
      [q.tenantId, id, no, vendorId, input.title, input.serviceIds, input.startDate, input.endDate ?? null, input.renewalNoticeDays, input.terminationNoticeDays ?? null, input.annualValue ?? null, input.currency,
        JSON.stringify(input.slas), input.auditRights, input.regulatorAccess, input.dataLocalisation, input.subcontractingNeedsApproval, input.breachNoticeHours ?? null, input.exitPlan ?? null, input.exitPlanTestedOn ?? null, actor],
    );
    await this.audit.record(q, { objectType: 'CONTRACT', objectId: id, action: 'create', after: { contractNo: no, vendorId, ...input } });
    return this.contract(q, actor, id);
  }

  async contract(q: Tx, actor: string, id: string) {
    const c = await q.one<{ vendorId: string; version: number; subcontractingNeedsApproval: boolean } & Record<string, unknown>>(
      `SELECT id, contract_no, vendor_id, title, service_ids, start_date::text, end_date::text, renewal_notice_days, termination_notice_days, annual_value, currency, slas,
              audit_rights, regulator_access, data_localisation, subcontracting_needs_approval, breach_notice_hours, exit_plan, exit_plan_tested_on::text, status, version
         FROM vendor_contract WHERE id = $1`,
      [id],
    );
    if (!c) throw notFound('Contract');
    await this.get(q, actor, c.vendorId);
    const subcontractors = await q.query('SELECT id, name, service, country, status, decided_by, decided_at FROM vendor_subcontractor WHERE contract_id = $1 ORDER BY created_at', [id]);
    return { ...c, subcontractors, gaps: contractGaps(c as never) };
  }

  async updateContract(q: Tx, actor: string, id: string, version: number, input: z.infer<typeof contractUpdate>) {
    const before = await this.contract(q, actor, id);
    const v = await this.get(q, actor, before.vendorId);
    await this.authz.assert(q, actor, 'VENDOR', 'CHANGE', { orgUnitId: v.orgUnitId });
    const map: [string, unknown][] = [['title', input.title], ['end_date', input.endDate], ['renewal_notice_days', input.renewalNoticeDays], ['slas', input.slas && JSON.stringify(input.slas)], ['audit_rights', input.auditRights], ['regulator_access', input.regulatorAccess], ['data_localisation', input.dataLocalisation], ['subcontracting_needs_approval', input.subcontractingNeedsApproval], ['breach_notice_hours', input.breachNoticeHours], ['exit_plan', input.exitPlan], ['exit_plan_tested_on', input.exitPlanTestedOn], ['status', input.status]];
    const sets = map.filter(([, val]) => val !== undefined);
    const row = await q.one(
      `UPDATE vendor_contract SET ${[...sets.map(([c], i) => `${c} = $${i + 3}`), 'version = version + 1', 'updated_at = now()', ...(input.endDate !== undefined ? ['renewal_alerted_on = NULL'] : [])].join(', ')}
        WHERE id = $1 AND version = $2 RETURNING id`,
      [id, version, ...sets.map(([, val]) => val)],
    );
    if (!row) throw preconditionFailed();
    const after = await this.contract(q, actor, id);
    await this.audit.record(q, { objectType: 'CONTRACT', objectId: id, action: 'update', before: { ...before }, after: { ...after } });
    return after;
  }

  async proposeSubcontractor(q: Tx, actor: string, contractId: string, input: z.infer<typeof subcontractorInput>) {
    const c = await this.contract(q, actor, contractId);
    const v = await this.get(q, actor, c.vendorId);
    await this.authz.assert(q, actor, 'VENDOR', 'CHANGE', { orgUnitId: v.orgUnitId });
    const id = newId();
    // Without an approval clause the subcontractor is recorded as approved; with one, someone else decides.
    const status = c.subcontractingNeedsApproval ? 'proposed' : 'approved';
    await q.query('INSERT INTO vendor_subcontractor (tenant_id, id, contract_id, name, service, country, status, decided_by, decided_at) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)', [
      q.tenantId, id, contractId, input.name, input.service, input.country, status, status === 'approved' ? actor : null, status === 'approved' ? new Date() : null,
    ]);
    await this.audit.record(q, { objectType: 'CONTRACT', objectId: contractId, action: 'update', before: null, after: { subcontractor: input.name, status, proposedBy: actor } });
    return this.contract(q, actor, contractId);
  }

  async decideSubcontractor(q: Tx, actor: string, contractId: string, subId: string, decision: 'approved' | 'rejected' | 'removed') {
    const c = await this.contract(q, actor, contractId);
    const v = await this.get(q, actor, c.vendorId);
    await this.authz.assert(q, actor, 'VENDOR', 'CHANGE', { orgUnitId: v.orgUnitId });
    const s = await q.one<{ status: string }>('SELECT status FROM vendor_subcontractor WHERE id = $1 AND contract_id = $2', [subId, contractId]);
    if (!s) throw notFound('Subcontractor');
    if (decision !== 'removed') {
      if (s.status !== 'proposed') throw conflict('invalid_status', `This subcontractor is already ${s.status}`);
      const proposer = await q.one<{ actorId: string }>(
        "SELECT l.actor_id FROM change_log l JOIN change_log_item i ON i.tenant_id = l.tenant_id AND i.change_log_id = l.id WHERE l.object_type = 'CONTRACT' AND l.object_id = $1 AND i.field_name = 'subcontractor' ORDER BY l.seq DESC LIMIT 1",
        [contractId],
      );
      assertDifferentActors(actor, proposer?.actorId ?? '', 'the person who proposed a subcontractor cannot approve it');
    }
    await q.query('UPDATE vendor_subcontractor SET status = $3, decided_by = $4, decided_at = now() WHERE id = $1 AND contract_id = $2', [subId, contractId, decision, actor]);
    await this.audit.record(q, { objectType: 'CONTRACT', objectId: contractId, action: 'update', before: { subcontractorStatus: s.status }, after: { subcontractorStatus: decision } });
    return this.contract(q, actor, contractId);
  }

  // ---------- outsourcing register (TPR-06) ----------

  /**
   * One row per material outsourcing service, with the contract terms the RBI Managing Risks in
   * Outsourcing Directions, 2025 ask boards to review half-yearly.
   */
  async outsourcingRegister(q: Tx, user: string) {
    return q.query<Record<string, unknown>>(
      `SELECT v.vendor_no, v.name AS vendor, v.country, s.name AS service, s.it_service, s.cloud, s.data_access, s.data_location,
              coalesce(v.tier_override, v.tier) AS tier, v.residual_rating, v.last_assessed_on::text, v.next_review_on::text,
              c.contract_no, c.start_date::text, c.end_date::text, c.audit_rights, c.regulator_access, c.data_localisation, c.subcontracting_needs_approval,
              c.breach_notice_hours, (c.exit_plan IS NOT NULL AND length(c.exit_plan) > 0) AS exit_plan, c.exit_plan_tested_on::text,
              (SELECT string_agg(sc.name || ' (' || sc.country || ')', '; ' ORDER BY sc.name) FROM vendor_subcontractor sc WHERE sc.contract_id = c.id AND sc.status = 'approved') AS subcontractors
         FROM vendor_service s
         JOIN vendor v ON v.tenant_id = s.tenant_id AND v.id = s.vendor_id
         LEFT JOIN LATERAL (SELECT * FROM vendor_contract c WHERE c.vendor_id = v.id AND s.id = ANY(c.service_ids) AND c.status = 'active' ORDER BY c.start_date DESC LIMIT 1) c ON true
        WHERE s.material_outsourcing AND s.active AND v.status IN ('active', 'offboarding') AND ${coversOrg('VENDOR', 'DISPLAY', 'v.org_unit_id', '$1')}
        ORDER BY v.name, s.name`,
      [user],
    );
  }

  async outsourcingRegisterXlsx(q: Tx, user: string) {
    const rows = await this.outsourcingRegister(q, user);
    const yn = (b: unknown) => (b === null || b === undefined ? 'No contract' : b ? 'Yes' : 'No');
    return toXlsx(rows, [
      { header: 'Vendor no', value: (r) => r.vendorNo as string },
      { header: 'Service provider', value: (r) => r.vendor as string, width: 28 },
      { header: 'Country', value: (r) => r.country as string, width: 8 },
      { header: 'Service', value: (r) => r.service as string, width: 30 },
      { header: 'IT service', value: (r) => (r.itService ? 'Yes' : 'No'), width: 10 },
      { header: 'Cloud', value: (r) => (r.cloud ? 'Yes' : 'No'), width: 8 },
      { header: 'Data accessed', value: (r) => r.dataAccess as string },
      { header: 'Data location', value: (r) => r.dataLocation as string, width: 10 },
      { header: 'Tier', value: (r) => r.tier as string, width: 10 },
      { header: 'Residual rating', value: (r) => r.residualRating as string },
      { header: 'Last assessed', value: (r) => r.lastAssessedOn as string },
      { header: 'Next review', value: (r) => r.nextReviewOn as string },
      { header: 'Contract', value: (r) => r.contractNo as string },
      { header: 'Start', value: (r) => r.startDate as string },
      { header: 'End', value: (r) => r.endDate as string },
      { header: 'Audit rights', value: (r) => yn(r.auditRights) },
      { header: 'RBI inspection rights', value: (r) => yn(r.regulatorAccess) },
      { header: 'Data stored in India', value: (r) => yn(r.dataLocalisation) },
      { header: 'Sub-contracting needs approval', value: (r) => yn(r.subcontractingNeedsApproval) },
      { header: 'Approved sub-contractors', value: (r) => r.subcontractors as string, width: 30 },
      { header: 'Breach notice (hours)', value: (r) => r.breachNoticeHours as number },
      { header: 'Exit plan', value: (r) => yn(r.exitPlan) },
      { header: 'Exit plan tested', value: (r) => r.exitPlanTestedOn as string },
    ], 'Outsourcing register');
  }

  // ---------- reminders ----------

  /** Contracts entering their renewal notice window, and vendors due for reassessment, once each. */
  async remind(q: Tx, notify: (users: string[], template: string, payload: Record<string, unknown>) => Promise<void>) {
    const due = await q.query<{ id: string; contractNo: string; vendorId: string; vendorName: string; ownerId: string; endDate: string }>(
      `UPDATE vendor_contract c SET renewal_alerted_on = current_date FROM vendor v
        WHERE v.tenant_id = c.tenant_id AND v.id = c.vendor_id AND c.status = 'active' AND c.end_date IS NOT NULL AND c.renewal_alerted_on IS NULL
          AND c.end_date - c.renewal_notice_days <= current_date
        RETURNING c.id, c.contract_no, c.vendor_id, v.name AS vendor_name, v.owner_id, c.end_date::text`,
    );
    for (const c of due) await notify([c.ownerId], 'vendor.contract_renewal', { contractNo: c.contractNo, vendorId: c.vendorId, vendorName: c.vendorName, endDate: c.endDate });
    const reviews = await q.query<{ id: string; vendorNo: string; name: string; ownerId: string; tier: string; dueOn: string }>(
      `SELECT v.id, v.vendor_no, v.name, v.owner_id, coalesce(v.tier_override, v.tier) AS tier, coalesce(v.next_review_on, v.created_at::date + 30)::text AS due_on FROM vendor v
        -- A vendor never assessed is due 30 days after it was recorded.
        WHERE v.status = 'active' AND coalesce(v.next_review_on, v.created_at::date + 30) < current_date
          AND NOT EXISTS (SELECT 1 FROM vendor_assessment a WHERE a.vendor_id = v.id AND a.status IN ('draft', 'sent', 'submitted', 'in_review'))
          AND NOT EXISTS (SELECT 1 FROM notification n WHERE n.template_code = 'vendor.review_due' AND n.payload->>'vendorId' = v.id::text AND n.created_at > now() - interval '30 days')`,
    );
    for (const r of reviews) await notify([r.ownerId], 'vendor.review_due', { vendorId: r.id, vendorNo: r.vendorNo, vendorName: r.name, tier: r.tier, dueOn: r.dueOn });
    return { renewals: due.length, reviews: reviews.length };
  }
}

/** What a contract is missing against the outsourcing directions, so gaps are visible before an audit. */
export function contractGaps(c: { auditRights: boolean; regulatorAccess: boolean; dataLocalisation: boolean; exitPlan: string | null; breachNoticeHours: number | null }) {
  const gaps: string[] = [];
  if (!c.auditRights) gaps.push('No audit rights');
  if (!c.regulatorAccess) gaps.push('No regulator inspection rights');
  if (!c.dataLocalisation) gaps.push('No data localisation clause');
  if (!c.exitPlan) gaps.push('No exit plan');
  if (!c.breachNoticeHours) gaps.push('No breach notice period');
  else if (c.breachNoticeHours > 6) gaps.push(`Breach notice of ${c.breachNoticeHours} hours is longer than the 6-hour regulator clock`);
  return gaps;
}
