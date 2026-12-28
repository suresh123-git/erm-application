import { Inject, Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { JobRunner } from '../ops/jobs.js';
import { z } from 'zod';
import { AuditService } from '../audit/audit.service.js';
import { badRequest, conflict, notFound, preconditionFailed } from '../common/errors.js';
import { newId } from '../common/ids.js';
import { Db, Tx } from '../database/db.service.js';
import { NumberRangeService } from '../customizing/customizing.js';
import { AuthzService, coversOrg } from '../iam/authz.service.js';
import { EvidenceService } from '../evidence/evidence.service.js';
import { NotificationService } from '../notifications/notifications.js';
import { WorkflowService } from '../workflow/workflow.service.js';
import { RiskService } from './risks.service.js';

export const TREATMENT_WORKFLOW = 'RISK_TREATMENT';
export const treatmentInput = z.object({ decision: z.enum(['accept', 'mitigate', 'transfer', 'avoid']), rationale: z.string().trim().min(10).max(4000) });
export const actionCreate = z.object({
  title: z.string().trim().min(3).max(300),
  description: z.string().max(4000).optional(),
  ownerId: z.string().uuid(),
  dueDate: z.iso.date(),
  evidenceRequired: z.boolean().default(false),
});
export const actionUpdate = z.object({
  title: z.string().trim().min(3).max(300).optional(),
  description: z.string().max(4000).nullable().optional(),
  ownerId: z.string().uuid().optional(),
  dueDate: z.iso.date().optional(),
  status: z.enum(['open', 'in_progress', 'done', 'cancelled']).optional(),
  pctDone: z.number().int().min(0).max(100).optional(),
  completionNote: z.string().trim().max(4000).optional(),
});
export const actionListQuery = z.object({
  riskId: z.string().uuid().optional(),
  ownerId: z.string().uuid().optional(),
  status: z.enum(['open', 'in_progress', 'done', 'cancelled']).optional(),
  overdue: z.enum(['true', 'false']).optional(),
  groupBy: z.enum(['status']).optional(),
});

interface Action { id: string; actionNo: string; parentType: string; parentId: string; orgUnitId: string; ownerId: string; status: string; evidenceRequired: boolean; version: number }
const COLS = 'a.id, a.action_no, a.parent_type, a.parent_id, a.org_unit_id, a.title, a.description, a.owner_id, a.due_date, a.status, a.pct_done, a.evidence_required, a.completion_note, a.completed_at, a.version';

@Injectable()
export class ActionService {
  @Inject(JobRunner) private readonly jobs!: JobRunner;
  private readonly log = new Logger(ActionService.name);
  constructor(
    private readonly db: Db,
    private readonly audit: AuditService,
    private readonly authz: AuthzService,
    private readonly ranges: NumberRangeService,
    private readonly risks: RiskService,
    private readonly workflow: WorkflowService,
    private readonly notifications: NotificationService,
    private readonly evidence: EvidenceService,
  ) {}

  // ---------- treatment ----------
  /** Proposes how to treat a risk; a risk manager covering the risk must approve it. */
  async proposeTreatment(q: Tx, actor: string, riskId: string, input: z.infer<typeof treatmentInput>) {
    const risk = await this.risks.get(q, actor, riskId);
    await this.risks.assertCanChange(q, actor, risk);
    if (risk.status !== 'active') throw conflict('invalid_status', 'Treat a risk once it is active');
    if (await q.one("SELECT 1 FROM risk_treatment WHERE risk_id = $1 AND status = 'in_review'", [riskId])) {
      throw conflict('treatment_pending', 'A treatment decision is already awaiting approval');
    }
    const id = newId();
    await q.query('INSERT INTO risk_treatment (tenant_id, id, risk_id, decision, rationale, proposed_by) VALUES ($1, $2, $3, $4, $5, $6)', [
      q.tenantId, id, riskId, input.decision, input.rationale, actor,
    ]);
    await this.audit.record(q, { objectType: 'RISK_TREATMENT', objectId: id, action: 'create', after: { riskId, ...input } });
    const inst = await this.workflow.start(q, actor, { objectType: TREATMENT_WORKFLOW, objectId: id, orgUnitId: risk.orgUnitId });
    return { id, riskId, ...input, status: 'in_review', workflowInstanceId: inst.id };
  }

  /** Workflow hook for treatment decisions. */
  async onTreatmentState(q: Tx, id: string, state: string) {
    if (!['approved', 'rejected', 'withdrawn'].includes(state)) return;
    const t = (await q.one<{ riskId: string; decision: string }>('UPDATE risk_treatment SET status = $2, decided_at = now() WHERE id = $1 RETURNING risk_id, decision', [id, state]))!;
    await this.audit.record(q, { objectType: 'RISK_TREATMENT', objectId: id, action: 'transition', before: { status: 'in_review' }, after: { status: state } });
    if (state === 'approved') {
      const before = await q.one<{ treatment: string | null }>('SELECT treatment FROM risk WHERE id = $1', [t.riskId]);
      await q.query('UPDATE risk SET treatment = $2, version = version + 1, updated_at = now() WHERE id = $1', [t.riskId, t.decision]);
      await this.audit.record(q, { objectType: 'RISK', objectId: t.riskId, action: 'update', before: { ...before }, after: { treatment: t.decision } });
    }
  }

  // ---------- action plans ----------
  private async canManage(q: Tx, user: string, a: Pick<Action, 'ownerId' | 'orgUnitId'>, activity: 'CREATE' | 'CHANGE') {
    if (a.ownerId === user) return;
    await this.authz.assert(q, user, 'ACTION_PLAN', activity, { orgUnitId: a.orgUnitId });
  }

  async get(q: Tx, user: string, id: string): Promise<Action> {
    const a = await q.one<Action>(`SELECT ${COLS} FROM action_plan a WHERE a.id = $1 AND (a.owner_id = $2 OR ${coversOrg('ACTION_PLAN', 'DISPLAY', 'a.org_unit_id', '$2')})`, [id, user]);
    if (!a) throw notFound('Action plan');
    return a;
  }

  async createForRisk(q: Tx, actor: string, riskId: string, input: z.infer<typeof actionCreate>) {
    const risk = await this.risks.get(q, actor, riskId);
    if (risk.ownerId !== actor) await this.authz.assert(q, actor, 'ACTION_PLAN', 'CREATE', { orgUnitId: risk.orgUnitId });
    else await this.authz.assert(q, actor, 'ACTION_PLAN', 'CREATE');
    if (!(await q.one("SELECT 1 FROM app_user WHERE id = $1 AND status = 'active'", [input.ownerId]))) throw badRequest('invalid_owner', 'The owner does not exist or is inactive');
    const id = newId();
    const no = await this.ranges.next(q, 'ACTION');
    await q.query(
      `INSERT INTO action_plan (tenant_id, id, action_no, parent_type, parent_id, org_unit_id, title, description, owner_id, due_date, evidence_required, created_by, updated_by)
       VALUES ($1, $2, $3, 'risk', $4, $5, $6, $7, $8, $9, $10, $11, $11)`,
      [q.tenantId, id, no, riskId, risk.orgUnitId, input.title, input.description ?? null, input.ownerId, input.dueDate, input.evidenceRequired, actor],
    );
    const row = await this.get(q, actor, id);
    await this.audit.record(q, { objectType: 'ACTION_PLAN', objectId: id, action: 'create', after: { ...row } });
    if (input.ownerId !== actor) await this.notifications.notify(q, [input.ownerId], 'action.assigned', { actionId: id, actionNo: no, title: input.title, dueDate: input.dueDate });
    return row;
  }

  async update(q: Tx, actor: string, id: string, version: number, input: z.infer<typeof actionUpdate>) {
    const before = await this.get(q, actor, id);
    await this.canManage(q, actor, before, 'CHANGE');
    if (['done', 'cancelled'].includes(before.status)) throw conflict('action_closed', 'A closed action cannot be changed');
    const done = input.status === 'done';
    if (done && before.evidenceRequired && (await this.evidence.countFor(q, 'ACTION_PLAN', id)) === 0) {
      throw badRequest('evidence_required', 'Upload evidence to this action before closing it');
    }
    if (input.ownerId && !(await q.one("SELECT 1 FROM app_user WHERE id = $1 AND status = 'active'", [input.ownerId]))) throw badRequest('invalid_owner', 'The owner does not exist or is inactive');
    const row = await q.one(
      `UPDATE action_plan a SET title = coalesce($3, title), description = CASE WHEN $4 THEN $5 ELSE description END,
              owner_id = coalesce($6, owner_id), due_date = coalesce($7, due_date), status = coalesce($8, status),
              pct_done = CASE WHEN $9 THEN 100 ELSE coalesce($10, pct_done) END, completion_note = coalesce($11, completion_note),
              completed_at = CASE WHEN $9 THEN now() ELSE completed_at END, version = version + 1, updated_at = now(), updated_by = $12
        WHERE id = $1 AND version = $2 RETURNING ${COLS}`,
      [id, version, input.title ?? null, input.description !== undefined, input.description ?? null, input.ownerId ?? null, input.dueDate ?? null, input.status ?? null, done, input.pctDone ?? null, input.completionNote ?? null, actor],
    );
    if (!row) throw preconditionFailed();
    await this.audit.record(q, { objectType: 'ACTION_PLAN', objectId: id, action: 'update', before: { ...before }, after: { ...row } });
    return row;
  }

  async list(q: Tx, user: string, f: z.infer<typeof actionListQuery>) {
    const rows = await q.query<{ status: string }>(
      `SELECT ${COLS}, (a.due_date < current_date AND a.status IN ('open', 'in_progress')) AS overdue
         FROM action_plan a
        WHERE (a.owner_id = $1 OR ${coversOrg('ACTION_PLAN', 'DISPLAY', 'a.org_unit_id', '$1')})
          AND ($2::uuid IS NULL OR (a.parent_type = 'risk' AND a.parent_id = $2)) AND ($3::uuid IS NULL OR a.owner_id = $3)
          AND ($4::text IS NULL OR a.status = $4)
          AND ($5::boolean IS NULL OR (a.due_date < current_date AND a.status IN ('open', 'in_progress')) = $5)
        ORDER BY a.due_date, a.action_no LIMIT 500`,
      [user, f.riskId ?? null, f.ownerId ?? null, f.status ?? null, f.overdue === undefined ? null : f.overdue === 'true'],
    );
    if (f.groupBy !== 'status') return rows;
    const columns = ['open', 'in_progress', 'done', 'cancelled'].map((s) => ({ status: s, items: rows.filter((r) => r.status === s) }));
    return columns.map((c) => ({ ...c, count: c.items.length }));
  }

  /** Scheduled entry point: runs on one server per slot (JobRunner). */
  @Cron(process.env.ACTION_REMINDER_CRON ?? '30 6 * * *', { name: 'action-reminders' })
  cron_remindOverdue() {
    return this.jobs.run('action-reminders', () => this.remindOverdue(), { leaseSeconds: 900 });
  }

  /** Daily: tells owners about overdue actions, at most once a day each. */
  async remindOverdue(): Promise<number> {
    const tenants = await this.db.global((q) => q.query<{ id: string }>("SELECT id FROM tenant WHERE status = 'active' AND move_state IS NULL"));
    let sent = 0;
    for (const t of tenants) {
      try {
        sent += await this.db.txAs(t.id, null, async (q) => {
          const due = await q.query<{ id: string; ownerId: string; actionNo: string; title: string; dueDate: string }>(
            `UPDATE action_plan SET last_reminded_on = current_date
              WHERE status IN ('open', 'in_progress') AND due_date < current_date AND (last_reminded_on IS NULL OR last_reminded_on < current_date)
              RETURNING id, owner_id, action_no, title, due_date`,
          );
          for (const a of due) await this.notifications.notify(q, [a.ownerId], 'action.overdue', { actionId: a.id, actionNo: a.actionNo, title: a.title, dueDate: a.dueDate });
          return due.length;
        });
      } catch (err) {
        this.log.error({ msg: 'action reminders failed', tenantId: t.id, err: (err as Error).message });
      }
    }
    return sent;
  }
}

