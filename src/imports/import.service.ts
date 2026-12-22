import { Injectable } from '@nestjs/common';
import { z } from 'zod';
import { AuditService } from '../audit/audit.service.js';
import { badRequest, conflict, notFound } from '../common/errors.js';
import { newId } from '../common/ids.js';
import { ControlService } from '../controls/controls.service.js';
import { CustomFieldService } from '../customizing/customizing.js';
import { FieldDef, validateExt } from '../customizing/custom-fields.validate.js';
import { Tx } from '../database/db.service.js';
import { sha256 } from '../evidence/storage.js';
import { AuthzService } from '../iam/authz.service.js';
import { RiskService } from '../risk/risks.service.js';

export type Target = 'risk' | 'control';
/** Fields a spreadsheet column can map to, per target. `ext.<key>` maps to a custom field. */
export const TARGET_FIELDS: Record<Target, { required: string[]; optional: string[] }> = {
  risk: { required: ['title', 'orgUnitCode', 'categoryCode', 'ownerEmail'], optional: ['description', 'legacyId'] },
  control: { required: ['title', 'orgUnitCode', 'ownerEmail', 'type', 'nature', 'frequency'], optional: ['description', 'keyControl', 'legacyId'] },
};
const mappingSchema = z.record(z.string().min(1).max(200), z.string().regex(/^([a-zA-Z]+|ext\.[a-z][a-z0-9_]{1,39})$/)).refine((m) => Object.keys(m).length <= 100);
export const templateCreate = z.object({ name: z.string().trim().min(2).max(100), target: z.enum(['risk', 'control']), mapping: mappingSchema });
export const jsonImport = z.object({
  target: z.enum(['risk', 'control']),
  fileName: z.string().min(1).max(200),
  rows: z.array(z.record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.null()]))).min(1).max(20_000),
  mapping: mappingSchema.optional(),
  templateId: z.string().uuid().optional(),
});
export const loadInput = z.object({ includeDuplicates: z.boolean().default(false) });

const ENUMS: Record<string, readonly string[]> = {
  type: ['preventive', 'detective', 'corrective'],
  nature: ['manual', 'automated', 'it_dependent_manual'],
  frequency: ['event', 'daily', 'weekly', 'monthly', 'quarterly', 'annual', 'multiple_daily'],
};
const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
// How legacy registers usually spell control attributes (QAP-04 dry run).
const SYNONYMS: Record<string, Record<string, string>> = {
  type: { preventative: 'preventive', prevent: 'preventive', detect: 'detective', correct: 'corrective', corrective_action: 'corrective' },
  nature: { automatic: 'automated', auto: 'automated', system: 'automated', it_dependent: 'it_dependent_manual', itdm: 'it_dependent_manual', semi_automated: 'it_dependent_manual', hybrid: 'it_dependent_manual' },
  frequency: {
    ad_hoc: 'event', adhoc: 'event', as_needed: 'event', on_event: 'event', per_transaction: 'event', each_transaction: 'event', continuous: 'multiple_daily', real_time: 'multiple_daily',
    several_times_a_day: 'multiple_daily', annually: 'annual', yearly: 'annual', year: 'annual', month: 'monthly', week: 'weekly', day: 'daily', quarter: 'quarterly',
  },
};
/** Builds a lookup that matches a code or a name, ignoring case and spacing; names used twice are ambiguous. */
function lookup(rows: { id: string; code: string; name: string }[]) {
  const byCode = new Map(rows.map((r) => [r.code.toLowerCase(), r.id]));
  const byName = new Map<string, string | null>();
  for (const r of rows) byName.set(norm(r.name), byName.has(norm(r.name)) ? null : r.id);
  return (v: string): { id?: string; ambiguous?: boolean } => {
    const c = byCode.get(v.toLowerCase());
    if (c) return { id: c };
    const n = byName.get(norm(v));
    return n === null ? { ambiguous: true } : { id: n };
  };
}
const truthy = (v: string) => ['true', 'yes', 'y', '1', 'key'].includes(v.toLowerCase());

/** Converts spreadsheet text to the custom field's type; leaves invalid input for the validator to report. */
function coerceExt(defs: FieldDef[], raw: Map<string, string>): Record<string, unknown> {
  // Built from entries (no property assignment by user-chosen name), so a column mapped to
  // "__proto__" or similar can never touch an object prototype.
  const out: [string, unknown][] = [];
  for (const [k, v] of raw) {
    if (v === '') continue;
    const d = defs.find((x) => x.key === k);
    out.push([k, d?.dataType === 'number' && !Number.isNaN(Number(v)) ? Number(v) : d?.dataType === 'boolean' ? truthy(v) : v]);
  }
  return Object.fromEntries(out);
}

interface Row { rowNo: number; status: 'valid' | 'duplicate' | 'error'; data: Record<string, unknown>; errors: string[]; duplicateOf: string | null }

@Injectable()
export class ImportService {
  constructor(
    private readonly audit: AuditService,
    private readonly authz: AuthzService,
    private readonly fields: CustomFieldService,
    private readonly risks: RiskService,
    private readonly controls: ControlService,
  ) {}

  private createPermission(target: Target) {
    return target === 'risk' ? 'RISK' : 'CONTROL';
  }

  async createTemplate(q: Tx, actor: string, input: z.infer<typeof templateCreate>) {
    await this.authz.assert(q, actor, 'IMPORT', 'RUN');
    this.checkMapping(input.target, input.mapping, true);
    const id = newId();
    if (await q.one('SELECT 1 FROM import_template WHERE name = $1', [input.name])) throw conflict('duplicate', 'A template with this name exists');
    await q.query('INSERT INTO import_template (tenant_id, id, name, target, mapping, created_by) VALUES ($1, $2, $3, $4, $5, $6)', [q.tenantId, id, input.name, input.target, input.mapping, actor]);
    await this.audit.record(q, { objectType: 'IMPORT_TEMPLATE', objectId: id, action: 'create', after: { name: input.name, target: input.target } });
    return q.one('SELECT id, name, target, mapping, created_at FROM import_template WHERE id = $1', [id]);
  }

  listTemplates(q: Tx) {
    return q.query('SELECT id, name, target, mapping, created_at FROM import_template ORDER BY name');
  }

  private checkMapping(target: Target, mapping: Record<string, string>, requireAll: boolean) {
    const f = TARGET_FIELDS[target];
    const allowed = new Set([...f.required, ...f.optional]);
    const bad = Object.values(mapping).filter((v) => !v.startsWith('ext.') && !allowed.has(v));
    if (bad.length) throw badRequest('invalid_mapping', `Unknown target fields: ${bad.join(', ')}`);
    const dupTargets = Object.values(mapping).filter((v, i, a) => a.indexOf(v) !== i);
    if (dupTargets.length) throw badRequest('invalid_mapping', `Mapped twice: ${[...new Set(dupTargets)].join(', ')}`);
    if (requireAll) {
      const missing = f.required.filter((r) => !Object.values(mapping).includes(r));
      if (missing.length) throw badRequest('invalid_mapping', `Map a column to: ${missing.join(', ')}`);
    }
  }

  /**
   * Validates every row without writing business data: required fields, references (org unit,
   * category, owner), permissions per org unit, custom fields, and duplicates within the file and
   * against existing records. The result is a dry-run report; nothing loads until `load`.
   */
  async validate(q: Tx, actor: string, input: { target: Target; fileName: string; rows: Record<string, unknown>[]; mapping?: Record<string, string>; templateId?: string; raw?: Buffer }) {
    await this.authz.assert(q, actor, 'IMPORT', 'RUN');
    let mapping = input.mapping;
    if (input.templateId) {
      const t = await q.one<{ target: Target; mapping: Record<string, string> }>('SELECT target, mapping FROM import_template WHERE id = $1', [input.templateId]);
      if (!t) throw notFound('Import template');
      if (t.target !== input.target) throw badRequest('invalid_mapping', `The template is for ${t.target}s`);
      mapping = t.mapping;
    }
    // Without a mapping, columns must already carry the target field names.
    const fields = TARGET_FIELDS[input.target];
    mapping ??= Object.fromEntries([...fields.required, ...fields.optional].map((f) => [f, f]));
    this.checkMapping(input.target, mapping, Boolean(input.mapping || input.templateId));

    // Legacy registers name departments and categories rather than coding them, so either matches.
    const orgOf = lookup(await q.query<{ id: string; code: string; name: string }>('SELECT id, code, name FROM org_unit'));
    const catOf = lookup(await q.query<{ id: string; code: string; name: string }>('SELECT id, code, name FROM risk_category WHERE active'));
    const users = new Map((await q.query<{ id: string; email: string }>("SELECT id, email FROM app_user WHERE status = 'active'")).map((u) => [u.email.toLowerCase(), u.id]));
    const defs = (await this.fields.list(q, input.target === 'risk' ? 'RISK' : 'CONTROL')).filter((d) => d.active) as unknown as FieldDef[];
    const perm = this.createPermission(input.target);
    const canCreate = new Map<string, boolean>();
    const table = input.target === 'risk' ? 'risk' : 'control';
    const noCol = input.target === 'risk' ? 'risk_no' : 'control_no';

    const seen = new Map<string, number>();
    const legacySeen = new Map<string, number>();
    const out: Row[] = [];
    for (let i = 0; i < input.rows.length; i++) {
      const src = input.rows[i]!;
      const rowNo = i + 2; // spreadsheet line numbers: header is line 1
      // Maps, not objects keyed by user-chosen names (prototype pollution).
      const fieldsIn = new Map<string, string>();
      const ext = new Map<string, string>();
      const cell = new Map(Object.entries(src));
      for (const [col, target] of Object.entries(mapping)) {
        const raw = cell.get(col);
        const val = raw === null || raw === undefined ? '' : String(raw).trim();
        if (target.startsWith('ext.')) ext.set(target.slice(4), val);
        else fieldsIn.set(target, val);
      }
      const v = {
        title: fieldsIn.get('title') ?? '', description: fieldsIn.get('description') ?? '', orgUnitCode: fieldsIn.get('orgUnitCode') ?? '',
        categoryCode: fieldsIn.get('categoryCode') ?? '', ownerEmail: fieldsIn.get('ownerEmail') ?? '', legacyId: fieldsIn.get('legacyId') ?? '',
        type: fieldsIn.get('type') ?? '', nature: fieldsIn.get('nature') ?? '', frequency: fieldsIn.get('frequency') ?? '', keyControl: fieldsIn.get('keyControl') ?? '',
      };
      const errors: string[] = [];
      for (const r of fields.required) if (!fieldsIn.get(r)) errors.push(`${r} is required`);
      if (v.title && (v.title.length < 3 || v.title.length > 300)) errors.push('title must be 3 to 300 characters');
      const org = v.orgUnitCode ? orgOf(v.orgUnitCode) : {};
      const orgUnitId = org.id;
      if (v.orgUnitCode && org.ambiguous) errors.push(`org unit name ${v.orgUnitCode} matches more than one unit; use its code`);
      else if (v.orgUnitCode && !orgUnitId) errors.push(`unknown org unit ${v.orgUnitCode}`);
      const ownerId = v.ownerEmail ? users.get(v.ownerEmail.toLowerCase().replace(/^mailto:/, '')) : undefined;
      if (v.ownerEmail && !ownerId) errors.push(`no active user with email ${v.ownerEmail}`);
      const data: Record<string, unknown> = { title: v.title, description: v.description || undefined, orgUnitId, ownerId, legacyId: v.legacyId || undefined };
      if (input.target === 'risk') {
        const cat = v.categoryCode ? catOf(v.categoryCode) : {};
        const categoryId = cat.id;
        if (v.categoryCode && cat.ambiguous) errors.push(`category name ${v.categoryCode} matches more than one category; use its code`);
        else if (v.categoryCode && !categoryId) errors.push(`unknown category ${v.categoryCode}`);
        data.categoryId = categoryId;
      } else {
        for (const k of ['type', 'nature', 'frequency'] as const) {
          const raw = (v[k] ?? '').toLowerCase().trim().replace(/[\s/-]+/g, '_');
          const val = SYNONYMS[k]![raw] ?? raw;
          if (v[k] && !ENUMS[k]!.includes(val)) errors.push(`${k} must be one of ${ENUMS[k]!.join(', ')}`);
          data[k] = val;
        }
        data.keyControl = v.keyControl ? truthy(v.keyControl) : false;
      }
      const extVals = coerceExt(defs, ext);
      for (const e of validateExt(defs, extVals)) errors.push(`${e.path}: ${e.message}`);
      data.ext = extVals;
      if (orgUnitId) {
        if (!canCreate.has(orgUnitId)) canCreate.set(orgUnitId, await this.authz.has(q, actor, perm, 'CREATE', { orgUnitId }));
        if (!canCreate.get(orgUnitId)) errors.push(`you cannot create ${input.target}s in ${v.orgUnitCode}`);
      }

      let duplicateOf: string | null = null;
      if (!errors.length) {
        const key = `${orgUnitId}|${norm(v.title)}`;
        if (v.legacyId && legacySeen.has(v.legacyId)) duplicateOf = `row ${legacySeen.get(v.legacyId)} (same legacyId)`;
        else if (seen.has(key)) duplicateOf = `row ${seen.get(key)}`;
        else {
          const existing = await q.one<{ no: string }>(
            `SELECT ${noCol} AS no FROM ${table} WHERE org_unit_id = $1 AND status <> 'retired' AND (lower(title) = lower($2) OR similarity(title, $2) > 0.7)
              ORDER BY similarity(title, $2) DESC LIMIT 1`,
            [orgUnitId, v.title],
          );
          if (existing) duplicateOf = existing.no;
        }
        seen.set(key, rowNo);
        if (v.legacyId) legacySeen.set(v.legacyId, rowNo);
      }
      out.push({ rowNo, status: errors.length ? 'error' : duplicateOf ? 'duplicate' : 'valid', data, errors, duplicateOf });
    }

    const id = newId();
    const count = (s: Row['status']) => out.filter((r) => r.status === s).length;
    const fileHash = sha256(input.raw ?? Buffer.from(JSON.stringify(input.rows)));
    await q.query(
      `INSERT INTO import_job (tenant_id, id, target, template_id, file_name, file_sha256, source_rows, valid_rows, duplicate_rows, error_rows, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
      [q.tenantId, id, input.target, input.templateId ?? null, input.fileName, fileHash, out.length, count('valid'), count('duplicate'), count('error'), actor],
    );
    // One multi-row insert per 500 rows keeps a 20k-row file to 40 statements.
    for (let i = 0; i < out.length; i += 500) {
      const chunk = out.slice(i, i + 500);
      const params: unknown[] = [q.tenantId, id];
      const values = chunk.map((r, j) => {
        params.push(r.rowNo, r.status, r.data, r.errors, r.duplicateOf);
        const b = 3 + j * 5;
        return `($1, $2, $${b}, $${b + 1}, $${b + 2}, $${b + 3}, $${b + 4})`;
      });
      await q.query(`INSERT INTO import_row (tenant_id, job_id, row_no, status, data, errors, duplicate_of) VALUES ${values.join(', ')}`, params);
    }
    await this.audit.record(q, { objectType: 'IMPORT_JOB', objectId: id, action: 'create', after: { target: input.target, fileName: input.fileName, fileSha256: fileHash, rows: out.length } });
    return this.report(q, id);
  }

  async report(q: Tx, id: string) {
    const job = await q.one(
      'SELECT id, target, template_id, file_name, file_sha256, status, source_rows, valid_rows, duplicate_rows, error_rows, loaded_rows, created_by, created_at, loaded_by, loaded_at FROM import_job WHERE id = $1',
      [id],
    );
    if (!job) throw notFound('Import');
    const problems = await q.query("SELECT row_no, status, errors, duplicate_of FROM import_row WHERE job_id = $1 AND status IN ('error', 'duplicate') ORDER BY row_no LIMIT 1000", [id]);
    return { job, problems };
  }

  list(q: Tx) {
    return q.query('SELECT id, target, file_name, status, source_rows, valid_rows, duplicate_rows, error_rows, loaded_rows, created_by, created_at FROM import_job ORDER BY created_at DESC LIMIT 200');
  }

  /**
   * Loads the valid rows (and duplicates, if asked) in one transaction through the normal create
   * services, so numbering, audit, events and permission checks are exactly as for single records.
   * Risks land as drafts and go through approval; controls are active as on manual creation.
   */
  async load(q: Tx, actor: string, id: string, includeDuplicates: boolean) {
    await this.authz.assert(q, actor, 'IMPORT', 'RUN');
    const job = await q.one<{ status: string; target: Target }>('SELECT status, target FROM import_job WHERE id = $1 FOR UPDATE', [id]);
    if (!job) throw notFound('Import');
    if (job.status === 'loaded') throw conflict('already_loaded', 'This import has already been loaded');
    const rows = await q.query<{ rowNo: number; status: string; data: Record<string, unknown> }>(
      "SELECT row_no, status, data FROM import_row WHERE job_id = $1 AND status = ANY($2::text[]) ORDER BY row_no",
      [id, includeDuplicates ? ['valid', 'duplicate'] : ['valid']],
    );
    let loaded = 0;
    for (const r of rows) {
      const d = r.data;
      const created =
        job.target === 'risk'
          ? await this.risks.create(q, actor, { title: d.title as string, description: d.description as string | undefined, orgUnitId: d.orgUnitId as string, categoryId: d.categoryId as string, ownerId: d.ownerId as string, drivers: [], impacts: [], objectiveIds: [], ext: (d.ext as Record<string, unknown>) ?? {} })
          : await this.controls.create(q, actor, {
              title: d.title as string, description: d.description as string | undefined, type: d.type as 'preventive', nature: d.nature as 'manual', frequency: d.frequency as 'monthly',
              keyControl: Boolean(d.keyControl), ownerId: d.ownerId as string, orgUnitId: d.orgUnitId as string, ext: (d.ext as Record<string, unknown>) ?? {},
            });
      await q.query("UPDATE import_row SET status = 'loaded', object_id = $3 WHERE job_id = $1 AND row_no = $2", [id, r.rowNo, (created as { id: string }).id]);
      loaded++;
    }
    await q.query("UPDATE import_row SET status = 'skipped' WHERE job_id = $1 AND status IN ('duplicate', 'error')", [id]);
    await q.query("UPDATE import_job SET status = 'loaded', loaded_rows = $2, loaded_by = $3, loaded_at = now() WHERE id = $1", [id, loaded, actor]);
    await this.audit.record(q, { objectType: 'IMPORT_JOB', objectId: id, action: 'transition', before: { status: 'validated' }, after: { status: 'loaded', loadedRows: String(loaded) } });
    return this.reconciliation(q, id);
  }

  /** Source rows against what was loaded and what exists in the register now. */
  async reconciliation(q: Tx, id: string) {
    const job = await q.one<{ target: Target; sourceRows: number; validRows: number; duplicateRows: number; errorRows: number; loadedRows: number; status: string }>(
      'SELECT target, status, source_rows, valid_rows, duplicate_rows, error_rows, loaded_rows FROM import_job WHERE id = $1',
      [id],
    );
    if (!job) throw notFound('Import');
    const table = job.target === 'risk' ? 'risk' : 'control';
    const r = (await q.one<{ rows: number; loaded: number; skipped: number; present: number }>(
      `SELECT count(*)::int AS rows, count(*) FILTER (WHERE ir.status = 'loaded')::int AS loaded, count(*) FILTER (WHERE ir.status = 'skipped')::int AS skipped,
              count(t.id)::int AS present
         FROM import_row ir LEFT JOIN ${table} t ON t.tenant_id = ir.tenant_id AND t.id = ir.object_id WHERE ir.job_id = $1`,
      [id],
    ))!;
    const balanced = r.rows === job.sourceRows && (job.status !== 'loaded' || (r.loaded === job.loadedRows && r.present === r.loaded && r.loaded + r.skipped === job.sourceRows));
    return { importId: id, status: job.status, sourceRows: job.sourceRows, validRows: job.validRows, duplicateRows: job.duplicateRows, errorRows: job.errorRows, loadedRows: job.loadedRows, rowsRecorded: r.rows, skippedRows: r.skipped, presentInRegister: r.present, balanced };
  }
}
