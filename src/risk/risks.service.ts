import { Injectable } from '@nestjs/common';
import { z } from 'zod';
import { AuditService } from '../audit/audit.service.js';
import { badRequest, conflict, forbidden, notFound, preconditionFailed } from '../common/errors.js';
import { newId } from '../common/ids.js';
import type { Tx } from '../database/db.service.js';
import { CustomFieldService, NumberRangeService } from '../customizing/customizing.js';
import { AuthzService, coversOrg } from '../iam/authz.service.js';
import { WorkflowService } from '../workflow/workflow.service.js';
import { TaxonomyService } from './taxonomy.js';

const driver = z.object({ driverCategoryId: z.string().uuid().nullable().default(null), description: z.string().trim().min(1).max(1000) });
const impact = z.object({ impactCategoryId: z.string().uuid().nullable().default(null), description: z.string().trim().min(1).max(1000) });
export const riskCreate = z.object({
  title: z.string().trim().min(3).max(300),
  description: z.string().max(8000).optional(),
  orgUnitId: z.string().uuid(),
  categoryId: z.string().uuid(),
  ownerId: z.string().uuid(),
  templateId: z.string().uuid().optional(),
  drivers: z.array(driver).max(50).default([]),
  impacts: z.array(impact).max(50).default([]),
  objectiveIds: z.array(z.string().uuid()).max(50).default([]),
  ext: z.record(z.string(), z.unknown()).default({}),
});
export const riskUpdate = z.object({
  title: z.string().trim().min(3).max(300).optional(),
  description: z.string().max(8000).nullable().optional(),
  orgUnitId: z.string().uuid().optional(),
  categoryId: z.string().uuid().optional(),
  ownerId: z.string().uuid().optional(),
  drivers: z.array(driver).max(50).optional(),
  impacts: z.array(impact).max(50).optional(),
  objectiveIds: z.array(z.string().uuid()).max(50).optional(),
  ext: z.record(z.string(), z.unknown()).optional(),
});
export const riskListQuery = z.object({
  status: z.enum(['draft', 'in_review', 'active', 'retired']).optional(),
  categoryId: z.string().uuid().optional(),
  orgUnitId: z.string().uuid().optional(),
  ownerId: z.string().uuid().optional(),
  band: z.string().regex(/^[A-Z][A-Z_]{1,19}$/).optional(),
  q: z.string().trim().max(200).optional(),
  sort: z.enum(['riskNo', 'title', 'residualScore', 'updatedAt']).default('riskNo'),
  order: z.enum(['asc', 'desc']).default('asc'),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  cursor: z.string().regex(/^\d{1,7}$/).optional(),
});
export const bulkUpdate = z.object({
  ids: z.array(z.string().uuid()).min(1).max(200),
  changes: z.object({ ownerId: z.string().uuid().optional(), categoryId: z.string().uuid().optional() }).refine((c) => c.ownerId || c.categoryId, 'Give at least one change'),
});

export interface Risk {
  id: string;
  riskNo: string;
  title: string;
  description: string | null;
  orgUnitId: string;
  categoryId: string;
  ownerId: string;
  templateId: string | null;
  status: string;
  treatment: string | null;
  ext: Record<string, unknown>;
  version: number;
}
const COLS = 'r.id, r.risk_no, r.title, r.description, r.org_unit_id, r.category_id, r.owner_id, r.template_id, r.status, r.treatment, r.ext, r.version, r.updated_at';

export const RISK_WORKFLOW = 'RISK';
type RefFields = Partial<Pick<z.infer<typeof riskCreate>, 'ownerId' | 'categoryId' | 'orgUnitId' | 'templateId' | 'objectiveIds' | 'drivers' | 'impacts'>>;

@Injectable()
export class RiskService {
  constructor(
    private readonly audit: AuditService,
    private readonly authz: AuthzService,
    private readonly ranges: NumberRangeService,
    private readonly fields: CustomFieldService,
    private readonly taxonomy: TaxonomyService,
    private readonly workflow: WorkflowService,
  ) {}

  /** Users see risks they own, plus risks in org units where they hold RISK/DISPLAY. */
  static visible(userParam: string) {
    return `(r.owner_id = ${userParam} OR ${coversOrg('RISK', 'DISPLAY', 'r.org_unit_id', userParam)})`;
  }

  /** A risk the user may see, or a 404, so other units' risks are not even confirmed to exist. */
  async get(q: Tx, user: string, id: string): Promise<Risk> {
    const r = await q.one<Risk>(`SELECT ${COLS} FROM risk r WHERE r.id = $1 AND ${RiskService.visible('$2')}`, [id, user]);
    if (!r) throw notFound('Risk');
    return r;
  }

  async assertCanChange(q: Tx, user: string, risk: Pick<Risk, 'ownerId' | 'orgUnitId'>): Promise<void> {
    if (risk.ownerId === user && (await this.authz.has(q, user, 'RISK', 'CHANGE'))) return;
    await this.authz.assert(q, user, 'RISK', 'CHANGE', { orgUnitId: risk.orgUnitId });
  }

  async create(q: Tx, actor: string, input: z.infer<typeof riskCreate>) {
    await this.authz.assert(q, actor, 'RISK', 'CREATE', { orgUnitId: input.orgUnitId });
    await this.checkRefs(q, input);
    await this.fields.assertValid(q, 'RISK', input.ext);
    const id = newId();
    const riskNo = await this.ranges.next(q, 'RISK');
    await q.query(
      `INSERT INTO risk (tenant_id, id, risk_no, title, description, org_unit_id, category_id, owner_id, template_id, ext, created_by, updated_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $11)`,
      [q.tenantId, id, riskNo, input.title, input.description ?? null, input.orgUnitId, input.categoryId, input.ownerId, input.templateId ?? null, input.ext, actor],
    );
    await this.replaceChildren(q, id, input);
    const risk = await this.snapshot(q, id);
    await this.audit.record(q, { objectType: 'RISK', objectId: id, action: 'create', after: risk });
    const possibleDuplicates = (await this.duplicates(q, actor, input.title)).filter((d) => d.id !== id);
    return { ...(await this.get(q, actor, id)), possibleDuplicates };
  }

  async update(q: Tx, actor: string, id: string, version: number, input: z.infer<typeof riskUpdate>) {
    const cur = await this.get(q, actor, id);
    await this.assertCanChange(q, actor, cur);
    if (cur.status === 'retired') throw conflict('risk_retired', 'A retired risk cannot be changed');
    if (input.orgUnitId && input.orgUnitId !== cur.orgUnitId) await this.authz.assert(q, actor, 'RISK', 'CREATE', { orgUnitId: input.orgUnitId });
    await this.checkRefs(q, input);
    if (input.ext) await this.fields.assertValid(q, 'RISK', input.ext);
    const before = await this.snapshot(q, id);
    const ok = await q.one(
      `UPDATE risk SET title = coalesce($3, title), description = CASE WHEN $4 THEN $5 ELSE description END,
              org_unit_id = coalesce($6, org_unit_id), category_id = coalesce($7, category_id), owner_id = coalesce($8, owner_id),
              ext = coalesce($9, ext), version = version + 1, updated_at = now(), updated_by = $10
        WHERE id = $1 AND version = $2 RETURNING id`,
      [id, version, input.title ?? null, input.description !== undefined, input.description ?? null, input.orgUnitId ?? null, input.categoryId ?? null, input.ownerId ?? null, input.ext ?? null, actor],
    );
    if (!ok) throw preconditionFailed();
    await this.replaceChildren(q, id, input);
    await this.audit.record(q, { objectType: 'RISK', objectId: id, action: 'update', before, after: await this.snapshot(q, id) });
    return this.get(q, actor, id);
  }

  /** Sends a draft risk to the risk managers covering its org unit for approval. */
  async submit(q: Tx, actor: string, id: string) {
    const risk = await this.get(q, actor, id);
    await this.assertCanChange(q, actor, risk);
    if (risk.status !== 'draft') throw conflict('invalid_status', `Only draft risks can be submitted (this one is ${risk.status})`);
    const open = await this.workflow.openFor(q, RISK_WORKFLOW, id);
    const inst = open ?? (await this.workflow.start(q, actor, { objectType: RISK_WORKFLOW, objectId: id, orgUnitId: risk.orgUnitId }));
    if (inst.startedBy !== actor) throw forbidden('Only the person who started this approval can resubmit it');
    return this.workflow.act(q, actor, inst.id, 'submit');
  }

  async retire(q: Tx, actor: string, id: string, reason: string) {
    const risk = await this.get(q, actor, id);
    await this.authz.assert(q, actor, 'RISK', 'RETIRE', { orgUnitId: risk.orgUnitId });
    if (risk.status !== 'active') throw conflict('invalid_status', 'Only active risks can be retired');
    await q.query("UPDATE risk SET status = 'retired', version = version + 1, updated_at = now(), updated_by = $2 WHERE id = $1", [id, actor]);
    await this.audit.record(q, { objectType: 'RISK', objectId: id, action: 'update', before: { status: 'active' }, after: { status: 'retired', retireReason: reason } });
    return this.get(q, actor, id);
  }

  /** Workflow hook: keeps risk.status in step with its approval workflow. */
  async setStatusFromWorkflow(q: Tx, id: string, status: 'draft' | 'in_review' | 'active') {
    const before = await q.one<{ status: string }>('SELECT status FROM risk WHERE id = $1', [id]);
    if (!before || before.status === status) return;
    await q.query('UPDATE risk SET status = $2, version = version + 1, updated_at = now() WHERE id = $1', [id, status]);
    await this.audit.record(q, { objectType: 'RISK', objectId: id, action: 'update', before, after: { status } });
  }

  async list(q: Tx, user: string, f: z.infer<typeof riskListQuery>) {
    const params: unknown[] = [user];
    const where = [RiskService.visible('$1')];
    const add = (sql: string, v: unknown) => {
      params.push(v);
      where.push(sql.replaceAll('?', `$${params.length}`));
    };
    if (f.status) add('r.status = ?', f.status);
    if (f.ownerId) add('r.owner_id = ?', f.ownerId);
    if (f.categoryId) add('r.category_id = ANY(?::uuid[])', await this.taxonomy.descendants(q, f.categoryId));
    if (f.orgUnitId) add("ou.path LIKE (SELECT path FROM org_unit WHERE id = ?) || '%'", f.orgUnitId);
    if (f.band) add('res.band_code = ?', f.band);
    if (f.q) add("(r.title ILIKE '%' || ? || '%' OR r.risk_no ILIKE ?)", f.q.replace(/[%_\\]/g, (c) => `\\${c}`));
    const sortCol = { riskNo: 'r.risk_no', title: 'r.title', residualScore: 'res.score', updatedAt: 'r.updated_at' }[f.sort];
    const dir = f.order === 'desc' ? 'DESC' : 'ASC';
    const offset = Number(f.cursor ?? 0);
    params.push(f.limit + 1, offset);
    const rows = await q.query<Risk & { residualScore: string | null }>(
      `SELECT ${COLS}, ou.name AS org_unit_name, c.code AS category_code,
              inh.score AS inherent_score, inh.band_code AS inherent_band, res.score AS residual_score, res.band_code AS residual_band
         FROM risk r
         JOIN org_unit ou ON ou.tenant_id = r.tenant_id AND ou.id = r.org_unit_id
         JOIN risk_category c ON c.tenant_id = r.tenant_id AND c.id = r.category_id
         LEFT JOIN v_risk_current_score inh ON inh.risk_id = r.id AND inh.score_type = 'inherent'
         LEFT JOIN v_risk_current_score res ON res.risk_id = r.id AND res.score_type = 'residual'
        WHERE ${where.join(' AND ')}
        ORDER BY ${sortCol} ${dir} NULLS LAST, r.id
        LIMIT $${params.length - 1} OFFSET $${params.length}`,
      params,
    );
    const items = rows.slice(0, f.limit);
    return { items, nextCursor: rows.length > f.limit ? String(offset + f.limit) : null };
  }

  /** Everything a risk detail screen needs, in one call. */
  async aggregate(q: Tx, user: string, id: string) {
    const risk = await this.get(q, user, id);
    const one = <T>(sql: string) => q.query<T>(sql, [id]);
    const drivers = await one('SELECT d.id, d.description, dc.code AS category FROM risk_driver d LEFT JOIN driver_category dc ON dc.tenant_id = d.tenant_id AND dc.id = d.driver_category_id WHERE d.risk_id = $1 ORDER BY d.id');
    const impacts = await one('SELECT i.id, i.description, ic.code AS category FROM risk_impact i LEFT JOIN impact_category ic ON ic.tenant_id = i.tenant_id AND ic.id = i.impact_category_id WHERE i.risk_id = $1 ORDER BY i.id');
    const objectives = await one('SELECT o.id, o.code, o.name FROM risk_objective ro JOIN objective o ON o.tenant_id = ro.tenant_id AND o.id = ro.objective_id WHERE ro.risk_id = $1 ORDER BY o.code');
    const currentScores = await one('SELECT score_type, score, band_code, exposure, currency, posted_at FROM v_risk_current_score WHERE risk_id = $1');
    const assessments = await one('SELECT id, kind, status, final_score, final_band, assessor_id, submitted_at, decided_at FROM assessment WHERE risk_id = $1 ORDER BY created_at DESC LIMIT 10');
    const actions = await one("SELECT id, action_no, title, owner_id, due_date, status, pct_done FROM action_plan WHERE parent_type = 'risk' AND parent_id = $1 ORDER BY due_date");
    const indicators = await one('SELECT i.id, i.code, i.name, i.kind, v.value AS last_value, v.status AS last_status, v.period_end AS last_period FROM indicator i LEFT JOIN LATERAL (SELECT value, status, period_end FROM indicator_value x WHERE x.tenant_id = i.tenant_id AND x.indicator_id = i.id ORDER BY period_end DESC LIMIT 1) v ON true WHERE i.risk_id = $1 ORDER BY i.code');
    const breaches = await one("SELECT id, appetite_id, score, band_code, detected_at FROM appetite_breach WHERE risk_id = $1 AND status = 'open'");
    const controls = await one("SELECT c.id, c.control_no, c.title, c.key_control, rc.design_rating FROM risk_control rc JOIN control c ON c.tenant_id = rc.tenant_id AND c.id = rc.control_id WHERE rc.risk_id = $1 AND c.status = 'active' ORDER BY c.control_no");
    const treatment = await q.one('SELECT id, decision, rationale, status, proposed_by, proposed_at FROM risk_treatment WHERE risk_id = $1 ORDER BY proposed_at DESC LIMIT 1', [id]);
    const workflow = await this.workflow.openFor(q, RISK_WORKFLOW, id);
    const history = (await this.audit.history(q, 'RISK', id)).slice(-20);
    return { risk, drivers, impacts, objectives, currentScores, assessments, actions, controls, indicators, openBreaches: breaches, treatment: treatment ?? null, workflow: workflow ?? null, history };
  }

  async bulkUpdate(q: Tx, actor: string, input: z.infer<typeof bulkUpdate>) {
    const updated: string[] = [];
    const failed: { id: string; reason: string }[] = [];
    if (input.changes.ownerId && !(await q.one("SELECT 1 FROM app_user WHERE id = $1 AND status = 'active'", [input.changes.ownerId]))) {
      throw badRequest('invalid_owner', 'The new owner does not exist or is inactive');
    }
    if (input.changes.categoryId && !(await q.one('SELECT 1 FROM risk_category WHERE id = $1 AND active', [input.changes.categoryId]))) {
      throw badRequest('invalid_category', 'The category does not exist or is inactive');
    }
    for (const id of [...new Set(input.ids)]) {
      try {
        const cur = await this.get(q, actor, id);
        await this.assertCanChange(q, actor, cur);
        if (cur.status === 'retired') throw conflict('risk_retired', 'retired');
        const before = await this.snapshot(q, id);
        await q.query(
          'UPDATE risk SET owner_id = coalesce($2, owner_id), category_id = coalesce($3, category_id), version = version + 1, updated_at = now(), updated_by = $4 WHERE id = $1',
          [id, input.changes.ownerId ?? null, input.changes.categoryId ?? null, actor],
        );
        await this.audit.record(q, { objectType: 'RISK', objectId: id, action: 'update', before, after: await this.snapshot(q, id) });
        updated.push(id);
      } catch (err) {
        failed.push({ id, reason: (err as { code?: string }).code ?? 'error' });
      }
    }
    return { updated, failed };
  }

  /** Risks with similar titles (trigram similarity), among those the user may see. */
  duplicates(q: Tx, user: string, title: string) {
    return q.query<{ id: string; riskNo: string; title: string; similarity: number }>(
      `SELECT r.id, r.risk_no, r.title, round(similarity(r.title, $2)::numeric, 2)::float AS similarity
         FROM risk r WHERE r.status <> 'retired' AND similarity(r.title, $2) >= 0.45 AND ${RiskService.visible('$1')}
        ORDER BY similarity DESC LIMIT 5`,
      [user, title],
    );
  }

  private async checkRefs(q: Tx, input: RefFields) {
    if (input.ownerId && !(await q.one("SELECT 1 FROM app_user WHERE id = $1 AND status = 'active'", [input.ownerId]))) {
      throw badRequest('invalid_owner', 'The owner does not exist or is inactive');
    }
    if (input.categoryId && !(await q.one('SELECT 1 FROM risk_category WHERE id = $1 AND active', [input.categoryId]))) {
      throw badRequest('invalid_category', 'The category does not exist or is inactive');
    }
    if (input.orgUnitId && !(await q.one('SELECT 1 FROM org_unit WHERE id = $1', [input.orgUnitId]))) throw badRequest('invalid_org_unit', 'The org unit does not exist');
    if (input.templateId && !(await q.one('SELECT 1 FROM risk_template WHERE id = $1 AND active', [input.templateId]))) throw badRequest('invalid_template', 'The template does not exist');
    for (const oid of input.objectiveIds ?? []) {
      if (!(await q.one("SELECT 1 FROM objective WHERE id = $1 AND status = 'active'", [oid]))) throw badRequest('invalid_objective', `Objective ${oid} does not exist`);
    }
  }

  private async replaceChildren(q: Tx, id: string, input: RefFields) {
    if (input.drivers) {
      await q.query('DELETE FROM risk_driver WHERE risk_id = $1', [id]);
      for (const d of input.drivers) {
        await q.query('INSERT INTO risk_driver (tenant_id, id, risk_id, driver_category_id, description) VALUES ($1, $2, $3, $4, $5)', [q.tenantId, newId(), id, d.driverCategoryId, d.description]);
      }
    }
    if (input.impacts) {
      await q.query('DELETE FROM risk_impact WHERE risk_id = $1', [id]);
      for (const i of input.impacts) {
        await q.query('INSERT INTO risk_impact (tenant_id, id, risk_id, impact_category_id, description) VALUES ($1, $2, $3, $4, $5)', [q.tenantId, newId(), id, i.impactCategoryId, i.description]);
      }
    }
    if (input.objectiveIds) {
      await q.query('DELETE FROM risk_objective WHERE risk_id = $1', [id]);
      for (const o of new Set(input.objectiveIds)) {
        await q.query('INSERT INTO risk_objective (tenant_id, risk_id, objective_id) VALUES ($1, $2, $3)', [q.tenantId, id, o]);
      }
    }
  }

  /** The risk plus its children as plain values, for change documents. */
  private async snapshot(q: Tx, id: string): Promise<Record<string, unknown>> {
    const r = await q.one<Record<string, unknown>>(`SELECT ${COLS} FROM risk r WHERE r.id = $1`, [id]);
    const drivers = await q.query<{ d: string }>("SELECT coalesce(driver_category_id::text, '') || ':' || description AS d FROM risk_driver WHERE risk_id = $1 ORDER BY 1", [id]);
    const impacts = await q.query<{ d: string }>("SELECT coalesce(impact_category_id::text, '') || ':' || description AS d FROM risk_impact WHERE risk_id = $1 ORDER BY 1", [id]);
    const objectives = await q.query<{ d: string }>('SELECT objective_id::text AS d FROM risk_objective WHERE risk_id = $1 ORDER BY 1', [id]);
    const { updatedAt: _u, ...rest } = r ?? {};
    return { ...rest, drivers: drivers.map((x) => x.d), impacts: impacts.map((x) => x.d), objectiveIds: objectives.map((x) => x.d) };
  }
}
