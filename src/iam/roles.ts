import { Body, Controller, Delete, Get, Headers, HttpCode, Injectable, Param, Patch, Post, Res } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { z } from 'zod';
import { AuditService } from '../audit/audit.service.js';
import { SecurityEventService } from '../audit/security-event.service.js';
import { requireIfMatch, setEtag } from '../common/etag.js';
import { badRequest, conflict, forbidden, notFound, preconditionFailed } from '../common/errors.js';
import { newId } from '../common/ids.js';
import { ApiZodBody, uuidParam, ZodPipe } from '../common/zod.js';
import { Db, Tx } from '../database/db.service.js';
import { CurrentUser, RequirePermission } from './decorators.js';

const perm = z.object({ object: z.string().min(2).max(40), activity: z.string().min(2).max(20) });
const createSchema = z.object({
  code: z.string().regex(/^[A-Z][A-Z0-9_]{1,39}$/, 'Use upper case letters, digits and underscores'),
  name: z.string().trim().min(1).max(200),
  permissions: z.array(perm).max(500).default([]),
});
const updateSchema = z.object({
  name: z.string().trim().min(1).max(200).optional(),
  permissions: z.array(perm).max(500).optional(),
});

export interface Role {
  id: string;
  code: string;
  name: string;
  isSystem: boolean;
  version: number;
  permissions: { object: string; activity: string }[];
}

const SELECT_ROLE = `
  SELECT r.id, r.code, r.name, r.is_system, r.version,
         coalesce((SELECT json_agg(json_build_object('object', p.object_code, 'activity', p.activity)
                                   ORDER BY p.object_code, p.activity)
                     FROM role_permission rp JOIN permission p ON p.id = rp.permission_id
                    WHERE rp.tenant_id = r.tenant_id AND rp.role_id = r.id), '[]') AS permissions
    FROM role r`;

@Injectable()
export class RoleService {
  constructor(
    private readonly audit: AuditService,
    private readonly events: SecurityEventService,
  ) {}

  get(q: Tx, id: string) {
    return q.one<Role>(`${SELECT_ROLE} WHERE r.id = $1`, [id]);
  }
  getByCode(q: Tx, code: string) {
    return q.one<Role>(`${SELECT_ROLE} WHERE r.code = $1`, [code]);
  }
  list(q: Tx) {
    return q.query<Role>(`${SELECT_ROLE} ORDER BY r.code`);
  }

  /** Creates a role. `system` is used only at tenant bootstrap. */
  async create(q: Tx, actor: string | null, input: z.infer<typeof createSchema>, system = false): Promise<Role> {
    const ids = await this.resolvePermissions(q, input.permissions);
    const id = newId();
    await q.query('INSERT INTO role (tenant_id, id, code, name, is_system, created_by) VALUES ($1, $2, $3, $4, $5, $6)', [
      q.tenantId,
      id,
      input.code,
      input.name,
      system,
      actor,
    ]);
    await this.setPermissions(q, id, ids);
    const row = (await this.get(q, id))!;
    await this.audit.record(q, { objectType: 'ROLE', objectId: id, action: 'create', after: { ...row } });
    return row;
  }

  async update(q: Tx, actor: string, id: string, version: number, input: z.infer<typeof updateSchema>): Promise<Role> {
    const before = await this.get(q, id);
    if (!before) throw notFound('Role');
    if (before.isSystem) throw forbidden('System roles cannot be changed; copy them into a new role instead');
    const ok = await q.one(
      'UPDATE role SET name = coalesce($3, name), version = version + 1, updated_at = now(), updated_by = $4 WHERE id = $1 AND version = $2 RETURNING id',
      [id, version, input.name ?? null, actor],
    );
    if (!ok) throw preconditionFailed();
    if (input.permissions) {
      await this.setPermissions(q, id, await this.resolvePermissions(q, input.permissions));
      await this.events.record(q, 'iam.role_permissions_changed', { roleId: id, code: before.code });
    }
    const row = (await this.get(q, id))!;
    await this.audit.record(q, { objectType: 'ROLE', objectId: id, action: 'update', before: { ...before }, after: { ...row } });
    return row;
  }

  async remove(q: Tx, id: string): Promise<void> {
    const before = await this.get(q, id);
    if (!before) throw notFound('Role');
    if (before.isSystem) throw forbidden('System roles cannot be deleted');
    if (await q.one('SELECT 1 FROM user_role WHERE role_id = $1 LIMIT 1', [id])) {
      throw conflict('role_in_use', 'Remove all assignments of this role first');
    }
    await q.query('DELETE FROM role WHERE id = $1', [id]);
    await this.audit.record(q, { objectType: 'ROLE', objectId: id, action: 'delete', before: { ...before } });
  }

  private async resolvePermissions(q: Tx, perms: { object: string; activity: string }[]): Promise<string[]> {
    if (perms.length === 0) return [];
    const rows = await q.query<{ id: string; objectCode: string; activity: string }>(
      `SELECT p.id, p.object_code, p.activity FROM permission p
         JOIN unnest($1::text[], $2::text[]) AS w(o, a) ON w.o = p.object_code AND w.a = p.activity`,
      [perms.map((p) => p.object), perms.map((p) => p.activity)],
    );
    const found = new Set(rows.map((r) => `${r.objectCode}/${r.activity}`));
    const unknown = perms.map((p) => `${p.object}/${p.activity}`).filter((k) => !found.has(k));
    if (unknown.length) throw badRequest('unknown_permission', 'Some permissions do not exist', { unknown: [...new Set(unknown)] });
    return [...new Set(rows.map((r) => r.id))];
  }

  private async setPermissions(q: Tx, roleId: string, permissionIds: string[]): Promise<void> {
    await q.query('DELETE FROM role_permission WHERE role_id = $1', [roleId]);
    if (permissionIds.length) {
      await q.query(
        'INSERT INTO role_permission (tenant_id, role_id, permission_id) SELECT $1, $2, unnest($3::uuid[])',
        [q.tenantId, roleId, permissionIds],
      );
    }
  }
}

@ApiTags('Roles')
@ApiBearerAuth()
@Controller('roles')
export class RoleController {
  constructor(
    private readonly db: Db,
    private readonly svc: RoleService,
  ) {}

  @Get()
  @RequirePermission('IAM_ROLE', 'DISPLAY', 'any')
  list() {
    return this.db.tx((q) => this.svc.list(q));
  }

  @Get('catalog')
  @RequirePermission('IAM_ROLE', 'DISPLAY', 'any')
  catalog() {
    return this.db.tx((q) => q.query('SELECT object_code AS object, activity, description FROM permission ORDER BY 1, 2'));
  }

  @Get(':id')
  @RequirePermission('IAM_ROLE', 'DISPLAY', 'any')
  async get(@Param('id', new ZodPipe(uuidParam)) id: string, @Res({ passthrough: true }) res: Response) {
    const row = await this.db.tx((q) => this.svc.get(q, id));
    if (!row) throw notFound('Role');
    setEtag(res, row.version);
    return row;
  }

  @Post()
  @ApiZodBody(createSchema)
  @RequirePermission('IAM_ROLE', 'CREATE')
  create(@CurrentUser() actor: string, @Body(new ZodPipe(createSchema)) body: z.infer<typeof createSchema>) {
    return this.db.tx((q) => this.svc.create(q, actor, body));
  }

  @Patch(':id')
  @ApiZodBody(updateSchema)
  @RequirePermission('IAM_ROLE', 'CHANGE')
  async update(
    @CurrentUser() actor: string,
    @Param('id', new ZodPipe(uuidParam)) id: string,
    @Headers('if-match') ifMatch: string | undefined,
    @Body(new ZodPipe(updateSchema)) body: z.infer<typeof updateSchema>,
    @Res({ passthrough: true }) res: Response,
  ) {
    const version = requireIfMatch(ifMatch);
    const row = await this.db.tx((q) => this.svc.update(q, actor, id, version, body));
    setEtag(res, row.version);
    return row;
  }

  @Delete(':id')
  @HttpCode(204)
  @RequirePermission('IAM_ROLE', 'DELETE')
  async remove(@Param('id', new ZodPipe(uuidParam)) id: string) {
    await this.db.tx((q) => this.svc.remove(q, id));
  }
}
