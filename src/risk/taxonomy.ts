import { Body, Controller, Get, Headers, Injectable, Param, Patch, Post, Query, Res } from '@nestjs/common';
import { ApiBearerAuth, ApiQuery, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { z } from 'zod';
import { AuditService } from '../audit/audit.service.js';
import { requireIfMatch, setEtag } from '../common/etag.js';
import { badRequest, notFound, preconditionFailed } from '../common/errors.js';
import { newId } from '../common/ids.js';
import { ApiZodBody, uuidParam, ZodPipe } from '../common/zod.js';
import { Db, Tx } from '../database/db.service.js';
import { AuthzService } from '../iam/authz.service.js';
import { CurrentUser, RequirePermission } from '../iam/decorators.js';

const code = z.string().regex(/^[A-Z][A-Z0-9_]{1,39}$/);

// ---------- risk categories ----------
const categoryCreate = z.object({ code, name: z.string().trim().min(1).max(200), parentId: z.string().uuid().nullable().default(null), description: z.string().max(2000).optional() });
const categoryUpdate = z.object({ name: z.string().trim().min(1).max(200).optional(), description: z.string().max(2000).nullable().optional(), active: z.boolean().optional() });

export interface Category { id: string; parentId: string | null; code: string; name: string; description: string | null; source: string; active: boolean; version: number; depth: number; path: string[] }

@Injectable()
export class TaxonomyService {
  constructor(private readonly audit: AuditService) {}

  /** The category tree in display order, each row with its depth and code path. */
  tree(q: Tx) {
    return q.query<Category>(`
      WITH RECURSIVE t AS (
        SELECT id, parent_id, code, name, description, source, active, version, 0 AS depth, ARRAY[code] AS path
          FROM risk_category WHERE parent_id IS NULL
        UNION ALL
        SELECT c.id, c.parent_id, c.code, c.name, c.description, c.source, c.active, c.version, t.depth + 1, t.path || c.code
          FROM risk_category c JOIN t ON c.parent_id = t.id
      ) SELECT * FROM t ORDER BY path`);
  }

  /** The category and all its descendants, used for filtering by a branch of the taxonomy. */
  async descendants(q: Tx, id: string): Promise<string[]> {
    const rows = await q.query<{ id: string }>(
      `WITH RECURSIVE d AS (SELECT id FROM risk_category WHERE id = $1 UNION ALL SELECT c.id FROM risk_category c JOIN d ON c.parent_id = d.id) SELECT id FROM d`,
      [id],
    );
    return rows.map((r) => r.id);
  }

  async create(q: Tx, input: z.infer<typeof categoryCreate>) {
    if (input.parentId && !(await q.one('SELECT 1 FROM risk_category WHERE id = $1', [input.parentId]))) throw badRequest('invalid_parent', 'Parent category does not exist');
    const id = newId();
    const row = (await q.one<Category>(
      'INSERT INTO risk_category (tenant_id, id, parent_id, code, name, description) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id, parent_id, code, name, description, source, active, version',
      [q.tenantId, id, input.parentId, input.code, input.name, input.description ?? null],
    ))!;
    await this.audit.record(q, { objectType: 'RISK_CATEGORY', objectId: id, action: 'create', after: { ...row } });
    return row;
  }

  /** Driver and impact categories: flat lists with a code, a name and, for impacts, a unit. */
  async createSimple(q: Tx, table: 'driver_category' | 'impact_category', input: { code: string; name: string; unit?: string }) {
    const id = newId();
    const unit = table === 'impact_category' ? (input.unit ?? 'rating') : undefined;
    const row = (await q.one(
      table === 'impact_category'
        ? 'INSERT INTO impact_category (tenant_id, id, code, name, unit) VALUES ($1, $2, $3, $4, $5) RETURNING id, code, name, unit, active'
        : 'INSERT INTO driver_category (tenant_id, id, code, name) VALUES ($1, $2, $3, $4) RETURNING id, code, name, active',
      [q.tenantId, id, input.code, input.name, ...(unit ? [unit] : [])],
    ))!;
    await this.audit.record(q, { objectType: table.toUpperCase(), objectId: id, action: 'create', after: { ...row } });
    return row;
  }

  /** Codes never change, so reports keep their meaning; categories are retired, not deleted. */
  async update(q: Tx, id: string, version: number, input: z.infer<typeof categoryUpdate>) {
    const before = await q.one<Category>('SELECT id, parent_id, code, name, description, source, active, version FROM risk_category WHERE id = $1', [id]);
    if (!before) throw notFound('Category');
    const row = await q.one<Category>(
      `UPDATE risk_category SET name = coalesce($3, name), description = CASE WHEN $4 THEN $5 ELSE description END,
              active = coalesce($6, active), version = version + 1, updated_at = now()
        WHERE id = $1 AND version = $2 RETURNING id, parent_id, code, name, description, source, active, version`,
      [id, version, input.name ?? null, input.description !== undefined, input.description ?? null, input.active ?? null],
    );
    if (!row) throw preconditionFailed();
    await this.audit.record(q, { objectType: 'RISK_CATEGORY', objectId: id, action: 'update', before: { ...before }, after: { ...row } });
    return row;
  }
}

const simpleCategory = z.object({ code, name: z.string().trim().min(1).max(200) });
const impactCategory = simpleCategory.extend({ unit: z.enum(['currency', 'count', 'days', 'rating']).default('rating') });

// ---------- objectives ----------
const objectiveCreate = z.object({
  code: z.string().trim().min(1).max(40),
  name: z.string().trim().min(1).max(300),
  description: z.string().max(4000).optional(),
  orgUnitId: z.string().uuid(),
  parentId: z.string().uuid().nullable().default(null),
  ownerId: z.string().uuid().nullable().default(null),
  periodStart: z.iso.date().optional(),
  periodEnd: z.iso.date().optional(),
});
// No defaults here: a PATCH changes only what it sends.
const objectiveUpdate = z.object({
  name: z.string().trim().min(1).max(300).optional(),
  description: z.string().max(4000).optional(),
  ownerId: z.string().uuid().optional(),
  periodStart: z.iso.date().optional(),
  periodEnd: z.iso.date().optional(),
  status: z.enum(['active', 'retired']).optional(),
});
const OCOLS = 'id, parent_id, org_unit_id, code, name, description, owner_id, period_start, period_end, status, version';

@Injectable()
export class ObjectiveService {
  constructor(
    private readonly audit: AuditService,
    private readonly authz: AuthzService,
  ) {}

  list(q: Tx, orgUnitId?: string) {
    return q.query(`SELECT ${OCOLS} FROM objective WHERE ($1::uuid IS NULL OR org_unit_id = $1) ORDER BY code`, [orgUnitId ?? null]);
  }

  async create(q: Tx, actor: string, input: z.infer<typeof objectiveCreate>) {
    await this.authz.assert(q, actor, 'OBJECTIVE', 'CHANGE', { orgUnitId: input.orgUnitId });
    const id = newId();
    const row = (await q.one<{ id: string }>(
      `INSERT INTO objective (tenant_id, id, parent_id, org_unit_id, code, name, description, owner_id, period_start, period_end, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) RETURNING ${OCOLS}`,
      [q.tenantId, id, input.parentId, input.orgUnitId, input.code, input.name, input.description ?? null, input.ownerId, input.periodStart ?? null, input.periodEnd ?? null, actor],
    ))!;
    await this.audit.record(q, { objectType: 'OBJECTIVE', objectId: id, action: 'create', after: { ...row } });
    return row;
  }

  async update(q: Tx, actor: string, id: string, version: number, input: z.infer<typeof objectiveUpdate>) {
    const before = await q.one<Record<string, unknown> & { orgUnitId: string }>(`SELECT ${OCOLS} FROM objective WHERE id = $1`, [id]);
    if (!before) throw notFound('Objective');
    await this.authz.assert(q, actor, 'OBJECTIVE', 'CHANGE', { orgUnitId: before.orgUnitId });
    const row = await q.one(
      `UPDATE objective SET name = coalesce($3, name), description = coalesce($4, description), owner_id = coalesce($5, owner_id),
              period_start = coalesce($6, period_start), period_end = coalesce($7, period_end), status = coalesce($8, status),
              version = version + 1, updated_at = now(), updated_by = $9
        WHERE id = $1 AND version = $2 RETURNING ${OCOLS}`,
      [id, version, input.name ?? null, input.description ?? null, input.ownerId ?? null, input.periodStart ?? null, input.periodEnd ?? null, input.status ?? null, actor],
    );
    if (!row) throw preconditionFailed();
    await this.audit.record(q, { objectType: 'OBJECTIVE', objectId: id, action: 'update', before, after: { ...row } });
    return row;
  }
}

@ApiTags('Taxonomy and objectives')
@ApiBearerAuth()
@Controller()
export class TaxonomyController {
  constructor(
    private readonly db: Db,
    private readonly taxonomy: TaxonomyService,
    private readonly objectives: ObjectiveService,
  ) {}

  @Get('risk-categories')
  categories() {
    return this.db.tx((q) => this.taxonomy.tree(q));
  }

  @Post('risk-categories')
  @ApiZodBody(categoryCreate)
  @RequirePermission('CONFIG', 'CHANGE')
  createCategory(@Body(new ZodPipe(categoryCreate)) body: z.infer<typeof categoryCreate>) {
    return this.db.tx((q) => this.taxonomy.create(q, body));
  }

  @Patch('risk-categories/:id')
  @ApiZodBody(categoryUpdate)
  @RequirePermission('CONFIG', 'CHANGE')
  async updateCategory(
    @Param('id', new ZodPipe(uuidParam)) id: string,
    @Headers('if-match') ifMatch: string | undefined,
    @Body(new ZodPipe(categoryUpdate)) body: z.infer<typeof categoryUpdate>,
    @Res({ passthrough: true }) res: Response,
  ) {
    const row = await this.db.tx((q) => this.taxonomy.update(q, id, requireIfMatch(ifMatch), body));
    setEtag(res, row.version);
    return row;
  }

  @Get('driver-categories')
  drivers() {
    return this.db.tx((q) => q.query('SELECT id, code, name, active FROM driver_category ORDER BY code'));
  }

  @Post('driver-categories')
  @ApiZodBody(simpleCategory)
  @RequirePermission('CONFIG', 'CHANGE')
  createDriver(@Body(new ZodPipe(simpleCategory)) body: z.infer<typeof simpleCategory>) {
    return this.db.tx((q) => this.taxonomy.createSimple(q, 'driver_category', body));
  }

  @Post('impact-categories')
  @ApiZodBody(impactCategory)
  @RequirePermission('CONFIG', 'CHANGE')
  createImpact(@Body(new ZodPipe(impactCategory)) body: z.infer<typeof impactCategory>) {
    return this.db.tx((q) => this.taxonomy.createSimple(q, 'impact_category', body));
  }

  @Get('impact-categories')
  impacts() {
    return this.db.tx((q) => q.query('SELECT id, code, name, unit, active FROM impact_category ORDER BY code'));
  }

  @Get('objectives')
  @ApiQuery({ name: 'orgUnitId', required: false })
  @RequirePermission('OBJECTIVE', 'DISPLAY', 'any')
  listObjectives(@Query('orgUnitId', new ZodPipe(uuidParam.optional())) orgUnitId?: string) {
    return this.db.tx((q) => this.objectives.list(q, orgUnitId));
  }

  @Post('objectives')
  @ApiZodBody(objectiveCreate)
  createObjective(@CurrentUser() actor: string, @Body(new ZodPipe(objectiveCreate)) body: z.infer<typeof objectiveCreate>) {
    return this.db.tx((q) => this.objectives.create(q, actor, body));
  }

  @Patch('objectives/:id')
  @ApiZodBody(objectiveUpdate)
  async updateObjective(
    @CurrentUser() actor: string,
    @Param('id', new ZodPipe(uuidParam)) id: string,
    @Headers('if-match') ifMatch: string | undefined,
    @Body(new ZodPipe(objectiveUpdate)) body: z.infer<typeof objectiveUpdate>,
  ) {
    return this.db.tx((q) => this.objectives.update(q, actor, id, requireIfMatch(ifMatch), body));
  }
}
