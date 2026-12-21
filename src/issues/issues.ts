import { Body, Controller, Get, Headers, Injectable, Module, Param, Patch, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { AuditService } from '../audit/audit.service.js';
import { requireIfMatch } from '../common/etag.js';
import { badRequest, notFound, preconditionFailed } from '../common/errors.js';
import { newId } from '../common/ids.js';
import { ApiZodBody, uuidParam, ZodPipe } from '../common/zod.js';
import { Db, Tx } from '../database/db.service.js';
import { CustomizingModule, NumberRangeService } from '../customizing/customizing.js';
import { AuthzService, coversOrg } from '../iam/authz.service.js';
import { CurrentUser } from '../iam/decorators.js';
import { IamModule } from '../iam/iam.module.js';
import { NotificationService, NotificationsModule } from '../notifications/notifications.js';

export type IssueSource = 'control_test' | 'kri' | 'incident' | 'audit' | 'self_identified' | 'attestation';
const severity = z.enum(['low', 'medium', 'high', 'critical']);
const issueCreate = z.object({
  title: z.string().trim().min(3).max(300),
  description: z.string().max(8000).optional(),
  severity,
  orgUnitId: z.string().uuid(),
  ownerId: z.string().uuid(),
  dueDate: z.iso.date().optional(),
});
// B3 keeps issue changes simple; B4 adds remediation plans and validation before closure.
const issueUpdate = z.object({
  title: z.string().trim().min(3).max(300).optional(),
  description: z.string().max(8000).optional(),
  severity: severity.optional(),
  ownerId: z.string().uuid().optional(),
  dueDate: z.iso.date().optional(),
  status: z.enum(['open', 'in_progress']).optional(),
});
const listQuery = z.object({ status: z.enum(['open', 'in_progress', 'pending_validation', 'closed']).optional(), sourceType: z.string().optional() });

const COLS = 'i.id, i.issue_no, i.source_type, i.source_id, i.title, i.description, i.severity, i.org_unit_id, i.owner_id, i.due_date, i.status, i.version, i.created_at';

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

  async get(q: Tx, user: string, id: string) {
    const i = await q.one<{ orgUnitId: string; ownerId: string; version: number }>(`SELECT ${COLS} FROM issue i WHERE i.id = $1 AND (i.owner_id = $2 OR ${coversOrg('ISSUE', 'DISPLAY', 'i.org_unit_id', '$2')})`, [id, user]);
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
        WHERE id = $1 AND version = $2 AND status <> 'closed' RETURNING id`,
      [id, version, input.title ?? null, input.description ?? null, input.severity ?? null, input.ownerId ?? null, input.dueDate ?? null, input.status ?? null],
    );
    if (!row) throw preconditionFailed();
    const after = await this.get(q, actor, id);
    await this.audit.record(q, { objectType: 'ISSUE', objectId: id, action: 'update', before: { ...before }, after: { ...after } });
    return after;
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

  @Get(':id')
  get(@CurrentUser() u: string, @Param('id', new ZodPipe(uuidParam)) id: string) {
    return this.db.tx((q) => this.svc.get(q, u, id));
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
