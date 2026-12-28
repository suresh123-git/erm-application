import { Injectable } from '@nestjs/common';
import { z } from 'zod';
import { AuditService } from '../audit/audit.service.js';
import { badRequest, conflict, forbidden, notFound, preconditionFailed } from '../common/errors.js';
import { newId } from '../common/ids.js';
import { NumberRangeService } from '../customizing/customizing.js';
import { Tx } from '../database/db.service.js';
import { AuthzService, coversOrg } from '../iam/authz.service.js';
import { NotificationService } from '../notifications/notifications.js';
import { RiskService } from '../risk/risks.service.js';

const uuid = z.string().uuid();
const date = z.iso.date();
export const programCreate = z.object({ name: z.string().trim().min(3).max(200), description: z.string().max(4000).optional(), orgUnitId: uuid, managerId: uuid });
export const programUpdate = programCreate.partial().extend({ status: z.enum(['active', 'closed']).optional() });
export const projectCreate = z.object({
  name: z.string().trim().min(3).max(200),
  description: z.string().max(4000).optional(),
  programId: uuid.optional(),
  orgUnitId: uuid,
  managerId: uuid,
  sponsorId: uuid.optional(),
  phase: z.enum(['initiation', 'planning', 'execution', 'closure']).default('initiation'),
  startDate: date.optional(),
  endDate: date.optional(),
  budget: z.number().nonnegative().max(1e15).optional(),
  currency: z.string().regex(/^[A-Z]{3}$/).default('INR'),
  escalationScore: z.number().int().min(1).max(25).nullable().optional(),
  memberIds: z.array(uuid).max(200).default([]),
});
export const projectUpdate = projectCreate.omit({ memberIds: true }).partial().extend({
  status: z.enum(['active', 'on_hold', 'closed']).optional(),
  memberIds: z.array(uuid).max(200).optional(),
  // Closing with open risks: they are closed with this note.
  closeOpenRisks: z.boolean().optional(),
  closedNote: z.string().trim().min(10).max(2000).optional(),
});
export const projectRiskCreate = z.object({
  title: z.string().trim().min(3).max(300),
  description: z.string().max(4000).optional(),
  cause: z.string().max(2000).optional(),
  consequence: z.string().max(2000).optional(),
  categoryId: uuid.optional(),
  ownerId: uuid,
  likelihood: z.number().int().min(1).max(5),
  impact: z.number().int().min(1).max(5),
  proximityDate: date.optional(),
  response: z.enum(['avoid', 'reduce', 'transfer', 'accept']).optional(),
  responsePlan: z.string().max(4000).optional(),
});
export const projectRiskUpdate = projectRiskCreate.partial().extend({
  status: z.enum(['open', 'closed']).optional(),
  closedNote: z.string().trim().min(5).max(2000).optional(),
  categoryId: uuid.nullable().optional(),
});
export const escalateInput = z.object({ projectRiskIds: z.array(uuid).min(1).max(50), reason: z.string().trim().min(10).max(2000) });
export const escalationDecision = z.discriminatedUnion('decision', [
  z.object({ decision: z.literal('link'), enterpriseRiskId: uuid, comment: z.string().max(2000).optional() }),
  z.object({ decision: z.literal('create'), title: z.string().trim().min(3).max(300).optional(), categoryId: uuid.optional(), ownerId: uuid, comment: z.string().max(2000).optional() }),
  z.object({ decision: z.literal('reject'), comment: z.string().trim().min(10).max(2000) }),
]);

const PROJECT = `p.id, p.project_no, p.program_id, p.name, p.description, p.org_unit_id, p.manager_id, p.sponsor_id, p.phase, p.status, p.start_date::text, p.end_date::text,
  p.budget::float8 AS budget, p.currency, p.escalation_score, p.closed_note, p.version, p.created_at, p.updated_at`;
const PRISK = `r.id, r.risk_no, r.project_id, r.title, r.description, r.cause, r.consequence, r.category_id, r.owner_id, r.likelihood, r.impact, r.score,
  r.proximity_date::text, r.response, r.response_plan, r.status, r.closed_note, r.enterprise_risk_id, r.escalation_suppressed_below, r.version, r.created_at, r.updated_at`;
interface Project { id: string; projectNo: string; name: string; orgUnitId: string; managerId: string; sponsorId: string | null; status: string; escalationScore: number | null; version: number; programId: string | null }
interface PRisk { id: string; riskNo: string; projectId: string; title: string; description: string | null; categoryId: string | null; ownerId: string; score: number; status: string; enterpriseRiskId: string | null; escalationSuppressedBelow: number | null; version: number }

/** Score at which a project risk of this pattern across projects is worth an enterprise look. */
const SYSTEMIC_SCORE = 10;
const SYSTEMIC_PROJECTS = 3;

/**
 * Project and program risk (PRJ-01, PRJ-02). Projects keep their own risk registers on a simple 5 x 5
 * scale, run by the project manager and members. A project risk that reaches the escalation score
 * (tenant default 15, per project if set) is escalated automatically; anyone working on the project
 * can escalate manually, one risk or a pattern across several. The enterprise risk team then links
 * the escalation to an existing enterprise risk, creates a new one from it, or rejects it with a
 * reason (the threshold then fires again only if the score rises above the rejected score).
 */
@Injectable()
export class ProjectService {
  constructor(
    private readonly audit: AuditService,
    private readonly authz: AuthzService,
    private readonly ranges: NumberRangeService,
    private readonly notifications: NotificationService,
    private readonly risks: RiskService,
  ) {}

  // ---------- access ----------

  private async involved(q: Tx, user: string, p: Project) {
    return p.managerId === user || p.sponsorId === user || !!(await q.one('SELECT 1 FROM project_member WHERE project_id = $1 AND user_id = $2', [p.id, user]));
  }

  private async canView(q: Tx, user: string, p: Project) {
    return (await this.involved(q, user, p)) || (await this.authz.has(q, user, 'PROJECT', 'DISPLAY', { orgUnitId: p.orgUnitId })) || (await this.authz.has(q, user, 'PROJECT', 'ESCALATE', { orgUnitId: p.orgUnitId }));
  }

  private async canWork(q: Tx, user: string, p: Project) {
    return p.managerId === user || !!(await q.one('SELECT 1 FROM project_member WHERE project_id = $1 AND user_id = $2', [p.id, user])) || (await this.authz.has(q, user, 'PROJECT', 'CHANGE', { orgUnitId: p.orgUnitId }));
  }

  private async project(q: Tx, id: string, lock = false) {
    const p = await q.one<Project>(`SELECT ${PROJECT} FROM project p WHERE p.id = $1${lock ? ' FOR UPDATE' : ''}`, [id]);
    if (!p) throw notFound('Project');
    return p;
  }

  private async user(q: Tx, id: string, label: string) {
    if (!(await q.one("SELECT 1 FROM app_user WHERE id = $1 AND status = 'active'", [id]))) throw badRequest('invalid_reference', `${label} is not an active user`);
  }

  // ---------- programs ----------

  async createProgram(q: Tx, user: string, input: z.infer<typeof programCreate>) {
    await this.authz.assert(q, user, 'PROJECT', 'CHANGE', { orgUnitId: input.orgUnitId });
    await this.user(q, input.managerId, 'Program manager');
    const id = newId();
    const no = await this.ranges.next(q, 'PROGRAM');
    await q.query('INSERT INTO program (tenant_id, id, program_no, name, description, org_unit_id, manager_id, created_by) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)', [
      q.tenantId, id, no, input.name, input.description ?? null, input.orgUnitId, input.managerId, user,
    ]);
    await this.audit.record(q, { objectType: 'PROGRAM', objectId: id, action: 'create', after: { programNo: no, ...input } });
    return this.program(q, user, id);
  }

  async updateProgram(q: Tx, user: string, id: string, version: number, input: z.infer<typeof programUpdate>) {
    const cur = await q.one<{ orgUnitId: string; managerId: string; version: number }>('SELECT org_unit_id, manager_id, version FROM program WHERE id = $1 FOR UPDATE', [id]);
    if (!cur) throw notFound('Program');
    if (cur.managerId !== user) await this.authz.assert(q, user, 'PROJECT', 'CHANGE', { orgUnitId: cur.orgUnitId });
    if (input.orgUnitId) await this.authz.assert(q, user, 'PROJECT', 'CHANGE', { orgUnitId: input.orgUnitId });
    if (cur.version !== version) throw preconditionFailed();
    if (input.managerId) await this.user(q, input.managerId, 'Program manager');
    if (input.status === 'closed' && (await q.one("SELECT 1 FROM project WHERE program_id = $1 AND status <> 'closed'", [id]))) throw conflict('open_projects', 'Close the program\'s projects first');
    await q.query(
      `UPDATE program SET name = coalesce($2, name), description = coalesce($3, description), org_unit_id = coalesce($4, org_unit_id), manager_id = coalesce($5, manager_id),
              status = coalesce($6, status), version = version + 1, updated_at = now() WHERE id = $1`,
      [id, input.name ?? null, input.description ?? null, input.orgUnitId ?? null, input.managerId ?? null, input.status ?? null],
    );
    await this.audit.record(q, { objectType: 'PROGRAM', objectId: id, action: 'update', before: null, after: input });
    return this.program(q, user, id);
  }

  async program(q: Tx, user: string, id: string) {
    const g = await q.one<{ id: string; orgUnitId: string; managerId: string }>('SELECT id, program_no, name, description, org_unit_id, manager_id, status, version, created_at, updated_at FROM program WHERE id = $1', [id]);
    if (!g) throw notFound('Program');
    if (g.managerId !== user && !(await this.authz.has(q, user, 'PROJECT', 'DISPLAY', { orgUnitId: g.orgUnitId }))) throw forbidden('Missing permission PROJECT/DISPLAY');
    const projects = await q.query(`SELECT ${PROJECT}, (SELECT count(*)::int FROM project_risk r WHERE r.project_id = p.id AND r.status = 'open') AS open_risks FROM project p WHERE p.program_id = $1 ORDER BY p.project_no`, [id]);
    return { ...g, projects };
  }

  listPrograms(q: Tx, user: string) {
    return q.query(`SELECT g.id, g.program_no, g.name, g.org_unit_id, g.manager_id, g.status FROM program g WHERE g.manager_id = $1 OR ${coversOrg('PROJECT', 'DISPLAY', 'g.org_unit_id', '$1')} ORDER BY g.program_no`, [user]);
  }

  /**
   * Risk across a program's projects by category. A category is "systemic" when three or more projects
   * carry an open risk in it scoring 10 or more: a pattern worth one escalation, not several.
   */
  async programSummary(q: Tx, user: string, id: string) {
    await this.program(q, user, id);
    const rows = await q.query<{ categoryId: string | null; category: string | null; projects: number; risks: number; maxScore: number; riskIds: string[] }>(
      `SELECT r.category_id, c.name AS category, count(DISTINCT r.project_id)::int AS projects, count(*)::int AS risks, max(r.score) AS max_score, array_agg(r.id ORDER BY r.score DESC) AS risk_ids
         FROM project_risk r JOIN project p ON p.tenant_id = r.tenant_id AND p.id = r.project_id LEFT JOIN risk_category c ON c.tenant_id = r.tenant_id AND c.id = r.category_id
        WHERE p.program_id = $1 AND r.status = 'open' AND r.score >= $2 GROUP BY r.category_id, c.name ORDER BY projects DESC, max_score DESC`,
      [id, SYSTEMIC_SCORE],
    );
    return { threshold: { score: SYSTEMIC_SCORE, projects: SYSTEMIC_PROJECTS }, categories: rows.map((r) => ({ ...r, systemic: r.categoryId !== null && r.projects >= SYSTEMIC_PROJECTS })) };
  }

  // ---------- projects ----------

  async createProject(q: Tx, user: string, input: z.infer<typeof projectCreate>) {
    await this.authz.assert(q, user, 'PROJECT', 'CHANGE', { orgUnitId: input.orgUnitId });
    await this.user(q, input.managerId, 'Project manager');
    if (input.sponsorId) await this.user(q, input.sponsorId, 'Sponsor');
    if (input.programId && !(await q.one("SELECT 1 FROM program WHERE id = $1 AND status = 'active'", [input.programId]))) throw badRequest('invalid_reference', 'Program not found or closed');
    if (input.startDate && input.endDate && input.endDate < input.startDate) throw badRequest('invalid_dates', 'The end date is before the start date');
    const id = newId();
    const no = await this.ranges.next(q, 'PROJECT');
    await q.query(
      `INSERT INTO project (tenant_id, id, project_no, program_id, name, description, org_unit_id, manager_id, sponsor_id, phase, start_date, end_date, budget, currency, escalation_score, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16)`,
      [q.tenantId, id, no, input.programId ?? null, input.name, input.description ?? null, input.orgUnitId, input.managerId, input.sponsorId ?? null, input.phase, input.startDate ?? null, input.endDate ?? null, input.budget ?? null, input.currency, input.escalationScore ?? null, user],
    );
    await this.setMembers(q, id, input.memberIds);
    await this.audit.record(q, { objectType: 'PROJECT', objectId: id, action: 'create', after: { projectNo: no, ...input } });
    return this.get(q, user, id);
  }

  private async setMembers(q: Tx, id: string, members: string[]) {
    const unique = [...new Set(members)];
    const active = await q.query<{ id: string }>("SELECT id FROM app_user WHERE id = ANY($1::uuid[]) AND status = 'active'", [unique]);
    if (active.length !== unique.length) throw badRequest('invalid_reference', 'Every member must be an active user');
    await q.query('DELETE FROM project_member WHERE project_id = $1', [id]);
    if (unique.length) await q.query('INSERT INTO project_member (tenant_id, project_id, user_id) SELECT $1, $2, unnest($3::uuid[])', [q.tenantId, id, unique]);
  }

  async get(q: Tx, user: string, id: string) {
    const p = await this.project(q, id);
    if (!(await this.canView(q, user, p))) throw forbidden('Missing permission PROJECT/DISPLAY');
    const members = await q.query('SELECT m.user_id, u.name FROM project_member m JOIN app_user u ON u.tenant_id = m.tenant_id AND u.id = m.user_id WHERE m.project_id = $1 ORDER BY u.name', [id]);
    const risks = await q.query(`SELECT ${PRISK} FROM project_risk r WHERE r.project_id = $1 ORDER BY r.status, r.score DESC, r.risk_no`, [id]);
    const threshold = p.escalationScore ?? (await this.tenantThreshold(q));
    return { ...p, members, risks, escalationThreshold: threshold };
  }

  list(q: Tx, user: string, f: { programId?: string; status?: string }) {
    return q.query(
      `SELECT ${PROJECT}, (SELECT count(*)::int FROM project_risk r WHERE r.project_id = p.id AND r.status = 'open') AS open_risks,
              (SELECT max(r.score) FROM project_risk r WHERE r.project_id = p.id AND r.status = 'open') AS max_score
         FROM project p
        WHERE ($2::uuid IS NULL OR p.program_id = $2) AND ($3::text IS NULL OR p.status = $3)
          AND (p.manager_id = $1 OR p.sponsor_id = $1 OR EXISTS (SELECT 1 FROM project_member m WHERE m.project_id = p.id AND m.user_id = $1)
               OR ${coversOrg('PROJECT', 'DISPLAY', 'p.org_unit_id', '$1')} OR ${coversOrg('PROJECT', 'ESCALATE', 'p.org_unit_id', '$1')})
        ORDER BY p.project_no`,
      [user, f.programId ?? null, f.status ?? null],
    );
  }

  async updateProject(q: Tx, user: string, id: string, version: number, input: z.infer<typeof projectUpdate>) {
    const p = await this.project(q, id, true);
    if (p.managerId !== user) await this.authz.assert(q, user, 'PROJECT', 'CHANGE', { orgUnitId: p.orgUnitId });
    if (input.orgUnitId && input.orgUnitId !== p.orgUnitId) await this.authz.assert(q, user, 'PROJECT', 'CHANGE', { orgUnitId: input.orgUnitId });
    if (p.version !== version) throw preconditionFailed();
    if (p.status === 'closed') throw conflict('project_closed', 'A closed project cannot be changed');
    if (input.managerId) await this.user(q, input.managerId, 'Project manager');
    if (input.sponsorId) await this.user(q, input.sponsorId, 'Sponsor');
    if (input.programId && !(await q.one("SELECT 1 FROM program WHERE id = $1 AND status = 'active'", [input.programId]))) throw badRequest('invalid_reference', 'Program not found or closed');
    if (input.status === 'closed') {
      const open = await q.query<{ id: string }>("SELECT id FROM project_risk WHERE project_id = $1 AND status = 'open'", [id]);
      if (!input.closedNote) throw badRequest('note_required', 'Say how the project closed (closedNote)');
      if (open.length && !input.closeOpenRisks) throw conflict('open_risks', `${open.length} risk(s) are still open; close them or send closeOpenRisks with the note`);
      if (open.length) await q.query("UPDATE project_risk SET status = 'closed', closed_note = $2, version = version + 1, updated_at = now() WHERE project_id = $1 AND status = 'open'", [id, `Project closed: ${input.closedNote}`]);
    }
    await q.query(
      `UPDATE project SET name = coalesce($2, name), description = coalesce($3, description), program_id = coalesce($4, program_id), org_unit_id = coalesce($5, org_unit_id),
              manager_id = coalesce($6, manager_id), sponsor_id = coalesce($7, sponsor_id), phase = coalesce($8, phase), start_date = coalesce($9, start_date), end_date = coalesce($10, end_date),
              budget = coalesce($11, budget), currency = coalesce($12, currency), escalation_score = CASE WHEN $13::boolean THEN $14 ELSE escalation_score END,
              status = coalesce($15, status), closed_note = coalesce($16, closed_note), version = version + 1, updated_at = now()
        WHERE id = $1`,
      [id, input.name ?? null, input.description ?? null, input.programId ?? null, input.orgUnitId ?? null, input.managerId ?? null, input.sponsorId ?? null, input.phase ?? null,
        input.startDate ?? null, input.endDate ?? null, input.budget ?? null, input.currency ?? null, input.escalationScore !== undefined, input.escalationScore ?? null, input.status ?? null, input.closedNote ?? null],
    );
    if (input.memberIds) await this.setMembers(q, id, input.memberIds);
    await this.audit.record(q, { objectType: 'PROJECT', objectId: id, action: 'update', before: null, after: input });
    return this.get(q, user, id);
  }

  // ---------- project risks ----------

  private async tenantThreshold(q: Tx) {
    return (await q.one<{ s: number }>('SELECT project_escalation_score AS s FROM tenant WHERE id = $1', [q.tenantId]))!.s;
  }

  private async riskRow(q: Tx, id: string, lock = false) {
    const r = await q.one<PRisk>(`SELECT ${PRISK} FROM project_risk r WHERE r.id = $1${lock ? ' FOR UPDATE' : ''}`, [id]);
    if (!r) throw notFound('Project risk');
    return r;
  }

  async getRisk(q: Tx, user: string, id: string) {
    const r = await this.riskRow(q, id);
    const p = await this.project(q, r.projectId);
    if (!(await this.canView(q, user, p)) && r.ownerId !== user) throw forbidden('Missing permission PROJECT/DISPLAY');
    const escalations = await q.query(
      `SELECT e.id, e.escalation_no, e.trigger_kind, e.status, e.decision, e.enterprise_risk_id, e.created_at, i.score_at_escalation FROM project_escalation_item i
         JOIN project_escalation e ON e.tenant_id = i.tenant_id AND e.id = i.escalation_id WHERE i.project_risk_id = $1 ORDER BY e.created_at DESC`,
      [id],
    );
    return { ...r, project: { id: p.id, projectNo: p.projectNo, name: p.name }, escalations };
  }

  async createRisk(q: Tx, user: string, projectId: string, input: z.infer<typeof projectRiskCreate>) {
    const p = await this.project(q, projectId);
    if (!(await this.canWork(q, user, p))) throw forbidden('Only the project manager, members or project risk managers can add risks');
    if (p.status === 'closed') throw conflict('project_closed', 'The project is closed');
    await this.user(q, input.ownerId, 'Risk owner');
    if (input.categoryId && !(await q.one('SELECT 1 FROM risk_category WHERE id = $1 AND active', [input.categoryId]))) throw badRequest('invalid_reference', 'Category not found');
    const id = newId();
    const no = await this.ranges.next(q, 'PROJECT_RISK');
    await q.query(
      `INSERT INTO project_risk (tenant_id, id, risk_no, project_id, title, description, cause, consequence, category_id, owner_id, likelihood, impact, proximity_date, response, response_plan, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16)`,
      [q.tenantId, id, no, projectId, input.title, input.description ?? null, input.cause ?? null, input.consequence ?? null, input.categoryId ?? null, input.ownerId, input.likelihood, input.impact,
        input.proximityDate ?? null, input.response ?? null, input.responsePlan ?? null, user],
    );
    await this.audit.record(q, { objectType: 'PROJECT_RISK', objectId: id, action: 'create', after: { riskNo: no, projectId, ...input } });
    const escalation = await this.autoEscalate(q, p, id);
    return { ...(await this.getRisk(q, user, id)), escalatedNow: escalation };
  }

  async updateRisk(q: Tx, user: string, id: string, version: number, input: z.infer<typeof projectRiskUpdate>) {
    const r = await this.riskRow(q, id, true);
    const p = await this.project(q, r.projectId);
    if (r.ownerId !== user && !(await this.canWork(q, user, p))) throw forbidden('Only the risk owner, project manager, members or project risk managers can change this risk');
    if (r.version !== version) throw preconditionFailed();
    if (r.status === 'closed' && input.status !== 'open') throw conflict('risk_closed', 'Reopen the risk to change it');
    if (input.status === 'closed' && !input.closedNote) throw badRequest('note_required', 'Say why the risk is closed (closedNote)');
    if (input.ownerId) await this.user(q, input.ownerId, 'Risk owner');
    if (input.categoryId && !(await q.one('SELECT 1 FROM risk_category WHERE id = $1 AND active', [input.categoryId]))) throw badRequest('invalid_reference', 'Category not found');
    await q.query(
      `UPDATE project_risk SET title = coalesce($2, title), description = coalesce($3, description), cause = coalesce($4, cause), consequence = coalesce($5, consequence),
              category_id = CASE WHEN $6::boolean THEN $7 ELSE category_id END, owner_id = coalesce($8, owner_id), likelihood = coalesce($9, likelihood), impact = coalesce($10, impact),
              proximity_date = coalesce($11, proximity_date), response = coalesce($12, response), response_plan = coalesce($13, response_plan),
              status = coalesce($14, status), closed_note = CASE WHEN $14 = 'open' THEN NULL ELSE coalesce($15, closed_note) END, version = version + 1, updated_at = now()
        WHERE id = $1`,
      [id, input.title ?? null, input.description ?? null, input.cause ?? null, input.consequence ?? null, input.categoryId !== undefined, input.categoryId ?? null, input.ownerId ?? null,
        input.likelihood ?? null, input.impact ?? null, input.proximityDate ?? null, input.response ?? null, input.responsePlan ?? null, input.status ?? null, input.closedNote ?? null],
    );
    await this.audit.record(q, { objectType: 'PROJECT_RISK', objectId: id, action: 'update', before: { score: r.score, status: r.status }, after: input });
    const escalation = await this.autoEscalate(q, p, id);
    return { ...(await this.getRisk(q, user, id)), escalatedNow: escalation };
  }

  async listRisks(q: Tx, user: string, f: { enterpriseRiskId?: string; minScore?: number }) {
    return q.query(
      `SELECT ${PRISK}, p.project_no, p.name AS project_name FROM project_risk r JOIN project p ON p.tenant_id = r.tenant_id AND p.id = r.project_id
        WHERE ($2::uuid IS NULL OR r.enterprise_risk_id = $2) AND ($3::int IS NULL OR r.score >= $3)
          AND (r.owner_id = $1 OR p.manager_id = $1 OR EXISTS (SELECT 1 FROM project_member m WHERE m.project_id = p.id AND m.user_id = $1)
               OR ${coversOrg('PROJECT', 'DISPLAY', 'p.org_unit_id', '$1')} OR ${coversOrg('PROJECT', 'ESCALATE', 'p.org_unit_id', '$1')})
        ORDER BY r.score DESC, r.risk_no LIMIT 1000`,
      [user, f.enterpriseRiskId ?? null, f.minScore ?? null],
    );
  }

  // ---------- escalation ----------

  /** Escalates one risk when it reaches the threshold and is not already linked or waiting. */
  private async autoEscalate(q: Tx, p: Project, riskId: string): Promise<string | null> {
    const r = await this.riskRow(q, riskId);
    const threshold = p.escalationScore ?? (await this.tenantThreshold(q));
    if (r.status !== 'open' || r.enterpriseRiskId || r.score < threshold) return null;
    if (r.escalationSuppressedBelow !== null && r.score <= r.escalationSuppressedBelow) return null;
    if (await this.pendingFor(q, riskId)) return null;
    return this.openEscalation(q, null, p.orgUnitId, [r], 'threshold', `Score ${r.score} reached the escalation threshold of ${threshold}`);
  }

  private pendingFor(q: Tx, riskId: string) {
    return q.one("SELECT 1 FROM project_escalation_item i JOIN project_escalation e ON e.tenant_id = i.tenant_id AND e.id = i.escalation_id WHERE i.project_risk_id = $1 AND e.status = 'pending'", [riskId]);
  }

  private async openEscalation(q: Tx, user: string | null, orgUnitId: string, risks: PRisk[], kind: 'threshold' | 'manual', reason: string) {
    const id = newId();
    const no = await this.ranges.next(q, 'PROJECT_ESCALATION');
    await q.query('INSERT INTO project_escalation (tenant_id, id, escalation_no, trigger_kind, reason, org_unit_id, requested_by) VALUES ($1, $2, $3, $4, $5, $6, $7)', [q.tenantId, id, no, kind, reason, orgUnitId, user]);
    for (const r of risks) await q.query('INSERT INTO project_escalation_item (tenant_id, escalation_id, project_risk_id, score_at_escalation) VALUES ($1, $2, $3, $4)', [q.tenantId, id, r.id, r.score]);
    await this.audit.record(q, { objectType: 'PROJECT_ESCALATION', objectId: id, action: 'create', after: { escalationNo: no, kind, reason, risks: risks.map((r) => r.riskNo) } });
    await this.notifications.notify(q, await this.authz.holders(q, 'PROJECT', 'ESCALATE', orgUnitId), 'project.escalation_requested', { id, escalationNo: no, count: risks.length, first: risks[0]!.title });
    return id;
  }

  /** Manual escalation: one risk, or the same exposure across several projects. */
  async escalate(q: Tx, user: string, input: z.infer<typeof escalateInput>) {
    const risks: PRisk[] = [];
    const units = new Set<string>();
    for (const rid of [...new Set(input.projectRiskIds)]) {
      const r = await this.riskRow(q, rid);
      const p = await this.project(q, r.projectId);
      if (!(await this.canWork(q, user, p)) && r.ownerId !== user) throw forbidden(`You cannot escalate ${r.riskNo}`);
      if (r.status !== 'open') throw conflict('risk_closed', `${r.riskNo} is closed`);
      if (r.enterpriseRiskId) throw conflict('already_linked', `${r.riskNo} is already linked to an enterprise risk`);
      if (await this.pendingFor(q, rid)) throw conflict('escalation_pending', `${r.riskNo} is already waiting for a decision`);
      risks.push(r);
      units.add(p.orgUnitId);
    }
    // Several org units: the decision sits with the lowest unit that covers them all.
    const orgUnitId = units.size === 1 ? [...units][0]! : await this.commonAncestor(q, [...units]);
    const id = await this.openEscalation(q, user, orgUnitId, risks, 'manual', input.reason);
    return this.escalation(q, user, id);
  }

  private async commonAncestor(q: Tx, units: string[]): Promise<string> {
    const r = await q.one<{ id: string }>(
      `WITH RECURSIVE up AS (SELECT o.id AS start, o.id, o.parent_id, 0 AS depth FROM org_unit o WHERE o.id = ANY($1::uuid[])
                             UNION ALL SELECT up.start, p.id, p.parent_id, up.depth + 1 FROM up JOIN org_unit p ON p.tenant_id = $2 AND p.id = up.parent_id)
       SELECT id FROM up GROUP BY id HAVING count(DISTINCT start) = $3 ORDER BY min(depth) LIMIT 1`,
      [units, q.tenantId, units.length],
    );
    return r!.id;
  }

  async escalation(q: Tx, user: string, id: string) {
    const e = await q.one<{ id: string; orgUnitId: string; requestedBy: string | null }>(
      'SELECT id, escalation_no, trigger_kind, reason, org_unit_id, requested_by, status, decision, enterprise_risk_id, decided_by, decided_at, comment, created_at FROM project_escalation WHERE id = $1',
      [id],
    );
    if (!e) throw notFound('Escalation');
    const items = await q.query<{ projectId: string }>(
      `SELECT i.project_risk_id, i.score_at_escalation, r.risk_no, r.title, r.score, r.category_id, r.status, r.project_id, p.project_no, p.name AS project_name
         FROM project_escalation_item i JOIN project_risk r ON r.tenant_id = i.tenant_id AND r.id = i.project_risk_id JOIN project p ON p.tenant_id = r.tenant_id AND p.id = r.project_id
        WHERE i.escalation_id = $1 ORDER BY r.score DESC`,
      [id],
    );
    if (e.requestedBy !== user && !(await this.authz.has(q, user, 'PROJECT', 'ESCALATE', { orgUnitId: e.orgUnitId })) && !(await this.authz.has(q, user, 'PROJECT', 'DISPLAY', { orgUnitId: e.orgUnitId }))) {
      let ok = false;
      for (const it of items) if (await this.canView(q, user, await this.project(q, it.projectId))) ok = true;
      if (!ok) throw forbidden('Missing permission PROJECT/DISPLAY');
    }
    return { ...e, items };
  }

  listEscalations(q: Tx, user: string, status?: string) {
    return q.query(
      `SELECT e.id, e.escalation_no, e.trigger_kind, e.reason, e.org_unit_id, e.status, e.decision, e.enterprise_risk_id, e.created_at,
              (SELECT count(*)::int FROM project_escalation_item i WHERE i.escalation_id = e.id) AS risks
         FROM project_escalation e WHERE ($2::text IS NULL OR e.status = $2) AND (e.requested_by = $1 OR ${coversOrg('PROJECT', 'ESCALATE', 'e.org_unit_id', '$1')} OR ${coversOrg('PROJECT', 'DISPLAY', 'e.org_unit_id', '$1')})
        ORDER BY e.created_at DESC LIMIT 500`,
      [user, status ?? null],
    );
  }

  async decide(q: Tx, user: string, id: string, input: z.infer<typeof escalationDecision>) {
    const e = await q.one<{ id: string; escalationNo: string; orgUnitId: string; status: string; requestedBy: string | null }>('SELECT id, escalation_no, org_unit_id, status, requested_by FROM project_escalation WHERE id = $1 FOR UPDATE', [id]);
    if (!e) throw notFound('Escalation');
    await this.authz.assert(q, user, 'PROJECT', 'ESCALATE', { orgUnitId: e.orgUnitId });
    if (e.status !== 'pending') throw conflict('already_decided', `This escalation is ${e.status}`);
    const items = await q.query<{ projectRiskId: string; score: number; title: string; description: string | null; categoryId: string | null; riskNo: string; projectNo: string; managerId: string }>(
      `SELECT i.project_risk_id, i.score_at_escalation AS score, r.title, r.description, r.category_id, r.risk_no, p.project_no, p.manager_id
         FROM project_escalation_item i JOIN project_risk r ON r.tenant_id = i.tenant_id AND r.id = i.project_risk_id JOIN project p ON p.tenant_id = r.tenant_id AND p.id = r.project_id
        WHERE i.escalation_id = $1 ORDER BY i.score_at_escalation DESC`,
      [id],
    );
    let enterpriseRiskId: string | null = null;
    if (input.decision === 'link') {
      const er = await q.one<{ status: string }>('SELECT status FROM risk WHERE id = $1', [input.enterpriseRiskId]);
      if (!er) throw badRequest('invalid_reference', 'Enterprise risk not found');
      if (er.status === 'retired') throw conflict('risk_retired', 'That enterprise risk is retired');
      enterpriseRiskId = input.enterpriseRiskId;
    } else if (input.decision === 'create') {
      const first = items[0]!;
      const categoryId = input.categoryId ?? first.categoryId;
      if (!categoryId) throw badRequest('category_required', 'Give a category for the new enterprise risk');
      const description = [`Escalated from projects (${e.escalationNo}):`, ...items.map((i) => `- ${i.projectNo} ${i.riskNo}: ${i.title} (score ${i.score})`), first.description ?? ''].join('\n').trim().slice(0, 8000);
      const created = await this.risks.create(q, user, { title: input.title ?? first.title, description, orgUnitId: e.orgUnitId, categoryId, ownerId: input.ownerId, drivers: [], impacts: [], objectiveIds: [], ext: {} });
      enterpriseRiskId = (created as { id: string }).id;
    }
    if (enterpriseRiskId) {
      await q.query('UPDATE project_risk SET enterprise_risk_id = $2, version = version + 1, updated_at = now() WHERE id = ANY($1::uuid[])', [items.map((i) => i.projectRiskId), enterpriseRiskId]);
    } else {
      // Rejected: the threshold fires again only if a risk's score rises above the score that was rejected.
      for (const i of items) await q.query('UPDATE project_risk SET escalation_suppressed_below = $2 WHERE id = $1', [i.projectRiskId, i.score]);
    }
    const status = input.decision === 'reject' ? 'rejected' : 'accepted';
    await q.query('UPDATE project_escalation SET status = $2, decision = $3, enterprise_risk_id = $4, decided_by = $5, decided_at = now(), comment = $6 WHERE id = $1', [
      id, status, input.decision === 'reject' ? null : input.decision, enterpriseRiskId, user, input.comment ?? null,
    ]);
    await this.audit.record(q, { objectType: 'PROJECT_ESCALATION', objectId: id, action: 'transition', before: { status: 'pending' }, after: { status, decision: input.decision, enterpriseRiskId } });
    const tell = [...new Set([...(e.requestedBy ? [e.requestedBy] : []), ...items.map((i) => i.managerId)])].filter((u) => u !== user);
    await this.notifications.notify(q, tell, 'project.escalation_decided', { id, escalationNo: e.escalationNo, status, comment: input.comment ?? '' });
    return this.escalation(q, user, id);
  }
}
