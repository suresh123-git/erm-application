import { Body, Controller, Get, Headers, HttpCode, Injectable, Module, Param, Patch, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { AuditService } from '../audit/audit.service.js';
import { requireIfMatch } from '../common/etag.js';
import { badRequest, conflict, notFound, preconditionFailed } from '../common/errors.js';
import { newId } from '../common/ids.js';
import { ApiZodBody, uuidParam, ZodPipe } from '../common/zod.js';
import { Db, Tx } from '../database/db.service.js';
import { CustomizingModule, NumberRangeService } from '../customizing/customizing.js';
import { assertDifferentActors, AuthzService, coversOrg } from '../iam/authz.service.js';
import { CurrentUser } from '../iam/decorators.js';
import { IamModule } from '../iam/iam.module.js';
import { NotificationService, NotificationsModule } from '../notifications/notifications.js';

export type IssueSource = 'control_test' | 'kri' | 'incident' | 'audit' | 'self_identified' | 'attestation' | 'vendor_assessment' | 'bcm_exercise' | 'security_finding' | 'regulatory_change';
const severity = z.enum(['low', 'medium', 'high', 'critical']);
const issueCreate = z.object({
  title: z.string().trim().min(3).max(300),
  description: z.string().max(8000).optional(),
  severity,
  orgUnitId: z.string().uuid(),
  ownerId: z.string().uuid(),
  dueDate: z.iso.date().optional(),
});
const issueUpdate = z.object({
  title: z.string().trim().min(3).max(300).optional(),
  description: z.string().max(8000).optional(),
  severity: severity.optional(),
  ownerId: z.string().uuid().optional(),
  dueDate: z.iso.date().optional(),
  status: z.enum(['open', 'in_progress']).optional(),
});
export const remediationInput = z.object({
  title: z.string().trim().min(3).max(300),
  description: z.string().max(4000).optional(),
  ownerId: z.string().uuid(),
  dueDate: z.iso.date(),
  evidenceRequired: z.boolean().default(true),
});
export const validationRequest = z.object({ note: z.string().trim().min(3).max(4000) });
export const validationDecision = z.object({ decision: z.enum(['close', 'reopen']), note: z.string().trim().min(3).max(4000) });
export const extensionInput = z.object({ newDue: z.iso.date(), reason: z.string().trim().min(10).max(2000) });
export const extensionDecision = z.object({ decision: z.enum(['approve', 'reject']), note: z.string().trim().max(2000).optional() });
const listQuery = z.object({ status: z.enum(['open', 'in_progress', 'pending_validation', 'closed']).optional(), sourceType: z.string().optional() });

const COLS = 'i.id, i.issue_no, i.source_type, i.source_id, i.title, i.description, i.severity, i.org_unit_id, i.owner_id, i.due_date, i.status, i.validation_requested_by, i.validated_by, i.validated_at, i.closure_note, i.closed_at, i.version, i.created_at';
interface Issue { id: string; issueNo: string; orgUnitId: string; ownerId: string; status: string; dueDate: string | null; validationRequestedBy: string | null; version: number }

@Injectable()
export class IssueService {
  constructor(
    private readonly audit: AuditService,
    private readonly authz: AuthzService,
    private readonly ranges: NumberRangeService,
    private readonly notifications: NotificationService,
  ) {}

  /**
   * Raises an issue from a system event (failed test, KRI breach, attestation). Idempotent per source:
   * if an issue for the same source is still open, that one is returned instead of a duplicate.
   */
  async raise(q: Tx, input: { sourceType: IssueSource; sourceId: string; title: string; description?: string; severity: z.infer<typeof severity>; orgUnitId: string; ownerId: string; dueInDays?: number }) {
    const open = await q.one<{ id: string; issueNo: string }>("SELECT id, issue_no FROM issue WHERE source_type = $1 AND source_id = $2 AND status <> 'closed'", [input.sourceType, input.sourceId]);
    if (open) return { ...open, created: false };
    const id = newId();
    const issueNo = await this.ranges.next(q, 'ISSUE');
    await q.query(
      `INSERT INTO issue (tenant_id, id, issue_no, source_type, source_id, title, description, severity, org_unit_id, owner_id, due_date, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, current_date + $11::int, $12)`,
      [q.tenantId, id, issueNo, input.sourceType, input.sourceId, input.title, input.description ?? null, input.severity, input.orgUnitId, input.ownerId, input.dueInDays ?? 30, q.userId],
    );
    await this.audit.record(q, { objectType: 'ISSUE', objectId: id, action: 'create', after: { issueNo, ...input } });
    await this.notifications.notify(q, [input.ownerId], 'issue.raised', { issueId: id, issueNo, title: input.title, severity: input.severity, sourceType: input.sourceType });
    return { id, issueNo, created: true };
  }

  async create(q: Tx, actor: string, input: z.infer<typeof issueCreate>) {
    await this.authz.assert(q, actor, 'ISSUE', 'CREATE', { orgUnitId: input.orgUnitId });
    if (!(await q.one("SELECT 1 FROM app_user WHERE id = $1 AND status = 'active'", [input.ownerId]))) throw badRequest('invalid_owner', 'The owner does not exist or is inactive');
    const id = newId();
    const issueNo = await this.ranges.next(q, 'ISSUE');
    await q.query(
      `INSERT INTO issue (tenant_id, id, issue_no, source_type, title, description, severity, org_unit_id, owner_id, due_date, created_by)
       VALUES ($1, $2, $3, 'self_identified', $4, $5, $6, $7, $8, $9, $10)`,
      [q.tenantId, id, issueNo, input.title, input.description ?? null, input.severity, input.orgUnitId, input.ownerId, input.dueDate ?? null, actor],
    );
    await this.audit.record(q, { objectType: 'ISSUE', objectId: id, action: 'create', after: { issueNo, ...input } });
    return this.get(q, actor, id);
  }

  async get(q: Tx, user: string, id: string): Promise<Issue> {
    const i = await q.one<Issue>(`SELECT ${COLS} FROM issue i WHERE i.id = $1 AND (i.owner_id = $2 OR ${coversOrg('ISSUE', 'DISPLAY', 'i.org_unit_id', '$2')})`, [id, user]);
    if (!i) throw notFound('Issue');
    return i;
  }

  list(q: Tx, user: string, f: z.infer<typeof listQuery>) {
    return q.query(
      `SELECT ${COLS} FROM issue i WHERE (i.owner_id = $1 OR ${coversOrg('ISSUE', 'DISPLAY', 'i.org_unit_id', '$1')})
          AND ($2::text IS NULL OR i.status = $2) AND ($3::text IS NULL OR i.source_type = $3) ORDER BY i.created_at DESC LIMIT 500`,
      [user, f.status ?? null, f.sourceType ?? null],
    );
  }

  async update(q: Tx, actor: string, id: string, version: number, input: z.infer<typeof issueUpdate>) {
    const before = await this.get(q, actor, id);
    if (before.ownerId !== actor) await this.authz.assert(q, actor, 'ISSUE', 'CHANGE', { orgUnitId: before.orgUnitId });
    const row = await q.one(
      `UPDATE issue SET title = coalesce($3, title), description = coalesce($4, description), severity = coalesce($5, severity),
              owner_id = coalesce($6, owner_id), due_date = coalesce($7, due_date), status = coalesce($8, status), version = version + 1, updated_at = now()
        WHERE id = $1 AND version = $2 AND status IN ('open', 'in_progress') RETURNING id`,
      [id, version, input.title ?? null, input.description ?? null, input.severity ?? null, input.ownerId ?? null, input.dueDate ?? null, input.status ?? null],
    );
    if (!row) throw preconditionFailed();
    const after = await this.get(q, actor, id);
    await this.audit.record(q, { objectType: 'ISSUE', objectId: id, action: 'update', before: { ...before }, after: { ...after } });
    return after;
  }

  private async assertManage(q: Tx, actor: string, i: Issue) {
    if (i.ownerId !== actor) await this.authz.assert(q, actor, 'ISSUE', 'CHANGE', { orgUnitId: i.orgUnitId });
  }

  private assertOpen(i: Issue) {
    if (!['open', 'in_progress'].includes(i.status)) throw conflict('invalid_status', `The issue is ${i.status.replace('_', ' ')}`);
  }

  /** Full picture: the issue, its remediation actions, extensions and validation trail. */
  async detail(q: Tx, user: string, id: string) {
    const issue = await this.get(q, user, id);
    const actions = await q.query(
      "SELECT id, action_no, title, owner_id, due_date, status, pct_done, evidence_required, completed_at FROM action_plan WHERE parent_type = 'issue' AND parent_id = $1 ORDER BY created_at",
      [id],
    );
    const extensions = await q.query('SELECT id, old_due, new_due, reason, status, requested_by, decided_by, decided_at, created_at FROM issue_extension WHERE issue_id = $1 ORDER BY created_at', [id]);
    return { issue, actions, extensions };
  }

  /** Remediation is an action plan under the issue, so actions behave the same for risks and issues. */
  async addRemediation(q: Tx, actor: string, id: string, input: z.infer<typeof remediationInput>) {
    const i = await this.get(q, actor, id);
    await this.assertManage(q, actor, i);
    this.assertOpen(i);
    if (!(await q.one("SELECT 1 FROM app_user WHERE id = $1 AND status = 'active'", [input.ownerId]))) throw badRequest('invalid_owner', 'The owner does not exist or is inactive');
    const aid = newId();
    const no = await this.ranges.next(q, 'ACTION');
    await q.query(
      `INSERT INTO action_plan (tenant_id, id, action_no, parent_type, parent_id, org_unit_id, title, description, owner_id, due_date, evidence_required, created_by, updated_by)
       VALUES ($1, $2, $3, 'issue', $4, $5, $6, $7, $8, $9, $10, $11, $11)`,
      [q.tenantId, aid, no, id, i.orgUnitId, input.title, input.description ?? null, input.ownerId, input.dueDate, input.evidenceRequired, actor],
    );
    await this.audit.record(q, { objectType: 'ACTION_PLAN', objectId: aid, action: 'create', after: { actionNo: no, parentType: 'issue', parentId: id, ...input } });
    if (i.status === 'open') {
      await q.query("UPDATE issue SET status = 'in_progress', version = version + 1, updated_at = now() WHERE id = $1", [id]);
      await this.audit.record(q, { objectType: 'ISSUE', objectId: id, action: 'update', before: { status: 'open' }, after: { status: 'in_progress' } });
    }
    if (input.ownerId !== actor) await this.notifications.notify(q, [input.ownerId], 'action.assigned', { actionId: aid, actionNo: no, title: input.title, dueDate: input.dueDate, issueNo: i.issueNo });
    return this.detail(q, actor, id);
  }

  /**
   * The owner says remediation is finished. Every remediation action must be done or cancelled,
   * with at least one done; an independent validator then checks the fix.
   */
  async requestValidation(q: Tx, actor: string, id: string, note: string) {
    const i = await this.get(q, actor, id);
    await this.assertManage(q, actor, i);
    this.assertOpen(i);
    const a = (await q.one<{ open: number; done: number }>(
      "SELECT count(*) FILTER (WHERE status IN ('open', 'in_progress'))::int AS open, count(*) FILTER (WHERE status = 'done')::int AS done FROM action_plan WHERE parent_type = 'issue' AND parent_id = $1",
      [id],
    ))!;
    if (a.open > 0) throw conflict('remediation_open', `${a.open} remediation action(s) are still open`);
    if (a.done === 0) throw conflict('no_remediation', 'Complete at least one remediation action before asking for validation');
    await q.query(
      "UPDATE issue SET status = 'pending_validation', validation_requested_by = $2, validation_requested_at = now(), closure_note = $3, version = version + 1, updated_at = now() WHERE id = $1",
      [id, actor, note],
    );
    await this.audit.record(q, { objectType: 'ISSUE', objectId: id, action: 'transition', before: { status: i.status }, after: { status: 'pending_validation', note } });
    const validators = (await this.authz.holders(q, 'ISSUE', 'VALIDATE', i.orgUnitId)).filter((u) => u !== actor && u !== i.ownerId);
    await this.notifications.notify(q, validators, 'issue.validation_requested', { issueId: id, issueNo: i.issueNo });
    return this.detail(q, actor, id);
  }

  /** Independent validation: neither the owner nor whoever asked for validation may close the issue. */
  async validate(q: Tx, actor: string, id: string, input: z.infer<typeof validationDecision>) {
    const i = await this.get(q, actor, id);
    await this.authz.assert(q, actor, 'ISSUE', 'VALIDATE', { orgUnitId: i.orgUnitId });
    if (i.status !== 'pending_validation') throw conflict('invalid_status', 'The issue is not awaiting validation');
    assertDifferentActors(i.ownerId, actor, 'the issue owner cannot validate their own remediation');
    assertDifferentActors(i.validationRequestedBy, actor, 'whoever asked for validation cannot also validate');
    if (input.decision === 'close') {
      await q.query("UPDATE issue SET status = 'closed', validated_by = $2, validated_at = now(), closed_at = now(), version = version + 1, updated_at = now() WHERE id = $1", [id, actor]);
    } else {
      await q.query("UPDATE issue SET status = 'in_progress', validation_requested_by = NULL, validation_requested_at = NULL, version = version + 1, updated_at = now() WHERE id = $1", [id]);
    }
    const to = input.decision === 'close' ? 'closed' : 'in_progress';
    await this.audit.record(q, { objectType: 'ISSUE', objectId: id, action: 'transition', before: { status: 'pending_validation' }, after: { status: to, note: input.note } });
    await this.notifications.notify(q, [i.ownerId], input.decision === 'close' ? 'issue.closed' : 'issue.reopened', { issueId: id, issueNo: i.issueNo, note: input.note });
    return this.detail(q, actor, id);
  }

  async requestExtension(q: Tx, actor: string, id: string, input: z.infer<typeof extensionInput>) {
    const i = await this.get(q, actor, id);
    await this.assertManage(q, actor, i);
    this.assertOpen(i);
    if (i.dueDate && input.newDue <= String(i.dueDate).slice(0, 10)) throw badRequest('validation_failed', 'The new due date must be later than the current one');
    if (await q.one("SELECT 1 FROM issue_extension WHERE issue_id = $1 AND status = 'pending'", [id])) throw conflict('extension_pending', 'An extension request is already pending');
    const eid = newId();
    await q.query('INSERT INTO issue_extension (tenant_id, id, issue_id, old_due, new_due, reason, requested_by) VALUES ($1, $2, $3, $4, $5, $6, $7)', [q.tenantId, eid, id, i.dueDate, input.newDue, input.reason, actor]);
    await this.audit.record(q, { objectType: 'ISSUE', objectId: id, action: 'update', before: null, after: { extensionRequested: input.newDue, reason: input.reason } });
    const deciders = (await this.authz.holders(q, 'ISSUE', 'VALIDATE', i.orgUnitId)).filter((u) => u !== actor);
    await this.notifications.notify(q, deciders, 'issue.extension_requested', { issueId: id, issueNo: i.issueNo, newDue: input.newDue });
    return this.detail(q, actor, id);
  }

  async decideExtension(q: Tx, actor: string, id: string, extId: string, input: z.infer<typeof extensionDecision>) {
    const i = await this.get(q, actor, id);
    await this.authz.assert(q, actor, 'ISSUE', 'VALIDATE', { orgUnitId: i.orgUnitId });
    const e = await q.one<{ requestedBy: string; newDue: string; status: string }>('SELECT requested_by, new_due, status FROM issue_extension WHERE id = $1 AND issue_id = $2 FOR UPDATE', [extId, id]);
    if (!e) throw notFound('Extension request');
    if (e.status !== 'pending') throw conflict('extension_decided', 'This request is already decided');
    assertDifferentActors(e.requestedBy, actor, 'you cannot approve your own extension');
    assertDifferentActors(i.ownerId, actor, 'the issue owner cannot approve an extension');
    const status = input.decision === 'approve' ? 'approved' : 'rejected';
    await q.query('UPDATE issue_extension SET status = $2, decided_by = $3, decided_at = now() WHERE id = $1', [extId, status, actor]);
    if (status === 'approved') await q.query('UPDATE issue SET due_date = $2, version = version + 1, updated_at = now() WHERE id = $1', [id, e.newDue]);
    await this.audit.record(q, { objectType: 'ISSUE', objectId: id, action: 'update', before: { dueDate: i.dueDate }, after: { extension: status, dueDate: status === 'approved' ? e.newDue : i.dueDate, note: input.note ?? null } });
    await this.notifications.notify(q, [e.requestedBy], `issue.extension_${status}`, { issueId: id, issueNo: i.issueNo, newDue: e.newDue });
    return this.detail(q, actor, id);
  }

  /** Open issues by age bucket and severity, plus overdue counts, within the user's scope. */
  async ageing(q: Tx, user: string) {
    const rows = await q.query<{ ageBucket: string; severity: string; n: number; overdue: number }>(
      `SELECT a.age_bucket, a.severity, count(*)::int AS n, count(*) FILTER (WHERE a.overdue)::int AS overdue
         FROM v_comp_issue_ageing a WHERE a.status <> 'closed' AND (a.owner_id = $1 OR ${coversOrg('ISSUE', 'DISPLAY', 'a.org_unit_id', '$1')})
        GROUP BY a.age_bucket, a.severity`,
      [user],
    );
    const buckets = ['0-30', '31-90', '91-180', '180+'].map((b) => {
      const r = rows.filter((x) => x.ageBucket === b);
      return { bucket: b, total: r.reduce((s, x) => s + x.n, 0), overdue: r.reduce((s, x) => s + x.overdue, 0), bySeverity: Object.fromEntries(r.map((x) => [x.severity, x.n])) };
    });
    return { buckets, total: buckets.reduce((s, b) => s + b.total, 0), overdue: buckets.reduce((s, b) => s + b.overdue, 0) };
  }
}

@ApiTags('Issues')
@ApiBearerAuth()
@Controller('issues')
export class IssueController {
  constructor(
    private readonly db: Db,
    private readonly svc: IssueService,
  ) {}

  @Get()
  list(@CurrentUser() u: string, @Query(new ZodPipe(listQuery)) f: z.infer<typeof listQuery>) {
    return this.db.tx((q) => this.svc.list(q, u, f));
  }

  @Post()
  @ApiZodBody(issueCreate)
  create(@CurrentUser() u: string, @Body(new ZodPipe(issueCreate)) body: z.infer<typeof issueCreate>) {
    return this.db.tx((q) => this.svc.create(q, u, body));
  }

  @Get('ageing')
  ageing(@CurrentUser() u: string) {
    return this.db.tx((q) => this.svc.ageing(q, u));
  }

  @Get(':id')
  get(@CurrentUser() u: string, @Param('id', new ZodPipe(uuidParam)) id: string) {
    return this.db.tx((q) => this.svc.detail(q, u, id));
  }

  @Post(':id/remediation')
  @ApiZodBody(remediationInput)
  remediation(@CurrentUser() u: string, @Param('id', new ZodPipe(uuidParam)) id: string, @Body(new ZodPipe(remediationInput)) body: z.infer<typeof remediationInput>) {
    return this.db.tx((q) => this.svc.addRemediation(q, u, id, body));
  }

  @Post(':id/validation-request')
  @HttpCode(200)
  @ApiZodBody(validationRequest)
  requestValidation(@CurrentUser() u: string, @Param('id', new ZodPipe(uuidParam)) id: string, @Body(new ZodPipe(validationRequest)) body: z.infer<typeof validationRequest>) {
    return this.db.tx((q) => this.svc.requestValidation(q, u, id, body.note));
  }

  @Post(':id/validation')
  @HttpCode(200)
  @ApiZodBody(validationDecision)
  validate(@CurrentUser() u: string, @Param('id', new ZodPipe(uuidParam)) id: string, @Body(new ZodPipe(validationDecision)) body: z.infer<typeof validationDecision>) {
    return this.db.tx((q) => this.svc.validate(q, u, id, body));
  }

  @Post(':id/extensions')
  @ApiZodBody(extensionInput)
  extension(@CurrentUser() u: string, @Param('id', new ZodPipe(uuidParam)) id: string, @Body(new ZodPipe(extensionInput)) body: z.infer<typeof extensionInput>) {
    return this.db.tx((q) => this.svc.requestExtension(q, u, id, body));
  }

  @Post(':id/extensions/:extId/decision')
  @HttpCode(200)
  @ApiZodBody(extensionDecision)
  decideExtension(
    @CurrentUser() u: string,
    @Param('id', new ZodPipe(uuidParam)) id: string,
    @Param('extId', new ZodPipe(uuidParam)) extId: string,
    @Body(new ZodPipe(extensionDecision)) body: z.infer<typeof extensionDecision>,
  ) {
    return this.db.tx((q) => this.svc.decideExtension(q, u, id, extId, body));
  }

  @Patch(':id')
  @ApiZodBody(issueUpdate)
  update(@CurrentUser() u: string, @Param('id', new ZodPipe(uuidParam)) id: string, @Headers('if-match') ifMatch: string | undefined, @Body(new ZodPipe(issueUpdate)) body: z.infer<typeof issueUpdate>) {
    return this.db.tx((q) => this.svc.update(q, u, id, requireIfMatch(ifMatch), body));
  }
}

@Module({
  imports: [IamModule, CustomizingModule, NotificationsModule],
  controllers: [IssueController],
  providers: [IssueService],
  exports: [IssueService],
})
export class IssuesModule {}
