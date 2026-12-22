import { Body, Controller, Get, Headers, Injectable, Param, Patch, Post, Res } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { z } from 'zod';
import { AuditService } from '../audit/audit.service.js';
import { setEtag, requireIfMatch } from '../common/etag.js';
import { badRequest, notFound, preconditionFailed } from '../common/errors.js';
import { newId } from '../common/ids.js';
import { ApiZodBody, uuidParam, ZodPipe } from '../common/zod.js';
import { Db, Tx } from '../database/db.service.js';
import { AuthzService } from './authz.service.js';
import { CurrentUser, RequirePermission } from './decorators.js';

export const orgUnitTypes = ['legal_entity', 'business_unit', 'department', 'site', 'other'] as const;
const createSchema = z.object({
  parentId: z.string().uuid(),
  code: z.string().trim().min(1).max(40),
  name: z.string().trim().min(1).max(200),
  type: z.enum(orgUnitTypes),
  validFrom: z.iso.date().optional(),
});
// Kept in step with ENTITY_TYPES in compliance; drives which frameworks apply to a unit.
const entityTypes = z.array(z.enum(['company', 'listed_entity', 'sebi_regulated_entity', 'rbi_regulated_entity', 'insurer', 'data_fiduciary', 'india_body_corporate', 'eu_personal_data'])).max(8);
const updateSchema = z.object({
  name: z.string().trim().min(1).max(200).optional(),
  validTo: z.iso.date().nullable().optional(),
  entityTypes: entityTypes.optional(),
});

export interface OrgUnit {
  id: string;
  parentId: string | null;
  code: string;
  name: string;
  type: string;
  path: string;
  entityTypes: string[];
  validFrom: string;
  validTo: string | null;
  version: number;
}
const COLS = 'id, parent_id, code, name, type, path, entity_types, valid_from, valid_to, version';

@Injectable()
export class OrgUnitService {
  constructor(
    private readonly audit: AuditService,
    private readonly authz: AuthzService,
  ) {}

  get(q: Tx, id: string) {
    return q.one<OrgUnit>(`SELECT ${COLS} FROM org_unit WHERE id = $1`, [id]);
  }

  async createRoot(q: Tx, name: string): Promise<OrgUnit> {
    const id = newId();
    const row = (await q.one<OrgUnit>(
      `INSERT INTO org_unit (tenant_id, id, parent_id, code, name, type, path, created_by)
       VALUES ($1, $2, NULL, 'ROOT', $3, 'root', $4, $5) RETURNING ${COLS}`,
      [q.tenantId, id, name, `/${id}/`, q.userId],
    ))!;
    await this.audit.record(q, { objectType: 'ORG_UNIT', objectId: id, action: 'create', after: { ...row } });
    return row;
  }

  async create(q: Tx, actor: string, input: z.infer<typeof createSchema>): Promise<OrgUnit> {
    const parent = await this.get(q, input.parentId);
    if (!parent) throw badRequest('invalid_parent', 'The parent org unit does not exist');
    await this.authz.assert(q, actor, 'ORG_UNIT', 'CREATE', { orgUnitId: parent.id });
    const id = newId();
    const row = (await q.one<OrgUnit>(
      `INSERT INTO org_unit (tenant_id, id, parent_id, code, name, type, path, valid_from, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, coalesce($8::date, current_date), $9) RETURNING ${COLS}`,
      [q.tenantId, id, parent.id, input.code, input.name, input.type, `${parent.path}${id}/`, input.validFrom ?? null, actor],
    ))!;
    await this.audit.record(q, { objectType: 'ORG_UNIT', objectId: id, action: 'create', after: { ...row } });
    return row;
  }

  async update(q: Tx, actor: string, id: string, version: number, input: z.infer<typeof updateSchema>): Promise<OrgUnit> {
    const before = await this.get(q, id);
    if (!before) throw notFound('Org unit');
    await this.authz.assert(q, actor, 'ORG_UNIT', 'CHANGE', { orgUnitId: id });
    const row = await q.one<OrgUnit>(
      `UPDATE org_unit SET name = coalesce($3, name),
              valid_to = CASE WHEN $4::boolean THEN $5::date ELSE valid_to END, entity_types = coalesce($7::text[], entity_types),
              version = version + 1, updated_at = now(), updated_by = $6
        WHERE id = $1 AND version = $2 RETURNING ${COLS}`,
      [id, version, input.name ?? null, input.validTo !== undefined, input.validTo ?? null, actor, input.entityTypes ?? null],
    );
    if (!row) throw preconditionFailed();
    await this.audit.record(q, { objectType: 'ORG_UNIT', objectId: id, action: 'update', before: { ...before }, after: { ...row } });
    return row;
  }

  list(q: Tx) {
    return q.query<OrgUnit>(`SELECT ${COLS} FROM org_unit ORDER BY path`);
  }
}

@ApiTags('Org units')
@ApiBearerAuth()
@Controller('org-units')
export class OrgUnitController {
  constructor(
    private readonly db: Db,
    private readonly svc: OrgUnitService,
  ) {}

  @Get()
  @RequirePermission('ORG_UNIT', 'DISPLAY', 'any')
  list() {
    return this.db.tx((q) => this.svc.list(q));
  }

  @Get(':id')
  @RequirePermission('ORG_UNIT', 'DISPLAY', 'any')
  async get(@Param('id', new ZodPipe(uuidParam)) id: string, @Res({ passthrough: true }) res: Response) {
    const row = await this.db.tx((q) => this.svc.get(q, id));
    if (!row) throw notFound('Org unit');
    setEtag(res, row.version);
    return row;
  }

  /** Permission is checked against the parent org unit inside the service. */
  @Post()
  @ApiZodBody(createSchema)
  create(@CurrentUser() actor: string, @Body(new ZodPipe(createSchema)) body: z.infer<typeof createSchema>) {
    return this.db.tx((q) => this.svc.create(q, actor, body));
  }

  @Patch(':id')
  @ApiZodBody(updateSchema)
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
