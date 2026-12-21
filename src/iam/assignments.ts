import { Body, Controller, Delete, Get, HttpCode, Injectable, Param, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiQuery, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { AuditService } from '../audit/audit.service.js';
import { SecurityEventService } from '../audit/security-event.service.js';
import { badRequest, notFound } from '../common/errors.js';
import { newId } from '../common/ids.js';
import { ApiZodBody, uuidParam, ZodPipe } from '../common/zod.js';
import { Db, Tx } from '../database/db.service.js';
import { assertDifferentActors } from './authz.service.js';
import { CurrentUser, RequirePermission } from './decorators.js';

export const assignSchema = z
  .object({
    userId: z.string().uuid(),
    roleId: z.string().uuid(),
    scopeOrgId: z.string().uuid(),
    includeChildren: z.boolean().default(true),
    validFrom: z.iso.date().optional(),
    validTo: z.iso.date().nullable().optional(),
  })
  .refine((a) => !a.validFrom || !a.validTo || a.validTo >= a.validFrom, { message: 'validTo must not be before validFrom' });
const listQuery = z.object({ userId: z.string().uuid().optional(), roleId: z.string().uuid().optional() });

export interface Assignment {
  id: string;
  userId: string;
  roleId: string;
  roleCode: string;
  scopeOrgId: string;
  includeChildren: boolean;
  validFrom: string;
  validTo: string | null;
}
const SELECT = `
  SELECT ur.id, ur.user_id, ur.role_id, r.code AS role_code, ur.scope_org_id, ur.include_children, ur.valid_from, ur.valid_to
    FROM user_role ur JOIN role r ON r.tenant_id = ur.tenant_id AND r.id = ur.role_id`;

@Injectable()
export class AssignmentService {
  constructor(
    private readonly audit: AuditService,
    private readonly events: SecurityEventService,
  ) {}

  /** `bootstrap` skips the self-assignment rule for the first tenant administrator only. */
  async assign(q: Tx, actor: string | null, input: z.infer<typeof assignSchema>, bootstrap = false): Promise<Assignment> {
    if (!bootstrap) assertDifferentActors(actor, input.userId, 'you cannot assign roles to yourself');
    // One connection per transaction, so these run one after another.
    const refs = await q.one<{ user: boolean; role: boolean; org: boolean }>(
      `SELECT EXISTS (SELECT 1 FROM app_user WHERE id = $1) AS user,
              EXISTS (SELECT 1 FROM role WHERE id = $2) AS role,
              EXISTS (SELECT 1 FROM org_unit WHERE id = $3) AS org`,
      [input.userId, input.roleId, input.scopeOrgId],
    );
    if (!refs?.user || !refs.role || !refs.org) throw badRequest('invalid_reference', 'User, role or org unit does not exist');
    const id = newId();
    await q.query(
      `INSERT INTO user_role (tenant_id, id, user_id, role_id, scope_org_id, include_children, valid_from, valid_to, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, coalesce($7::date, current_date), $8, $9)`,
      [q.tenantId, id, input.userId, input.roleId, input.scopeOrgId, input.includeChildren, input.validFrom ?? null, input.validTo ?? null, actor],
    );
    const row = (await q.one<Assignment>(`${SELECT} WHERE ur.id = $1`, [id]))!;
    await this.audit.record(q, { objectType: 'ROLE_ASSIGNMENT', objectId: id, action: 'create', after: { ...row } });
    await this.events.record(q, 'iam.role_assigned', { assignmentId: id, userId: row.userId, roleCode: row.roleCode, scopeOrgId: row.scopeOrgId });
    return row;
  }

  async revoke(q: Tx, actor: string, id: string): Promise<void> {
    const before = await q.one<Assignment>(`${SELECT} WHERE ur.id = $1`, [id]);
    if (!before) throw notFound('Role assignment');
    assertDifferentActors(actor, before.userId, 'you cannot remove your own roles');
    await q.query('DELETE FROM user_role WHERE id = $1', [id]);
    await this.audit.record(q, { objectType: 'ROLE_ASSIGNMENT', objectId: id, action: 'delete', before: { ...before } });
    await this.events.record(q, 'iam.role_revoked', { assignmentId: id, userId: before.userId, roleCode: before.roleCode });
  }

  list(q: Tx, filter: z.infer<typeof listQuery>) {
    return q.query<Assignment>(
      `${SELECT} WHERE ($1::uuid IS NULL OR ur.user_id = $1) AND ($2::uuid IS NULL OR ur.role_id = $2) ORDER BY ur.id`,
      [filter.userId ?? null, filter.roleId ?? null],
    );
  }
}

@ApiTags('Role assignments')
@ApiBearerAuth()
@Controller('role-assignments')
export class AssignmentController {
  constructor(
    private readonly db: Db,
    private readonly svc: AssignmentService,
  ) {}

  @Get()
  @ApiQuery({ name: 'userId', required: false })
  @ApiQuery({ name: 'roleId', required: false })
  @RequirePermission('IAM_ASSIGNMENT', 'DISPLAY', 'any')
  list(@Query(new ZodPipe(listQuery)) filter: z.infer<typeof listQuery>) {
    return this.db.tx((q) => this.svc.list(q, filter));
  }

  @Post()
  @ApiZodBody(assignSchema)
  @RequirePermission('IAM_ASSIGNMENT', 'CREATE')
  create(@CurrentUser() actor: string, @Body(new ZodPipe(assignSchema)) body: z.infer<typeof assignSchema>) {
    return this.db.tx((q) => this.svc.assign(q, actor, body));
  }

  @Delete(':id')
  @HttpCode(204)
  @RequirePermission('IAM_ASSIGNMENT', 'DELETE')
  async remove(@CurrentUser() actor: string, @Param('id', new ZodPipe(uuidParam)) id: string) {
    await this.db.tx((q) => this.svc.revoke(q, actor, id));
  }
}
