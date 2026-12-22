import { createHash } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { z } from 'zod';
import { AuditService } from '../audit/audit.service.js';
import { badRequest, conflict, forbidden, notFound, preconditionFailed } from '../common/errors.js';
import { newId } from '../common/ids.js';
import { NumberRangeService } from '../customizing/customizing.js';
import { Tx } from '../database/db.service.js';
import { assertDifferentActors, AuthzService, coversOrg } from '../iam/authz.service.js';
import { IssueService } from '../issues/issues.js';
import { NotificationService } from '../notifications/notifications.js';

const text = (max = 10_000) => z.string().trim().min(3).max(max);
export const engagementCreate = z
  .object({
    title: z.string().trim().min(3).max(300),
    kind: z.enum(['assurance', 'advisory', 'follow_up', 'regulatory']).default('assurance'),
    entityId: z.string().uuid(),
    planId: z.string().uuid().optional(),
    scope: text(),
    objectives: text(),
    plannedStart: z.iso.date(),
    plannedEnd: z.iso.date(),
    leadId: z.string().uuid(),
    reviewerId: z.string().uuid(),
    team: z.array(z.object({ userId: z.string().uuid(), role: z.enum(['auditor', 'specialist']) })).max(30).default([]),
  })
  .refine((e) => e.plannedEnd >= e.plannedStart, { message: 'plannedEnd must not be before plannedStart' })
  .refine((e) => e.leadId !== e.reviewerId, { message: 'the lead cannot also be the reviewer' });
export const statusInput = z.object({ status: z.enum(['fieldwork', 'reporting', 'cancelled']), note: z.string().trim().max(2000).optional() });
export const issueReport = z.object({ opinion: z.enum(['satisfactory', 'needs_improvement', 'unsatisfactory']), summary: text(20_000) });

export const workpaperCreate = z.object({
  ref: z.string().trim().regex(/^[A-Za-z0-9][A-Za-z0-9.\-]{0,19}$/),
  title: z.string().trim().min(3).max(300),
  procedure: text(),
  controlId: z.string().uuid().optional(),
});
export const workpaperUpdate = z
  .object({
    title: z.string().trim().min(3).max(300).optional(),
    procedure: text().optional(),
    sampleSize: z.number().int().min(0).max(1_000_000).optional(),
    exceptions: z.number().int().min(0).max(1_000_000).optional(),
    results: text(20_000).optional(),
    conclusion: z.enum(['effective', 'exception', 'not_effective', 'not_tested']).optional(),
  })
  .refine((w) => w.exceptions === undefined || w.sampleSize === undefined || w.exceptions <= w.sampleSize, { message: 'exceptions cannot exceed the sample' });
export const reviewNoteInput = z.object({ note: text(4000) });
export const noteResponse = z.object({ response: text(4000) });

export const findingCreate = z.object({
  title: z.string().trim().min(5).max(300),
  rating: z.enum(['low', 'medium', 'high', 'critical']),
  condition: text(),
  criteria: text(),
  cause: text().optional(),
  effect: text(),
  recommendation: text(),
  workpaperIds: z.array(z.string().uuid()).min(1).max(50),
  responderId: z.string().uuid().optional(),
});
export const findingUpdate = findingCreate.partial();
export const responseInput = z
  .object({
    response: z.enum(['agree', 'partially_agree', 'disagree']),
    text: text(10_000),
    actionPlan: text(10_000).optional(),
    actionOwnerId: z.string().uuid().optional(),
    targetDate: z.iso.date().optional(),
  })
  .refine((r) => r.response === 'disagree' || (r.actionPlan && r.actionOwnerId && r.targetDate), { message: 'an agreed finding needs an action plan, an owner and a target date' });

const ENG = `e.id, e.engagement_no, e.title, e.kind, e.entity_id, e.plan_id, e.org_unit_id, e.scope, e.objectives, e.planned_start::text, e.planned_end::text,
  e.status, e.lead_id, e.reviewer_id, e.opinion, e.report_summary, e.report_sha256, e.issued_by, e.issued_at, e.version, e.created_by, e.created_at`;

interface Engagement { id: string; engagementNo: string; title: string; entityId: string; orgUnitId: string; status: string; leadId: string; reviewerId: string; version: number; opinion: string | null; reportSummary: string | null; issuedAt: Date | null }
interface Workpaper { id: string; engagementId: string; ref: string; title: string; status: string; preparerId: string; version: number; conclusion: string | null }
interface Finding { id: string; findingNo: string; engagementId: string; title: string; rating: 'low' | 'medium' | 'high' | 'critical'; status: string; responderId: string; response: string | null; actionOwnerId: string | null; targetDate: string | null; createdBy: string; version: number }

const LOCKED = ['issued', 'closed', 'cancelled'];

@Injectable()
export class EngagementService {
  constructor(
    private readonly audit: AuditService,
    private readonly authz: AuthzService,
    private readonly ranges: NumberRangeService,
    private readonly issues: IssueService,
    private readonly notifications: NotificationService,
  ) {}

  // ---------- engagements ----------

  async engagement(q: Tx, user: string, id: string) {
    const e = await q.one<Engagement>(`SELECT ${ENG} FROM audit_engagement e WHERE e.id = $1`, [id]);
    if (!e) throw notFound('Engagement');
    // Team members always see their engagement; others need display rights over its org unit.
    if (!(await this.isTeam(q, id, user)) && !(await this.authz.has(q, user, 'AUDIT', 'DISPLAY', { orgUnitId: e.orgUnitId }))) throw notFound('Engagement');
    return e;
  }

  private async isTeam(q: Tx, engagementId: string, user: string) {
    return !!(await q.one('SELECT 1 FROM audit_team_member WHERE engagement_id = $1 AND user_id = $2', [engagementId, user]));
  }

  private async assertTeam(q: Tx, e: Engagement, user: string) {
    if (!(await this.isTeam(q, e.id, user))) throw forbidden('Only the engagement team can do this');
  }

  async detail(q: Tx, user: string, id: string) {
    const e = await this.engagement(q, user, id);
    const team = await q.query('SELECT t.user_id, u.name, t.role FROM audit_team_member t JOIN app_user u ON u.tenant_id = t.tenant_id AND u.id = t.user_id WHERE t.engagement_id = $1 ORDER BY t.role, u.name', [id]);
    const workpapers = await q.query(
      `SELECT w.id, w.ref, w.title, w.status, w.conclusion, w.preparer_id, w.reviewer_id, w.version,
              (SELECT count(*)::int FROM audit_review_note n WHERE n.workpaper_id = w.id AND n.cleared_at IS NULL) AS open_notes
         FROM audit_workpaper w WHERE w.engagement_id = $1 ORDER BY w.ref`,
      [id],
    );
    const findings = await q.query('SELECT id, finding_no, title, rating, status, response, responder_id, issue_id FROM audit_finding WHERE engagement_id = $1 ORDER BY finding_no', [id]);
    return { ...e, team, workpapers, findings, readiness: await this.readiness(q, id) };
  }

  /** What still stands between this engagement and an issued report. */
  async readiness(q: Tx, id: string) {
    const r = (await q.one<{ notReviewed: number; openNotes: number; awaiting: number; drafts: number; workpapers: number }>(
      `SELECT (SELECT count(*) FROM audit_workpaper WHERE engagement_id = $1 AND status <> 'reviewed')::int AS not_reviewed,
              (SELECT count(*) FROM audit_review_note n JOIN audit_workpaper w ON w.tenant_id = n.tenant_id AND w.id = n.workpaper_id WHERE w.engagement_id = $1 AND n.cleared_at IS NULL)::int AS open_notes,
              (SELECT count(*) FROM audit_finding WHERE engagement_id = $1 AND status = 'awaiting_response')::int AS awaiting,
              (SELECT count(*) FROM audit_finding WHERE engagement_id = $1 AND status = 'draft')::int AS drafts,
              (SELECT count(*) FROM audit_workpaper WHERE engagement_id = $1)::int AS workpapers`,
      [id],
    ))!;
    const blockers: string[] = [];
    if (!r.workpapers) blockers.push('No workpapers');
    if (r.notReviewed) blockers.push(`${r.notReviewed} workpaper(s) not signed off by the reviewer`);
    if (r.openNotes) blockers.push(`${r.openNotes} review note(s) not cleared`);
    if (r.drafts) blockers.push(`${r.drafts} finding(s) still in draft`);
    if (r.awaiting) blockers.push(`${r.awaiting} finding(s) awaiting management response`);
    return { ready: blockers.length === 0, blockers };
  }

  list(q: Tx, user: string, f: { status?: string; entityId?: string }) {
    return q.query(
      `SELECT e.id, e.engagement_no, e.title, e.kind, e.status, e.planned_start::text, e.planned_end::text, e.opinion, e.lead_id, ae.name AS entity_name
         FROM audit_engagement e JOIN audit_entity ae ON ae.tenant_id = e.tenant_id AND ae.id = e.entity_id
        WHERE (${coversOrg('AUDIT', 'DISPLAY', 'e.org_unit_id', '$1')} OR EXISTS (SELECT 1 FROM audit_team_member t WHERE t.engagement_id = e.id AND t.user_id = $1))
          AND ($2::text IS NULL OR e.status = $2) AND ($3::uuid IS NULL OR e.entity_id = $3)
        ORDER BY e.planned_start DESC`,
      [user, f.status ?? null, f.entityId ?? null],
    );
  }

  async create(q: Tx, actor: string, input: z.infer<typeof engagementCreate>) {
    const ent = await q.one<{ orgUnitId: string; status: string }>('SELECT org_unit_id, status FROM audit_entity WHERE id = $1', [input.entityId]);
    if (!ent || ent.status !== 'active') throw badRequest('invalid_entity', 'No such active auditable entity');
    await this.authz.assert(q, actor, 'AUDIT', 'PLAN', { orgUnitId: ent.orgUnitId });
    if (input.planId && !(await q.one("SELECT 1 FROM audit_plan_item i JOIN audit_plan p ON p.tenant_id = i.tenant_id AND p.id = i.plan_id WHERE i.plan_id = $1 AND i.entity_id = $2 AND p.status = 'approved'", [input.planId, input.entityId]))) {
      throw badRequest('not_in_plan', 'That entity is not in the approved plan');
    }
    for (const [u, act] of [[input.leadId, 'EXECUTE'], [input.reviewerId, 'REVIEW']] as const) {
      if (!(await this.authz.has(q, u, 'AUDIT', act))) throw badRequest('invalid_team', `The ${act === 'EXECUTE' ? 'lead' : 'reviewer'} needs the AUDIT ${act} permission`);
    }
    const id = newId();
    const no = await this.ranges.next(q, 'ENGAGEMENT');
    await q.query(
      `INSERT INTO audit_engagement (tenant_id, id, engagement_no, title, kind, entity_id, plan_id, org_unit_id, scope, objectives, planned_start, planned_end, lead_id, reviewer_id, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)`,
      [q.tenantId, id, no, input.title, input.kind, input.entityId, input.planId ?? null, ent.orgUnitId, input.scope, input.objectives, input.plannedStart, input.plannedEnd, input.leadId, input.reviewerId, actor],
    );
    const team = new Map<string, string>([[input.leadId, 'lead'], [input.reviewerId, 'reviewer']]);
    for (const m of input.team) if (!team.has(m.userId)) team.set(m.userId, m.role);
    for (const [u, role] of team) await q.query('INSERT INTO audit_team_member (tenant_id, engagement_id, user_id, role) VALUES ($1, $2, $3, $4)', [q.tenantId, id, u, role]);
    await this.audit.record(q, { objectType: 'ENGAGEMENT', objectId: id, action: 'create', after: { engagementNo: no, ...input } });
    return this.detail(q, actor, id);
  }

  async setStatus(q: Tx, actor: string, id: string, input: z.infer<typeof statusInput>) {
    const e = await this.engagement(q, actor, id);
    const allowed: Record<string, string[]> = { planning: ['fieldwork', 'cancelled'], fieldwork: ['reporting', 'cancelled'], reporting: ['fieldwork', 'cancelled'] };
    if (!allowed[e.status]?.includes(input.status)) throw conflict('invalid_status', `An engagement in ${e.status} cannot move to ${input.status}`);
    if (input.status === 'cancelled') await this.authz.assert(q, actor, 'AUDIT', 'PLAN', { orgUnitId: e.orgUnitId });
    else if (actor !== e.leadId) throw forbidden('Only the engagement lead moves the engagement on');
    await q.query('UPDATE audit_engagement SET status = $2, version = version + 1 WHERE id = $1', [id, input.status]);
    await this.audit.record(q, { objectType: 'ENGAGEMENT', objectId: id, action: 'update', before: { status: e.status }, after: { status: input.status, note: input.note } });
    return this.detail(q, actor, id);
  }

  /** The report as data: engagement, opinion and findings with management's responses. */
  async report(q: Tx, user: string, id: string) {
    const e = await this.engagement(q, user, id);
    const entity = (await q.one('SELECT entity_no, name FROM audit_entity WHERE id = $1', [e.entityId]))!;
    const findings = await q.query(
      `SELECT f.finding_no, f.title, f.rating, f.condition, f.criteria, f.cause, f.effect, f.recommendation, f.response, f.response_text, f.action_plan,
              ao.name AS action_owner, f.target_date::text, i.issue_no
         FROM audit_finding f LEFT JOIN app_user ao ON ao.tenant_id = f.tenant_id AND ao.id = f.action_owner_id
         LEFT JOIN issue i ON i.tenant_id = f.tenant_id AND i.id = f.issue_id
        WHERE f.engagement_id = $1 AND f.status <> 'withdrawn'
        ORDER BY array_position(ARRAY['critical', 'high', 'medium', 'low'], f.rating), f.finding_no`,
      [id],
    );
    const ratings = Object.fromEntries(['critical', 'high', 'medium', 'low'].map((r) => [r, findings.filter((f) => f.rating === r).length]));
    return { engagementNo: e.engagementNo, title: e.title, entity, opinion: e.opinion, summary: e.reportSummary, issuedAt: e.issuedAt, findings, ratings };
  }

  /**
   * Issuing freezes the engagement: everything must be signed off and answered, the issuer must
   * be the named reviewer (never the lead), and the report's content hash is stored. Agreed and
   * partially agreed findings become issues owned by the action owner; disagreements stay on the
   * report as accepted risk.
   */
  async issue(q: Tx, actor: string, id: string, version: number, input: z.infer<typeof issueReport>) {
    const e = await this.engagement(q, actor, id);
    if (e.status !== 'reporting') throw conflict('invalid_status', 'Move the engagement to reporting first');
    if (actor !== e.reviewerId) throw forbidden('Only the engagement reviewer issues the report');
    await this.authz.assert(q, actor, 'AUDIT', 'REVIEW', { orgUnitId: e.orgUnitId });
    const ready = await this.readiness(q, id);
    if (!ready.ready) throw conflict('not_ready', 'The report cannot be issued yet', { blockers: ready.blockers });
    const row = await q.one("UPDATE audit_engagement SET status = 'issued', opinion = $3, report_summary = $4, issued_by = $5, issued_at = now(), version = version + 1 WHERE id = $1 AND version = $2 RETURNING id", [id, version, input.opinion, input.summary, actor]);
    if (!row) throw preconditionFailed();
    const findings = await q.query<Finding & { condition: string; recommendation: string; actionPlan: string | null }>(
      "SELECT id, finding_no, title, rating, response, action_owner_id, target_date::text, condition, recommendation, action_plan FROM audit_finding WHERE engagement_id = $1 AND status = 'responded'",
      [id],
    );
    for (const f of findings.filter((x) => x.response !== 'disagree')) {
      const days = Math.max(1, Math.ceil((Date.parse(f.targetDate!) - Date.now()) / 864e5));
      const issue = await this.issues.raise(q, {
        sourceType: 'audit', sourceId: f.id, title: `${f.findingNo}: ${f.title}`.slice(0, 300),
        description: `Audit ${e.engagementNo}.\n\nFinding: ${f.condition}\n\nRecommendation: ${f.recommendation}\n\nAgreed action: ${f.actionPlan}`,
        severity: f.rating, orgUnitId: e.orgUnitId, ownerId: f.actionOwnerId!, dueInDays: days,
      });
      await q.query('UPDATE audit_finding SET issue_id = $2 WHERE id = $1', [f.id, issue.id]);
    }
    const report = await this.report(q, actor, id);
    const hash = createHash('sha256').update(JSON.stringify(report)).digest('hex');
    await q.query('UPDATE audit_engagement SET report_sha256 = $2 WHERE id = $1', [id, hash]);
    await q.query('UPDATE audit_entity SET last_audited_on = current_date, last_opinion = $2, version = version + 1, updated_at = now() WHERE id = $1', [e.entityId, input.opinion]);
    await this.audit.record(q, { objectType: 'ENGAGEMENT', objectId: id, action: 'update', before: { status: 'reporting' }, after: { status: 'issued', opinion: input.opinion, reportSha256: hash, issues: findings.filter((x) => x.response !== 'disagree').length } });
    const auditee = (await q.one<{ auditeeId: string }>('SELECT auditee_id FROM audit_entity WHERE id = $1', [e.entityId]))!.auditeeId;
    const team = (await q.query<{ userId: string }>('SELECT user_id FROM audit_team_member WHERE engagement_id = $1', [id])).map((t) => t.userId);
    await this.notifications.notify(q, [...new Set([auditee, ...team])].filter((u) => u !== actor), 'audit.report_issued', { engagementId: id, engagementNo: e.engagementNo, title: e.title, opinion: input.opinion.replace('_', ' ') });
    return this.detail(q, actor, id);
  }

  /** Closing ends the engagement and any auditor access granted for it. */
  async close(q: Tx, actor: string, id: string, revoke: (assignmentId: string) => Promise<void>) {
    const e = await this.engagement(q, actor, id);
    await this.authz.assert(q, actor, 'AUDIT', 'PLAN', { orgUnitId: e.orgUnitId });
    if (e.status !== 'issued') throw conflict('invalid_status', 'Only an issued engagement can be closed');
    await q.query("UPDATE audit_engagement SET status = 'closed', version = version + 1 WHERE id = $1", [id]);
    const grants = await q.query<{ id: string; assignmentId: string }>('SELECT id, assignment_id FROM audit_access_grant WHERE engagement_id = $1 AND revoked_at IS NULL', [id]);
    for (const g of grants) {
      if (await q.one('SELECT 1 FROM user_role WHERE id = $1', [g.assignmentId])) await revoke(g.assignmentId);
      await q.query('UPDATE audit_access_grant SET revoked_by = $2, revoked_at = now() WHERE id = $1', [g.id, actor]);
    }
    await this.audit.record(q, { objectType: 'ENGAGEMENT', objectId: id, action: 'update', before: { status: 'issued' }, after: { status: 'closed', accessRevoked: grants.length } });
    return this.detail(q, actor, id);
  }

  // ---------- workpapers ----------

  private async workpaperRow(q: Tx, user: string, id: string) {
    const w = await q.one<Workpaper>(
      `SELECT id, engagement_id, ref, title, procedure, control_id, sample_size, exceptions, results, conclusion, status, preparer_id, prepared_at, reviewer_id, reviewed_at, review_note, version, created_at
         FROM audit_workpaper WHERE id = $1`,
      [id],
    );
    if (!w) throw notFound('Workpaper');
    const e = await this.engagement(q, user, w.engagementId);
    return { w, e };
  }

  async workpaper(q: Tx, user: string, id: string) {
    const { w } = await this.workpaperRow(q, user, id);
    const notes = await q.query('SELECT id, note, raised_by, raised_at, response, cleared_by, cleared_at FROM audit_review_note WHERE workpaper_id = $1 ORDER BY raised_at', [id]);
    const documents = await q.query("SELECT id, title, current_version FROM document WHERE object_type = 'AUDIT_WORKPAPER' AND object_id = $1 AND status = 'active'", [id]);
    return { ...w, reviewNotes: notes, documents };
  }

  async createWorkpaper(q: Tx, actor: string, engagementId: string, input: z.infer<typeof workpaperCreate>) {
    const e = await this.engagement(q, actor, engagementId);
    await this.assertTeam(q, e, actor);
    await this.authz.assert(q, actor, 'AUDIT', 'EXECUTE');
    if (!['planning', 'fieldwork'].includes(e.status)) throw conflict('invalid_status', 'Workpapers are added during planning and fieldwork');
    if (input.controlId && !(await q.one('SELECT 1 FROM control WHERE id = $1', [input.controlId]))) throw badRequest('invalid_control', 'No such control');
    if (await q.one('SELECT 1 FROM audit_workpaper WHERE engagement_id = $1 AND ref = $2', [engagementId, input.ref])) throw conflict('duplicate_ref', `Workpaper ${input.ref} already exists`);
    const id = newId();
    await q.query('INSERT INTO audit_workpaper (tenant_id, id, engagement_id, ref, title, procedure, control_id, org_unit_id, preparer_id) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)', [
      q.tenantId, id, engagementId, input.ref, input.title, input.procedure, input.controlId ?? null, e.orgUnitId, actor,
    ]);
    await this.audit.record(q, { objectType: 'AUDIT_WORKPAPER', objectId: id, action: 'create', after: { engagementId, ...input } });
    return this.workpaper(q, actor, id);
  }

  async updateWorkpaper(q: Tx, actor: string, id: string, version: number, input: z.infer<typeof workpaperUpdate>) {
    const { w, e } = await this.workpaperRow(q, actor, id);
    if (LOCKED.includes(e.status)) throw conflict('engagement_locked', `The engagement is ${e.status}`);
    if (w.status !== 'draft') throw conflict('invalid_status', 'Only a draft workpaper can be edited; the reviewer can send it back');
    if (actor !== w.preparerId) throw forbidden('Only the preparer edits a workpaper');
    const cols: [string, unknown][] = [['title', input.title], ['procedure', input.procedure], ['sample_size', input.sampleSize], ['exceptions', input.exceptions], ['results', input.results], ['conclusion', input.conclusion]];
    const set = cols.filter(([, v]) => v !== undefined);
    if (!set.length) return this.workpaper(q, actor, id);
    const r = await q.one(`UPDATE audit_workpaper SET ${[...set.map(([c], i) => `${c} = $${i + 3}`), 'version = version + 1'].join(', ')} WHERE id = $1 AND version = $2 RETURNING id`, [id, version, ...set.map(([, v]) => v)]);
    if (!r) throw preconditionFailed();
    await this.audit.record(q, { objectType: 'AUDIT_WORKPAPER', objectId: id, action: 'update', before: null, after: { ...input } });
    return this.workpaper(q, actor, id);
  }

  /** The preparer signs as preparer; the workpaper needs results and a conclusion by then. */
  async prepare(q: Tx, actor: string, id: string) {
    const { w, e } = await this.workpaperRow(q, actor, id);
    if (actor !== w.preparerId) throw forbidden('Only the preparer signs a workpaper as prepared');
    if (w.status !== 'draft') throw conflict('invalid_status', `The workpaper is already ${w.status}`);
    const full = (await q.one<{ results: string | null; conclusion: string | null }>('SELECT results, conclusion FROM audit_workpaper WHERE id = $1', [id]))!;
    if (!full.results || !full.conclusion) throw conflict('incomplete', 'Record the results and a conclusion before signing as prepared');
    if (await q.one('SELECT 1 FROM audit_review_note WHERE workpaper_id = $1 AND response IS NULL', [id])) throw conflict('notes_unanswered', 'Answer every review note first');
    await q.query("UPDATE audit_workpaper SET status = 'prepared', prepared_at = now(), version = version + 1 WHERE id = $1", [id]);
    await this.audit.record(q, { objectType: 'AUDIT_WORKPAPER', objectId: id, action: 'update', before: { status: 'draft' }, after: { status: 'prepared' } });
    await this.notifications.notify(q, [e.reviewerId], 'audit.workpaper_ready', { engagementId: e.id, engagementNo: e.engagementNo, ref: w.ref, title: w.title });
    return this.workpaper(q, actor, id);
  }

  private async assertReviewer(q: Tx, e: Engagement, actor: string, w: Workpaper) {
    const role = await q.one<{ role: string }>('SELECT role FROM audit_team_member WHERE engagement_id = $1 AND user_id = $2', [e.id, actor]);
    if (!role || !['reviewer', 'lead'].includes(role.role)) throw forbidden('Only the engagement reviewer or lead reviews workpapers');
    await this.authz.assert(q, actor, 'AUDIT', 'REVIEW');
    assertDifferentActors(actor, w.preparerId, 'nobody reviews their own workpaper');
  }

  /** A review note sends the workpaper back to the preparer. */
  async raiseNote(q: Tx, actor: string, id: string, input: z.infer<typeof reviewNoteInput>) {
    const { w, e } = await this.workpaperRow(q, actor, id);
    if (LOCKED.includes(e.status)) throw conflict('engagement_locked', `The engagement is ${e.status}`);
    await this.assertReviewer(q, e, actor, w);
    if (w.status === 'reviewed') throw conflict('invalid_status', 'The workpaper is already signed off');
    await q.query('INSERT INTO audit_review_note (tenant_id, id, workpaper_id, note, raised_by) VALUES ($1, $2, $3, $4, $5)', [q.tenantId, newId(), id, input.note, actor]);
    await q.query("UPDATE audit_workpaper SET status = 'draft', prepared_at = NULL, version = version + 1 WHERE id = $1", [id]);
    await this.audit.record(q, { objectType: 'AUDIT_WORKPAPER', objectId: id, action: 'update', before: { status: w.status }, after: { status: 'draft', reviewNote: input.note } });
    return this.workpaper(q, actor, id);
  }

  async answerNote(q: Tx, actor: string, workpaperId: string, noteId: string, input: z.infer<typeof noteResponse>) {
    const { w } = await this.workpaperRow(q, actor, workpaperId);
    if (actor !== w.preparerId) throw forbidden('The preparer answers review notes');
    const r = await q.one('UPDATE audit_review_note SET response = $3 WHERE id = $1 AND workpaper_id = $2 AND cleared_at IS NULL RETURNING id', [noteId, workpaperId, input.response]);
    if (!r) throw notFound('Open review note');
    await this.audit.record(q, { objectType: 'AUDIT_WORKPAPER', objectId: workpaperId, action: 'update', before: null, after: { noteAnswered: noteId } });
    return this.workpaper(q, actor, workpaperId);
  }

  /** Signing off clears answered notes; unanswered ones block it. */
  async signOff(q: Tx, actor: string, id: string) {
    const { w, e } = await this.workpaperRow(q, actor, id);
    if (LOCKED.includes(e.status)) throw conflict('engagement_locked', `The engagement is ${e.status}`);
    await this.assertReviewer(q, e, actor, w);
    if (w.status !== 'prepared') throw conflict('invalid_status', 'Only a prepared workpaper can be signed off');
    await q.query('UPDATE audit_review_note SET cleared_by = $2, cleared_at = now() WHERE workpaper_id = $1 AND cleared_at IS NULL AND response IS NOT NULL', [id, actor]);
    await q.query("UPDATE audit_workpaper SET status = 'reviewed', reviewer_id = $2, reviewed_at = now(), version = version + 1 WHERE id = $1", [id, actor]);
    await this.audit.record(q, { objectType: 'AUDIT_WORKPAPER', objectId: id, action: 'update', before: { status: 'prepared' }, after: { status: 'reviewed', reviewer: actor } });
    return this.workpaper(q, actor, id);
  }

  // ---------- findings (AUM-03) ----------

  private async findingRow(q: Tx, user: string, id: string) {
    const f = await q.one<Finding>(
      `SELECT id, finding_no, engagement_id, title, rating, condition, criteria, cause, effect, recommendation, workpaper_ids, responder_id, status, response, response_text,
              action_plan, action_owner_id, target_date::text, responded_by, responded_at, issue_id, created_by, created_at, version
         FROM audit_finding WHERE id = $1`,
      [id],
    );
    if (!f) throw notFound('Audit finding');
    // The person asked to respond sees the finding, even without audit rights.
    if (f.responderId === user && f.status !== 'draft') return { f, e: (await q.one<Engagement>(`SELECT ${ENG} FROM audit_engagement e WHERE e.id = $1`, [f.engagementId]))! };
    return { f, e: await this.engagement(q, user, f.engagementId) };
  }

  async finding(q: Tx, user: string, id: string) {
    return (await this.findingRow(q, user, id)).f;
  }

  /** Findings waiting on this person's response, across engagements. */
  myResponses(q: Tx, user: string) {
    return q.query(
      `SELECT f.id, f.finding_no, f.title, f.rating, f.status, e.engagement_no, e.title AS engagement_title FROM audit_finding f
         JOIN audit_engagement e ON e.tenant_id = f.tenant_id AND e.id = f.engagement_id
        WHERE f.responder_id = $1 AND f.status = 'awaiting_response' ORDER BY f.created_at`,
      [user],
    );
  }

  private async checkWorkpapers(q: Tx, engagementId: string, ids: string[]) {
    const n = (await q.one<{ n: number }>('SELECT count(*)::int AS n FROM audit_workpaper WHERE engagement_id = $1 AND id = ANY($2)', [engagementId, ids]))!.n;
    if (n !== new Set(ids).size) throw badRequest('invalid_workpaper', 'Every finding must rest on workpapers of this engagement');
  }

  async createFinding(q: Tx, actor: string, engagementId: string, input: z.infer<typeof findingCreate>) {
    const e = await this.engagement(q, actor, engagementId);
    await this.assertTeam(q, e, actor);
    await this.authz.assert(q, actor, 'AUDIT', 'EXECUTE');
    if (!['fieldwork', 'reporting'].includes(e.status)) throw conflict('invalid_status', 'Findings are raised during fieldwork and reporting');
    await this.checkWorkpapers(q, engagementId, input.workpaperIds);
    const responder = input.responderId ?? (await q.one<{ auditeeId: string }>('SELECT auditee_id FROM audit_entity WHERE id = $1', [e.entityId]))!.auditeeId;
    const id = newId();
    const no = await this.ranges.next(q, 'AUDIT_FINDING');
    await q.query(
      `INSERT INTO audit_finding (tenant_id, id, finding_no, engagement_id, title, rating, condition, criteria, cause, effect, recommendation, workpaper_ids, responder_id, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)`,
      [q.tenantId, id, no, engagementId, input.title, input.rating, input.condition, input.criteria, input.cause ?? null, input.effect, input.recommendation, input.workpaperIds, responder, actor],
    );
    await this.audit.record(q, { objectType: 'AUDIT_FINDING', objectId: id, action: 'create', after: { findingNo: no, engagementId, ...input, responderId: responder } });
    return this.finding(q, actor, id);
  }

  async updateFinding(q: Tx, actor: string, id: string, version: number, input: z.infer<typeof findingUpdate>) {
    const { f, e } = await this.findingRow(q, actor, id);
    await this.assertTeam(q, e, actor);
    if (f.status !== 'draft') throw conflict('invalid_status', 'Only a draft finding can be edited');
    if (input.workpaperIds) await this.checkWorkpapers(q, e.id, input.workpaperIds);
    const cols: [string, unknown][] = [
      ['title', input.title], ['rating', input.rating], ['condition', input.condition], ['criteria', input.criteria], ['cause', input.cause], ['effect', input.effect],
      ['recommendation', input.recommendation], ['workpaper_ids', input.workpaperIds], ['responder_id', input.responderId],
    ];
    const set = cols.filter(([, v]) => v !== undefined);
    if (!set.length) return f;
    const r = await q.one(`UPDATE audit_finding SET ${[...set.map(([c], i) => `${c} = $${i + 3}`), 'version = version + 1'].join(', ')} WHERE id = $1 AND version = $2 RETURNING id`, [id, version, ...set.map(([, v]) => v)]);
    if (!r) throw preconditionFailed();
    await this.audit.record(q, { objectType: 'AUDIT_FINDING', objectId: id, action: 'update', before: null, after: { ...input } });
    return this.finding(q, actor, id);
  }

  async requestResponse(q: Tx, actor: string, id: string, respondInDays: number) {
    const { f, e } = await this.findingRow(q, actor, id);
    await this.assertTeam(q, e, actor);
    if (f.status !== 'draft') throw conflict('invalid_status', `The finding is already ${f.status.replace('_', ' ')}`);
    await q.query("UPDATE audit_finding SET status = 'awaiting_response', version = version + 1 WHERE id = $1", [id]);
    await this.audit.record(q, { objectType: 'AUDIT_FINDING', objectId: id, action: 'update', before: { status: 'draft' }, after: { status: 'awaiting_response' } });
    const by = new Date(Date.now() + respondInDays * 864e5).toISOString().slice(0, 10);
    await this.notifications.notify(q, [f.responderId], 'audit.response_requested', { findingId: id, findingNo: f.findingNo, title: f.title, rating: f.rating, respondBy: by });
    return this.finding(q, actor, id);
  }

  /** Management's response, by the named responder. An agreed action needs an owner and a date. */
  async respond(q: Tx, actor: string, id: string, version: number, input: z.infer<typeof responseInput>) {
    const { f } = await this.findingRow(q, actor, id);
    if (actor !== f.responderId) throw forbidden('Only the person asked to respond can respond');
    if (f.status !== 'awaiting_response') throw conflict('invalid_status', 'This finding is not waiting for a response');
    if (input.targetDate && input.targetDate <= new Date().toISOString().slice(0, 10)) throw badRequest('invalid_target_date', 'The target date must be in the future');
    if (input.actionOwnerId && !(await q.one("SELECT 1 FROM app_user WHERE id = $1 AND status = 'active'", [input.actionOwnerId]))) throw badRequest('invalid_owner', 'No such active user');
    const r = await q.one(
      `UPDATE audit_finding SET status = 'responded', response = $3, response_text = $4, action_plan = $5, action_owner_id = $6, target_date = $7, responded_by = $8, responded_at = now(), version = version + 1
        WHERE id = $1 AND version = $2 RETURNING id`,
      [id, version, input.response, input.text, input.actionPlan ?? null, input.actionOwnerId ?? null, input.targetDate ?? null, actor],
    );
    if (!r) throw preconditionFailed();
    await this.audit.record(q, { objectType: 'AUDIT_FINDING', objectId: id, action: 'update', before: { status: 'awaiting_response' }, after: { status: 'responded', ...input } });
    return this.finding(q, actor, id);
  }

  /** The team may reopen a response they cannot accept (for example a vague action), before issue. */
  async reopenResponse(q: Tx, actor: string, id: string, reason: string) {
    const { f, e } = await this.findingRow(q, actor, id);
    await this.assertTeam(q, e, actor);
    if (LOCKED.includes(e.status)) throw conflict('engagement_locked', `The engagement is ${e.status}`);
    if (f.status !== 'responded') throw conflict('invalid_status', 'Only a responded finding can be reopened');
    await q.query("UPDATE audit_finding SET status = 'awaiting_response', version = version + 1 WHERE id = $1", [id]);
    await this.audit.record(q, { objectType: 'AUDIT_FINDING', objectId: id, action: 'update', before: { status: 'responded' }, after: { status: 'awaiting_response', reason } });
    await this.notifications.notify(q, [f.responderId], 'audit.response_requested', { findingId: id, findingNo: f.findingNo, title: f.title, rating: f.rating, respondBy: 'soon' });
    return this.finding(q, actor, id);
  }

  async withdraw(q: Tx, actor: string, id: string, reason: string) {
    const { f, e } = await this.findingRow(q, actor, id);
    await this.assertTeam(q, e, actor);
    if (LOCKED.includes(e.status)) throw conflict('engagement_locked', `The engagement is ${e.status}`);
    if (f.status === 'withdrawn') throw conflict('invalid_status', 'Already withdrawn');
    await q.query("UPDATE audit_finding SET status = 'withdrawn', version = version + 1 WHERE id = $1", [id]);
    await this.audit.record(q, { objectType: 'AUDIT_FINDING', objectId: id, action: 'update', before: { status: f.status }, after: { status: 'withdrawn', reason } });
    return this.finding(q, actor, id);
  }
}
