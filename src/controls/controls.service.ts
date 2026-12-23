import { Injectable } from '@nestjs/common';
import { z } from 'zod';
import { AuditService } from '../audit/audit.service.js';
import { badRequest, conflict, notFound, preconditionFailed } from '../common/errors.js';
import { newId } from '../common/ids.js';
import type { Tx } from '../database/db.service.js';
import { CustomFieldService, NumberRangeService } from '../customizing/customizing.js';
import { AuthzService, coversOrg } from '../iam/authz.service.js';
import { IssueService } from '../issues/issues.js';
import { NotificationService } from '../notifications/notifications.js';
import { RiskService } from '../risk/risks.service.js';
import { controlEffectiveness, Operating, Rating, riskControlRollup } from './effectiveness.js';

const frequency = z.enum(['event', 'daily', 'weekly', 'monthly', 'quarterly', 'annual', 'multiple_daily']);
export const controlCreate = z.object({
  title: z.string().trim().min(3).max(300),
  description: z.string().max(8000).optional(),
  type: z.enum(['preventive', 'detective', 'corrective']),
  nature: z.enum(['manual', 'automated', 'it_dependent_manual']),
  frequency,
  keyControl: z.boolean().default(false),
  ownerId: z.string().uuid(),
  orgUnitId: z.string().uuid(),
  ext: z.record(z.string(), z.unknown()).default({}),
});
export const controlUpdate = z.object({
  title: z.string().trim().min(3).max(300).optional(),
  description: z.string().max(8000).optional(),
  type: z.enum(['preventive', 'detective', 'corrective']).optional(),
  nature: z.enum(['manual', 'automated', 'it_dependent_manual']).optional(),
  frequency: frequency.optional(),
  keyControl: z.boolean().optional(),
  ownerId: z.string().uuid().optional(),
  status: z.enum(['active', 'retired']).optional(),
  ext: z.record(z.string(), z.unknown()).optional(),
});
export const controlListQuery = z.object({
  orgUnitId: z.string().uuid().optional(),
  ownerId: z.string().uuid().optional(),
  key: z.enum(['true', 'false']).optional(),
  status: z.enum(['draft', 'active', 'retired']).optional(),
  q: z.string().trim().max(200).optional(),
});
export const mappingInput = z.object({
  designRating: z.enum(['effective', 'partially_effective', 'ineffective', 'not_rated']).default('not_rated'),
  rationale: z.string().max(4000).optional(),
});
export const period = z.string().regex(/^\d{4}-(Q[1-4]|H[12]|M(0[1-9]|1[0-2])|FY)$/, 'Use a period like 2026-Q4, 2026-H2, 2026-M11 or 2026-FY');
export const attestInput = z.object({ period, result: z.enum(['operating', 'not_operating']), comment: z.string().max(4000).optional() });
export const attestationRequest = z.object({ period, scopeOrgId: z.string().uuid(), includeChildren: z.boolean().default(true) });

export interface Control { id: string; controlNo: string; title: string; orgUnitId: string; ownerId: string; keyControl: boolean; frequency: string; status: string; version: number }
const COLS = 'c.id, c.control_no, c.title, c.description, c.type, c.nature, c.frequency, c.key_control, c.owner_id, c.org_unit_id, c.status, c.ext, c.version';

/** SQL: latest operating evidence per control: a signed-off test, else the latest attestation. */
export const OPERATING_SQL = `
  coalesce(
    (SELECT t.result FROM control_test t WHERE t.tenant_id = c.tenant_id AND t.control_id = c.id AND t.status = 'signed_off' ORDER BY t.signed_off_at DESC LIMIT 1),
    (SELECT CASE a.result WHEN 'operating' THEN 'effective' ELSE 'ineffective' END FROM control_attestation a WHERE a.tenant_id = c.tenant_id AND a.control_id = c.id ORDER BY a.attested_at DESC LIMIT 1),
    'not_tested')`;

@Injectable()
export class ControlService {
  constructor(
    private readonly audit: AuditService,
    private readonly authz: AuthzService,
    private readonly ranges: NumberRangeService,
    private readonly fields: CustomFieldService,
    private readonly risks: RiskService,
    private readonly issues: IssueService,
    private readonly notifications: NotificationService,
  ) {}

  static visible(user: string) {
    return `(c.owner_id = ${user} OR ${coversOrg('CONTROL', 'DISPLAY', 'c.org_unit_id', user)})`;
  }

  async get(q: Tx, user: string, id: string): Promise<Control> {
    const c = await q.one<Control>(`SELECT ${COLS}, ${OPERATING_SQL} AS operating FROM control c WHERE c.id = $1 AND ${ControlService.visible('$2')}`, [id, user]);
    if (!c) throw notFound('Control');
    return c;
  }

  async create(q: Tx, actor: string, input: z.infer<typeof controlCreate>) {
    await this.authz.assert(q, actor, 'CONTROL', 'CREATE', { orgUnitId: input.orgUnitId });
    if (!(await q.one("SELECT 1 FROM app_user WHERE id = $1 AND status = 'active'", [input.ownerId]))) throw badRequest('invalid_owner', 'The owner does not exist or is inactive');
    await this.fields.assertValid(q, 'CONTROL', input.ext);
    const id = newId();
    const no = await this.ranges.next(q, 'CONTROL');
    await q.query(
      `INSERT INTO control (tenant_id, id, control_no, title, description, type, nature, frequency, key_control, owner_id, org_unit_id, ext, created_by, updated_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $13)`,
      [q.tenantId, id, no, input.title, input.description ?? null, input.type, input.nature, input.frequency, input.keyControl, input.ownerId, input.orgUnitId, input.ext, actor],
    );
    const row = await this.get(q, actor, id);
    await this.audit.record(q, { objectType: 'CONTROL', objectId: id, action: 'create', after: { ...row } });
    return row;
  }

  async update(q: Tx, actor: string, id: string, version: number, input: z.infer<typeof controlUpdate>) {
    const before = await this.get(q, actor, id);
    await this.authz.assert(q, actor, 'CONTROL', 'CHANGE', { orgUnitId: before.orgUnitId });
    if (input.ext) await this.fields.assertValid(q, 'CONTROL', input.ext);
    const row = await q.one(
      `UPDATE control SET title = coalesce($3, title), description = coalesce($4, description), type = coalesce($5, type), nature = coalesce($6, nature),
              frequency = coalesce($7, frequency), key_control = coalesce($8, key_control), owner_id = coalesce($9, owner_id), status = coalesce($10, status),
              ext = coalesce($11, ext), version = version + 1, updated_at = now(), updated_by = $12
        WHERE id = $1 AND version = $2 RETURNING id`,
      [id, version, input.title ?? null, input.description ?? null, input.type ?? null, input.nature ?? null, input.frequency ?? null, input.keyControl ?? null, input.ownerId ?? null, input.status ?? null, input.ext ?? null, actor],
    );
    if (!row) throw preconditionFailed();
    const after = await this.get(q, actor, id);
    await this.audit.record(q, { objectType: 'CONTROL', objectId: id, action: 'update', before: { ...before }, after: { ...after } });
    return after;
  }

  list(q: Tx, user: string, f: z.infer<typeof controlListQuery>) {
    return q.query(
      `SELECT ${COLS}, ${OPERATING_SQL} AS operating FROM control c
         JOIN org_unit ou ON ou.tenant_id = c.tenant_id AND ou.id = c.org_unit_id
        WHERE ${ControlService.visible('$1')}
          AND ($2::uuid IS NULL OR ou.path LIKE (SELECT path FROM org_unit WHERE id = $2) || '%')
          AND ($3::uuid IS NULL OR c.owner_id = $3) AND ($4::boolean IS NULL OR c.key_control = $4) AND ($5::text IS NULL OR c.status = $5)
          AND ($6::text IS NULL OR c.title ILIKE '%' || $6 || '%' OR c.control_no = $6)
        ORDER BY c.control_no LIMIT 1000`,
      [user, f.orgUnitId ?? null, f.ownerId ?? null, f.key === undefined ? null : f.key === 'true', f.status ?? null, f.q ?? null],
    );
  }

  /**
   * What a control is linked to: the risks it mitigates (only those the user can see), the
   * requirements it meets, and its attestations, newest first.
   */
  async links(q: Tx, user: string, id: string) {
    await this.get(q, user, id);
    const risks = await q.query(
      `SELECT r.id AS risk_id, r.risk_no, r.title, r.status, rc.design_rating, rc.rationale
         FROM risk_control rc JOIN risk r ON r.tenant_id = rc.tenant_id AND r.id = rc.risk_id
        WHERE rc.control_id = $1 AND ${RiskService.visible('$2')} ORDER BY r.risk_no`,
      [id, user],
    );
    const requirements = await q.query(
      `SELECT m.requirement_id, rq.ref, rq.title, f.id AS framework_id, f.code AS framework_code, f.name AS framework_name, m.coverage, m.rationale
         FROM control_requirement_map m JOIN requirement rq ON rq.id = m.requirement_id JOIN framework f ON f.id = rq.framework_id
        WHERE m.control_id = $1 ORDER BY f.code, rq.sort_order, rq.ref`,
      [id],
    );
    const attestations = await q.query(
      'SELECT id, period, result, comment, attested_by, attested_at FROM control_attestation WHERE control_id = $1 ORDER BY attested_at DESC LIMIT 24',
      [id],
    );
    return { controlId: id, risks, requirements, attestations };
  }

  /** Links a control to a risk with a design rating. Needs change rights on both sides. */
  async map(q: Tx, actor: string, riskId: string, controlId: string, input: z.infer<typeof mappingInput>) {
    const risk = await this.risks.get(q, actor, riskId);
    const control = await this.get(q, actor, controlId);
    await this.risks.assertCanChange(q, actor, risk);
    await this.authz.assert(q, actor, 'CONTROL', 'CHANGE', { orgUnitId: control.orgUnitId });
    const before = await q.one('SELECT design_rating, rationale FROM risk_control WHERE risk_id = $1 AND control_id = $2', [riskId, controlId]);
    await q.query(
      `INSERT INTO risk_control (tenant_id, risk_id, control_id, design_rating, rationale) VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (tenant_id, risk_id, control_id) DO UPDATE SET design_rating = EXCLUDED.design_rating, rationale = EXCLUDED.rationale, updated_at = now()`,
      [q.tenantId, riskId, controlId, input.designRating, input.rationale ?? null],
    );
    await this.audit.record(q, { objectType: 'RISK', objectId: riskId, action: 'update', before: { [`control:${control.controlNo}`]: before ?? null }, after: { [`control:${control.controlNo}`]: input } });
    return this.riskEffectiveness(q, actor, riskId);
  }

  async unmap(q: Tx, actor: string, riskId: string, controlId: string) {
    const risk = await this.risks.get(q, actor, riskId);
    await this.risks.assertCanChange(q, actor, risk);
    const r = await q.one('DELETE FROM risk_control WHERE risk_id = $1 AND control_id = $2 RETURNING design_rating', [riskId, controlId]);
    if (!r) throw notFound('Mapping');
    await this.audit.record(q, { objectType: 'RISK', objectId: riskId, action: 'update', before: { [`control:${controlId}`]: r }, after: { [`control:${controlId}`]: null } });
  }

  /** Controls on a risk with design, operating and overall effectiveness, plus the roll-up. */
  async riskEffectiveness(q: Tx, user: string, riskId: string) {
    await this.risks.get(q, user, riskId);
    const rows = await q.query<{ id: string; controlNo: string; title: string; keyControl: boolean; designRating: Rating; operating: Operating }>(
      `SELECT c.id, c.control_no, c.title, c.key_control, rc.design_rating, ${OPERATING_SQL} AS operating
         FROM risk_control rc JOIN control c ON c.tenant_id = rc.tenant_id AND c.id = rc.control_id
        WHERE rc.risk_id = $1 AND c.status = 'active' ORDER BY c.control_no`,
      [riskId],
    );
    const controls = rows.map((r) => ({ ...r, effectiveness: controlEffectiveness(r.designRating, r.operating) }));
    return { riskId, overall: riskControlRollup(controls), controls };
  }

  /** Risk-control matrix for an org subtree: one row per mapping. */
  matrix(q: Tx, user: string, orgUnitId?: string) {
    return q.query(
      `SELECT r.id AS risk_id, r.risk_no, r.title AS risk_title, c.id AS control_id, c.control_no, c.title AS control_title, c.key_control,
              rc.design_rating, ${OPERATING_SQL} AS operating
         FROM risk_control rc
         JOIN risk r ON r.tenant_id = rc.tenant_id AND r.id = rc.risk_id
         JOIN control c ON c.tenant_id = rc.tenant_id AND c.id = rc.control_id
         JOIN org_unit ou ON ou.tenant_id = r.tenant_id AND ou.id = r.org_unit_id
        WHERE ${RiskService.visible('$1')} AND ($2::uuid IS NULL OR ou.path LIKE (SELECT path FROM org_unit WHERE id = $2) || '%')
        ORDER BY r.risk_no, c.control_no`,
      [user, orgUnitId ?? null],
    );
  }

  /** Owner (or someone with ATTEST on the unit) confirms the control operated in a period; "not operating" raises an issue. */
  async attest(q: Tx, actor: string, id: string, input: z.infer<typeof attestInput>) {
    const c = await this.get(q, actor, id);
    if (c.ownerId === actor) await this.authz.assert(q, actor, 'CONTROL', 'ATTEST');
    else await this.authz.assert(q, actor, 'CONTROL', 'ATTEST', { orgUnitId: c.orgUnitId });
    if (c.status !== 'active') throw conflict('invalid_status', 'Only active controls can be attested');
    const aid = newId();
    try {
      await q.query('SAVEPOINT att');
      await q.query('INSERT INTO control_attestation (tenant_id, id, control_id, period, result, comment, attested_by) VALUES ($1, $2, $3, $4, $5, $6, $7)', [
        q.tenantId, aid, id, input.period, input.result, input.comment ?? null, actor,
      ]);
      await q.query('RELEASE SAVEPOINT att');
    } catch (e) {
      await q.query('ROLLBACK TO SAVEPOINT att');
      if ((e as { code?: string }).code === '23505') throw conflict('already_attested', `This control was already attested for ${input.period}`);
      throw e;
    }
    await this.audit.record(q, { objectType: 'CONTROL', objectId: id, action: 'update', before: null, after: { [`attestation:${input.period}`]: input.result, comment: input.comment ?? null } });
    let issue = null;
    if (input.result === 'not_operating') {
      issue = await this.issues.raise(q, {
        sourceType: 'attestation', sourceId: aid, title: `Control ${c.controlNo} did not operate in ${input.period}`,
        description: input.comment ?? undefined, severity: c.keyControl ? 'high' : 'medium', orgUnitId: c.orgUnitId, ownerId: c.ownerId,
      });
    }
    return { id: aid, controlId: id, ...input, issue };
  }

  /** Asks owners of active controls in scope to attest for a period (skips those already attested). */
  async requestAttestations(q: Tx, actor: string, input: z.infer<typeof attestationRequest>) {
    await this.authz.assert(q, actor, 'CONTROL_TEST', 'PLAN', { orgUnitId: input.scopeOrgId });
    const rows = await q.query<{ ownerId: string; id: string }>(
      `SELECT c.id, c.owner_id FROM control c JOIN org_unit ou ON ou.tenant_id = c.tenant_id AND ou.id = c.org_unit_id JOIN org_unit s ON s.tenant_id = c.tenant_id AND s.id = $1
        WHERE c.status = 'active' AND (ou.id = s.id OR ($2 AND ou.path LIKE s.path || '%'))
          AND NOT EXISTS (SELECT 1 FROM control_attestation a WHERE a.control_id = c.id AND a.period = $3)`,
      [input.scopeOrgId, input.includeChildren, input.period],
    );
    const owners = [...new Set(rows.map((r) => r.ownerId))];
    for (const o of owners) {
      await this.notifications.notify(q, [o], 'control.attestation_requested', { period: input.period, controlIds: rows.filter((r) => r.ownerId === o).map((r) => r.id) });
    }
    return { controls: rows.length, owners: owners.length };
  }
}
