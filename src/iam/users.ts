import { Body, Controller, Get, Headers, Injectable, Param, Patch, Post, Query, Res } from '@nestjs/common';
import { ApiBearerAuth, ApiQuery, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { z } from 'zod';
import { AuditService } from '../audit/audit.service.js';
import { SecurityEventService } from '../audit/security-event.service.js';
import { requireIfMatch, setEtag } from '../common/etag.js';
import { badRequest, notFound, preconditionFailed } from '../common/errors.js';
import { newId } from '../common/ids.js';
import { decodeCursor, pageQuery, PageQuery, toPage } from '../common/paging.js';
import { ApiCursorQuery, ApiZodBody, uuidParam, ZodPipe } from '../common/zod.js';
import { Db, Tx } from '../database/db.service.js';
import { CurrentUser, RequirePermission } from './decorators.js';

export const createUserSchema = z.object({
  idpSubject: z.string().trim().min(1).max(200),
  email: z.string().trim().toLowerCase().email().max(254),
  name: z.string().trim().min(1).max(200),
  orgUnitId: z.string().uuid(),
});
const updateSchema = z.object({
  name: z.string().trim().min(1).max(200).optional(),
  orgUnitId: z.string().uuid().optional(),
  status: z.enum(['active', 'inactive']).optional(),
});

export interface User {
  id: string;
  idpSubject: string;
  email: string;
  name: string;
  orgUnitId: string;
  status: string;
  version: number;
}
const COLS = 'id, idp_subject, email, name, org_unit_id, status, version';

@Injectable()
export class UserService {
  constructor(
    private readonly audit: AuditService,
    private readonly events: SecurityEventService,
  ) {}

  get(q: Tx, id: string) {
    return q.one<User>(`SELECT ${COLS} FROM app_user WHERE id = $1`, [id]);
  }

  async create(q: Tx, actor: string | null, input: z.infer<typeof createUserSchema>): Promise<User> {
    if (!(await q.one('SELECT 1 FROM org_unit WHERE id = $1', [input.orgUnitId]))) {
      throw badRequest('invalid_org_unit', 'The org unit does not exist');
    }
    const id = newId();
    const row = (await q.one<User>(
      `INSERT INTO app_user (tenant_id, id, idp_subject, email, name, org_unit_id, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING ${COLS}`,
      [q.tenantId, id, input.idpSubject, input.email, input.name, input.orgUnitId, actor],
    ))!;
    await this.audit.record(q, { objectType: 'USER', objectId: id, action: 'create', after: { ...row } });
    return row;
  }

  async update(q: Tx, actor: string, id: string, version: number, input: z.infer<typeof updateSchema>): Promise<User> {
    const before = await this.get(q, id);
    if (!before) throw notFound('User');
    if (input.orgUnitId && !(await q.one('SELECT 1 FROM org_unit WHERE id = $1', [input.orgUnitId]))) {
      throw badRequest('invalid_org_unit', 'The org unit does not exist');
    }
    const row = await q.one<User>(
      `UPDATE app_user SET name = coalesce($3, name), org_unit_id = coalesce($4, org_unit_id), status = coalesce($5, status),
              version = version + 1, updated_at = now(), updated_by = $6
        WHERE id = $1 AND version = $2 RETURNING ${COLS}`,
      [id, version, input.name ?? null, input.orgUnitId ?? null, input.status ?? null, actor],
    );
    if (!row) throw preconditionFailed();
    await this.audit.record(q, { objectType: 'USER', objectId: id, action: 'update', before: { ...before }, after: { ...row } });
    if (before.status !== row.status) await this.events.record(q, 'iam.user_status_changed', { userId: id, status: row.status });
    return row;
  }

  async list(q: Tx, page: PageQuery) {
    const rows = await q.query<User>(`SELECT ${COLS} FROM app_user WHERE ($1::uuid IS NULL OR id > $1) ORDER BY id LIMIT $2`, [
      decodeCursor(page.cursor),
      page.limit + 1,
    ]);
    return toPage(rows, page.limit);
  }
}

@ApiTags('Users')
@ApiBearerAuth()
@Controller('users')
export class UserController {
  constructor(
    private readonly db: Db,
    private readonly svc: UserService,
  ) {}

  @Get()
  @ApiCursorQuery()
  @RequirePermission('IAM_USER', 'DISPLAY', 'any')
  list(@Query(new ZodPipe(pageQuery)) page: PageQuery) {
    return this.db.tx((q) => this.svc.list(q, page));
  }

  @Get(':id')
  @RequirePermission('IAM_USER', 'DISPLAY', 'any')
  async get(@Param('id', new ZodPipe(uuidParam)) id: string, @Res({ passthrough: true }) res: Response) {
    const row = await this.db.tx((q) => this.svc.get(q, id));
    if (!row) throw notFound('User');
    setEtag(res, row.version);
    return row;
  }

  @Post()
  @ApiZodBody(createUserSchema)
  @RequirePermission('IAM_USER', 'CREATE')
  create(@CurrentUser() actor: string, @Body(new ZodPipe(createUserSchema)) body: z.infer<typeof createUserSchema>) {
    return this.db.tx((q) => this.svc.create(q, actor, body));
  }

  @Patch(':id')
  @ApiZodBody(updateSchema)
  @RequirePermission('IAM_USER', 'CHANGE')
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
}

export const peopleQuery = z
  .object({
    q: z.string().trim().min(2).max(100).optional(),
    ids: z
      .string()
      .max(37 * 100)
      .transform((v) => v.split(',').filter(Boolean))
      .pipe(z.array(z.string().uuid()).max(100))
      .optional(),
  })
  .refine((v) => v.q || v.ids?.length, 'Give q (at least 2 characters) or ids');

/**
 * People directory: names and emails of active colleagues, for pickers (delegate, owner, recipient) and for
 * showing who did what. Any signed-in user; never more than 20 search results, so it can't be used to page through everyone.
 */
@ApiTags('Users')
@ApiBearerAuth()
@Controller('people')
export class PeopleController {
  constructor(private readonly db: Db) {}

  @Get()
  @ApiQuery({ name: 'q', required: false, description: 'Part of a name or email, at least 2 characters' })
  @ApiQuery({ name: 'ids', required: false, description: 'Comma-separated user ids (up to 100), to show names' })
  find(@Query(new ZodPipe(peopleQuery)) f: z.infer<typeof peopleQuery>) {
    return this.db.tx((q) =>
      f.ids?.length
        ? q.query<{ id: string; name: string; email: string; status: string }>('SELECT id, name, email, status FROM app_user WHERE id = ANY($1::uuid[]) ORDER BY name', [f.ids])
        : q.query<{ id: string; name: string; email: string; status: string }>(
            `SELECT id, name, email, status FROM app_user
              WHERE status = 'active' AND erased_at IS NULL AND (name ILIKE $1 OR email ILIKE $1)
              ORDER BY name LIMIT 20`,
            [`%${f.q!.replace(/[\\%_]/g, (c) => `\\${c}`)}%`],
          ),
    );
  }
}
