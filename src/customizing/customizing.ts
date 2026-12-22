import { Body, Controller, Get, Headers, Injectable, Module, Param, Patch, Post, Put, Res } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { z } from 'zod';
import { AuditService } from '../audit/audit.service.js';
import { requireIfMatch, setEtag } from '../common/etag.js';
import { badRequest, notFound, preconditionFailed } from '../common/errors.js';
import { newId } from '../common/ids.js';
import { ApiZodBody, uuidParam, ZodPipe } from '../common/zod.js';
import { Db, Tx } from '../database/db.service.js';
import { CurrentUser, RequirePermission } from '../iam/decorators.js';
import { FieldDef, validateExt } from './custom-fields.validate.js';

const objectType = z.string().regex(/^[A-Z][A-Z0-9_]{1,39}$/);

// ---------- number ranges ----------
const rangeSchema = z.object({
  prefix: z.string().regex(/^[A-Z]{1,6}-?$/),
  padding: z.number().int().min(1).max(12).default(6),
  nextValue: z.number().int().positive().optional(),
});

@Injectable()
export class NumberRangeService {
  /** Draws the next human-readable number (e.g. R-000123). The row lock serialises concurrent callers. */
  async next(q: Tx, objectType: string): Promise<string> {
    const r = await q.one<{ prefix: string; padding: number; value: string }>(
      `UPDATE number_range SET next_value = next_value + 1, updated_at = now()
        WHERE object_type = $1 RETURNING prefix, padding, next_value - 1 AS value`,
      [objectType],
    );
    if (!r) throw badRequest('number_range_missing', `No number range is configured for ${objectType}`);
    return `${r.prefix}${r.value.padStart(r.padding, '0')}`;
  }

  list(q: Tx) {
    return q.query('SELECT object_type, prefix, next_value, padding FROM number_range ORDER BY object_type');
  }

  async upsert(q: Tx, type: string, input: z.infer<typeof rangeSchema>) {
    const before = await q.one<{ nextValue: string }>('SELECT next_value FROM number_range WHERE object_type = $1', [type]);
    if (before && input.nextValue !== undefined && input.nextValue < Number(before.nextValue)) {
      throw badRequest('number_range_backwards', 'A number range can only move forward, so numbers are never reused');
    }
    const row = (await q.one(
      `INSERT INTO number_range (tenant_id, object_type, prefix, padding, next_value) VALUES ($1, $2, $3, $4, coalesce($5, 1))
       ON CONFLICT (tenant_id, object_type) DO UPDATE
         SET prefix = EXCLUDED.prefix, padding = EXCLUDED.padding,
             next_value = coalesce($5, number_range.next_value), updated_at = now()
       RETURNING object_type, prefix, next_value, padding`,
      [q.tenantId, type, input.prefix, input.padding, input.nextValue ?? null],
    ))!;
    return row;
  }
}

// ---------- custom fields ----------
const fieldCreate = z
  .object({
    objectType,
    key: z.string().regex(/^[a-z][a-z0-9_]{1,39}$/),
    label: z.string().trim().min(1).max(120),
    dataType: z.enum(['text', 'number', 'date', 'boolean', 'select']),
    required: z.boolean().default(false),
    options: z.array(z.string().trim().min(1).max(120)).max(200).default([]),
  })
  .refine((f) => f.dataType !== 'select' || f.options.length > 0, { message: 'A select field needs options', path: ['options'] });
const fieldUpdate = z.object({
  label: z.string().trim().min(1).max(120).optional(),
  required: z.boolean().optional(),
  options: z.array(z.string().trim().min(1).max(120)).max(200).optional(),
  active: z.boolean().optional(),
});

interface FieldRow extends FieldDef {
  id: string;
  objectType: string;
  version: number;
}
const FCOLS = 'id, object_type, key, label, data_type, required, options, active, version';

@Injectable()
export class CustomFieldService {
  constructor(private readonly audit: AuditService) {}

  list(q: Tx, type?: string) {
    return q.query<FieldRow>(`SELECT ${FCOLS} FROM custom_field_def WHERE ($1::text IS NULL OR object_type = $1) ORDER BY object_type, key`, [
      type ?? null,
    ]);
  }

  async create(q: Tx, actor: string, input: z.infer<typeof fieldCreate>) {
    const id = newId();
    const row = (await q.one<FieldRow>(
      `INSERT INTO custom_field_def (tenant_id, id, object_type, key, label, data_type, required, options, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING ${FCOLS}`,
      [q.tenantId, id, input.objectType, input.key, input.label, input.dataType, input.required, JSON.stringify(input.options), actor],
    ))!;
    await this.audit.record(q, { objectType: 'CUSTOM_FIELD_DEF', objectId: id, action: 'create', after: { ...row } });
    return row;
  }

  /** Key and data type never change once defined, so stored values stay valid. */
  async update(q: Tx, actor: string, id: string, version: number, input: z.infer<typeof fieldUpdate>) {
    const before = await q.one<FieldRow>(`SELECT ${FCOLS} FROM custom_field_def WHERE id = $1`, [id]);
    if (!before) throw notFound('Custom field');
    if (before.dataType === 'select' && input.options && input.options.length === 0) {
      throw badRequest('validation_failed', 'A select field needs options');
    }
    const row = await q.one<FieldRow>(
      `UPDATE custom_field_def SET label = coalesce($3, label), required = coalesce($4, required),
              options = coalesce($5::jsonb, options), active = coalesce($6, active),
              version = version + 1, updated_at = now(), updated_by = $7
        WHERE id = $1 AND version = $2 RETURNING ${FCOLS}`,
      [id, version, input.label ?? null, input.required ?? null, input.options ? JSON.stringify(input.options) : null, input.active ?? null, actor],
    );
    if (!row) throw preconditionFailed();
    await this.audit.record(q, { objectType: 'CUSTOM_FIELD_DEF', objectId: id, action: 'update', before: { ...before }, after: { ...row } });
    return row;
  }

  /** Throws a 400 listing every invalid custom value. Used by every module that stores `ext`. */
  async assertValid(q: Tx, type: string, ext: Record<string, unknown> | null | undefined) {
    const errors = validateExt(await this.list(q, type), ext);
    if (errors.length) throw badRequest('validation_failed', 'Custom field values are not valid', { errors });
  }
}

// ---------- UI metadata ----------
interface StandardField {
  key: string;
  label: string;
  dataType: string;
  required: boolean;
  readOnly?: boolean;
  options?: string[];
}
/** Standard fields per object. Each milestone adds its objects here, so forms stay metadata-driven. */
export const STANDARD_FIELDS: Record<string, StandardField[]> = {
  RISK: [
    { key: 'riskNo', label: 'Risk number', dataType: 'text', required: false, readOnly: true },
    { key: 'title', label: 'Title', dataType: 'text', required: true },
    { key: 'description', label: 'Description', dataType: 'text', required: false },
    { key: 'orgUnitId', label: 'Org unit', dataType: 'reference', required: true },
    { key: 'categoryId', label: 'Category', dataType: 'reference', required: true },
    { key: 'ownerId', label: 'Owner', dataType: 'reference', required: true },
    { key: 'status', label: 'Status', dataType: 'select', required: false, readOnly: true, options: ['draft', 'in_review', 'active', 'retired'] },
    { key: 'treatment', label: 'Treatment', dataType: 'select', required: false, readOnly: true, options: ['accept', 'mitigate', 'transfer', 'avoid'] },
  ],
  CONTROL: [
    { key: 'controlNo', label: 'Control number', dataType: 'text', required: false, readOnly: true },
    { key: 'title', label: 'Title', dataType: 'text', required: true },
    { key: 'type', label: 'Type', dataType: 'select', required: true, options: ['preventive', 'detective', 'corrective'] },
    { key: 'nature', label: 'Nature', dataType: 'select', required: true, options: ['manual', 'automated', 'it_dependent_manual'] },
    { key: 'frequency', label: 'Frequency', dataType: 'select', required: true, options: ['event', 'multiple_daily', 'daily', 'weekly', 'monthly', 'quarterly', 'annual'] },
    { key: 'keyControl', label: 'Key control', dataType: 'boolean', required: false },
    { key: 'ownerId', label: 'Owner', dataType: 'reference', required: true },
    { key: 'orgUnitId', label: 'Org unit', dataType: 'reference', required: true },
  ],
  ACTION_PLAN: [
    { key: 'title', label: 'Title', dataType: 'text', required: true },
    { key: 'ownerId', label: 'Owner', dataType: 'reference', required: true },
    { key: 'dueDate', label: 'Due date', dataType: 'date', required: true },
    { key: 'status', label: 'Status', dataType: 'select', required: false, options: ['open', 'in_progress', 'done', 'cancelled'] },
    { key: 'pctDone', label: 'Percent done', dataType: 'number', required: false },
  ],
  USER: [
    { key: 'name', label: 'Name', dataType: 'text', required: true },
    { key: 'email', label: 'Email', dataType: 'text', required: true },
    { key: 'idpSubject', label: 'Identity provider subject', dataType: 'text', required: true },
    { key: 'orgUnitId', label: 'Org unit', dataType: 'reference', required: true },
    { key: 'status', label: 'Status', dataType: 'select', required: true, options: ['active', 'inactive'] },
  ],
  ORG_UNIT: [
    { key: 'code', label: 'Code', dataType: 'text', required: true },
    { key: 'name', label: 'Name', dataType: 'text', required: true },
    { key: 'type', label: 'Type', dataType: 'select', required: true, options: ['legal_entity', 'business_unit', 'department', 'site', 'other'] },
    { key: 'parentId', label: 'Parent', dataType: 'reference', required: true },
    { key: 'validFrom', label: 'Valid from', dataType: 'date', required: false },
    { key: 'validTo', label: 'Valid to', dataType: 'date', required: false },
  ],
};

@ApiTags('Configuration')
@ApiBearerAuth()
@Controller()
export class CustomizingController {
  constructor(
    private readonly db: Db,
    private readonly ranges: NumberRangeService,
    private readonly fields: CustomFieldService,
  ) {}

  @Get('config/number-ranges')
  @RequirePermission('CONFIG', 'DISPLAY', 'any')
  listRanges() {
    return this.db.tx((q) => this.ranges.list(q));
  }

  @Put('config/number-ranges/:objectType')
  @ApiZodBody(rangeSchema)
  @RequirePermission('CONFIG', 'CHANGE')
  putRange(@Param('objectType', new ZodPipe(objectType)) type: string, @Body(new ZodPipe(rangeSchema)) body: z.infer<typeof rangeSchema>) {
    return this.db.tx((q) => this.ranges.upsert(q, type, body));
  }

  @Get('config/custom-fields')
  @RequirePermission('CONFIG', 'DISPLAY', 'any')
  listFields() {
    return this.db.tx((q) => this.fields.list(q));
  }

  @Post('config/custom-fields')
  @ApiZodBody(fieldCreate)
  @RequirePermission('CONFIG', 'CHANGE')
  createField(@CurrentUser() actor: string, @Body(new ZodPipe(fieldCreate)) body: z.infer<typeof fieldCreate>) {
    return this.db.tx((q) => this.fields.create(q, actor, body));
  }

  @Patch('config/custom-fields/:id')
  @ApiZodBody(fieldUpdate)
  @RequirePermission('CONFIG', 'CHANGE')
  async updateField(
    @CurrentUser() actor: string,
    @Param('id', new ZodPipe(uuidParam)) id: string,
    @Headers('if-match') ifMatch: string | undefined,
    @Body(new ZodPipe(fieldUpdate)) body: z.infer<typeof fieldUpdate>,
    @Res({ passthrough: true }) res: Response,
  ) {
    const row = await this.db.tx((q) => this.fields.update(q, actor, id, requireIfMatch(ifMatch), body));
    setEtag(res, row.version);
    return row;
  }

  /** Field labels, types and picklists for a form, standard and custom together. Any signed-in user. */
  @Get('metadata/:objectType')
  async metadata(@Param('objectType', new ZodPipe(objectType)) type: string) {
    const standard = STANDARD_FIELDS[type];
    if (!standard) throw notFound(`Metadata for ${type}`);
    const custom = await this.db.tx((q) => this.fields.list(q, type));
    return {
      objectType: type,
      fields: standard,
      customFields: custom
        .filter((f) => f.active)
        .map((f) => ({ key: f.key, label: f.label, dataType: f.dataType, required: f.required, options: f.options })),
    };
  }
}

@Module({
  controllers: [CustomizingController],
  providers: [NumberRangeService, CustomFieldService],
  exports: [NumberRangeService, CustomFieldService],
})
export class CustomizingModule {}
