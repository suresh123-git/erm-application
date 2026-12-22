import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { Inject, Injectable, ServiceUnavailableException } from '@nestjs/common';
import { z } from 'zod';
import { AuditService } from '../audit/audit.service.js';
import { SecurityEventService } from '../audit/security-event.service.js';
import { canonicalJson } from '../common/canonical.js';
import { APP_CONFIG, AppConfig } from '../common/config.js';
import { badRequest, conflict } from '../common/errors.js';
import { newId } from '../common/ids.js';
import { Tx } from '../database/db.service.js';
import { AssessmentService } from '../risk/assessments.service.js';
import { profileDefinition } from '../risk/scoring.js';

export const PARTS = ['customFields', 'numberRanges', 'riskCategories', 'driverCategories', 'impactCategories', 'riskTemplates', 'regulatorRules', 'scoringProfile'] as const;
export type Part = (typeof PARTS)[number];
export const FORMAT = 'erm-config-bundle' as const;

const code = z.string().regex(/^[A-Z][A-Z0-9_]{1,39}$/);
const schemas = {
  customFields: z.array(z.object({ objectType: code, key: z.string().regex(/^[a-z][a-z0-9_]{1,39}$/), label: z.string().min(1).max(200), dataType: z.enum(['text', 'number', 'date', 'boolean', 'select']), required: z.boolean(), options: z.array(z.string().max(200)).max(200), active: z.boolean() })),
  numberRanges: z.array(z.object({ objectType: code, prefix: z.string().regex(/^[A-Z]{1,6}-?$/), padding: z.number().int().min(1).max(12) })),
  riskCategories: z.array(z.object({ code, name: z.string().min(1).max(200), description: z.string().max(4000).nullable(), parentCode: code.nullable(), active: z.boolean() })),
  driverCategories: z.array(z.object({ code, name: z.string().min(1).max(200), active: z.boolean() })),
  impactCategories: z.array(z.object({ code, name: z.string().min(1).max(200), unit: z.enum(['currency', 'count', 'days', 'rating']), active: z.boolean() })),
  riskTemplates: z.array(z.object({ code, title: z.string().min(1).max(300), description: z.string().max(4000).nullable(), categoryCode: code, defaultDrivers: z.array(z.string().max(1000)).max(50), defaultImpacts: z.array(z.string().max(1000)).max(50), active: z.boolean() })),
  regulatorRules: z.array(z.object({ code, regulator: z.string().min(1).max(100), description: z.string().min(1).max(2000), hours: z.number().int().min(1).max(2160), whenCyber: z.boolean(), whenPersonal: z.boolean(), minSeverity: z.enum(['low', 'medium', 'high', 'critical']).nullable(), entityTypes: z.array(z.string().max(60)).max(50), requirementRef: z.string().max(200).nullable(), active: z.boolean() })),
  scoringProfile: z.object({ code, name: z.string().min(1).max(200), definition: z.unknown() }).nullable(),
} satisfies Record<Part, z.ZodType>;

export const bundleSchema = z.object({
  format: z.literal(FORMAT),
  version: z.literal(1),
  exportedAt: z.string(),
  source: z.object({ tenantId: z.string().uuid(), tenantCode: z.string() }),
  parts: z.object(Object.fromEntries(PARTS.map((p) => [p, schemas[p].optional()])) as { [K in Part]: z.ZodOptional<(typeof schemas)[K]> }),
  signature: z.object({ alg: z.literal('HS256'), value: z.string() }),
});
export type Bundle = z.infer<typeof bundleSchema>;

export const exportQuery = z.object({ parts: z.string().optional() });
export const importInput = z.object({
  bundle: bundleSchema,
  parts: z.array(z.enum(PARTS)).min(1).optional(),
  dryRun: z.boolean().default(true),
});

type Change = { part: Part; key: string; action: 'create' | 'update' | 'unchanged' | 'skipped'; reason?: string; changes?: string[] };

const parsePartList = (s?: string): Part[] => {
  if (!s) return [...PARTS];
  const list = s.split(',').map((x) => x.trim()).filter(Boolean);
  const bad = list.filter((x) => !(PARTS as readonly string[]).includes(x));
  if (bad.length) throw badRequest('validation_failed', `Unknown parts: ${bad.join(', ')}. Known: ${PARTS.join(', ')}`);
  return list as Part[];
};

/**
 * Config transport (CFG-04): moves customizing between tenants, such as from a sandbox to production,
 * the way an SAP transport moves customizing between systems.
 *
 * - Export produces a signed bundle. The signature (HMAC-SHA256 with CONFIG_TRANSPORT_KEY) proves the
 *   bundle came from a deployment that holds the key and was not edited on the way.
 * - Import always shows a dry run first, matches records by code, never deletes, and never activates
 *   a scoring profile: it arrives as a draft that goes through the normal approval.
 * - The same bundle is applied once per tenant.
 */
@Injectable()
export class TransportService {
  constructor(
    @Inject(APP_CONFIG) private readonly cfg: AppConfig,
    private readonly audit: AuditService,
    private readonly events: SecurityEventService,
    private readonly assessments: AssessmentService,
  ) {}

  private key(): Buffer {
    if (!this.cfg.CONFIG_TRANSPORT_KEY) throw new ServiceUnavailableException('Config transport is not configured (CONFIG_TRANSPORT_KEY is missing)');
    return Buffer.from(this.cfg.CONFIG_TRANSPORT_KEY, 'utf8');
  }

  private sign(unsigned: Omit<Bundle, 'signature'>): string {
    return createHmac('sha256', this.key()).update(canonicalJson(unsigned)).digest('base64url');
  }

  async export(q: Tx, actor: string, partList?: string): Promise<Bundle> {
    const parts = parsePartList(partList);
    const tenant = (await q.one<{ code: string }>('SELECT code FROM tenant WHERE id = $1', [q.tenantId]))!;
    const read = new Map<Part, unknown>();
    for (const p of parts) read.set(p, await this.read(q, p));
    // Keys come from the fixed PARTS list, never from the request.
    const out = Object.fromEntries(PARTS.filter((p) => read.has(p)).map((p) => [p, read.get(p)])) as Partial<Record<Part, unknown>>;
    const unsigned = { format: FORMAT, version: 1 as const, exportedAt: new Date().toISOString(), source: { tenantId: q.tenantId!, tenantCode: tenant.code }, parts: out as Bundle['parts'] };
    const bundle: Bundle = { ...unsigned, signature: { alg: 'HS256', value: this.sign(unsigned) } };
    const summary = Object.fromEntries(parts.map((p) => [p, Array.isArray(out[p]) ? (out[p] as unknown[]).length : out[p] ? 1 : 0]));
    await q.query('INSERT INTO config_transport (tenant_id, id, direction, bundle_hash, source_tenant, parts, summary, created_by) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)', [
      q.tenantId, newId(), 'export', bundleHash(bundle), tenant.code, parts, summary, actor,
    ]);
    await this.events.record(q, 'config.exported', { parts, summary });
    return bundle;
  }

  private async read(q: Tx, p: Part): Promise<unknown> {
    switch (p) {
      case 'customFields':
        return q.query('SELECT object_type, key, label, data_type, required, options, active FROM custom_field_def ORDER BY object_type, key');
      case 'numberRanges':
        return q.query('SELECT object_type, prefix, padding FROM number_range ORDER BY object_type');
      case 'riskCategories':
        return q.query('SELECT c.code, c.name, c.description, p.code AS parent_code, c.active FROM risk_category c LEFT JOIN risk_category p ON p.tenant_id = c.tenant_id AND p.id = c.parent_id ORDER BY c.code');
      case 'driverCategories':
        return q.query('SELECT code, name, active FROM driver_category ORDER BY code');
      case 'impactCategories':
        return q.query('SELECT code, name, unit, active FROM impact_category ORDER BY code');
      case 'riskTemplates':
        return q.query('SELECT t.code, t.title, t.description, c.code AS category_code, t.default_drivers, t.default_impacts, t.active FROM risk_template t JOIN risk_category c ON c.tenant_id = t.tenant_id AND c.id = t.category_id ORDER BY t.code');
      case 'regulatorRules':
        return q.query('SELECT code, regulator, description, hours, when_cyber, when_personal, min_severity, entity_types, requirement_ref, active FROM regulator_rule ORDER BY code');
      case 'scoringProfile':
        return (await q.one("SELECT code, name, definition FROM scoring_profile WHERE status = 'active'")) ?? null;
    }
  }

  history(q: Tx) {
    return q.query('SELECT id, direction, bundle_hash, source_tenant, parts, summary, created_by, created_at FROM config_transport ORDER BY created_at DESC LIMIT 100');
  }

  async import(q: Tx, actor: string, input: z.infer<typeof importInput>) {
    const { signature, ...unsigned } = input.bundle;
    const expected = Buffer.from(this.sign(unsigned));
    const given = Buffer.from(signature.value);
    if (expected.length !== given.length || !timingSafeEqual(expected, given)) {
      throw badRequest('invalid_signature', 'The bundle signature does not match: it was edited, or exported by a deployment with a different CONFIG_TRANSPORT_KEY');
    }
    const hash = bundleHash(input.bundle);
    const done = await q.one<{ createdAt: Date }>("SELECT created_at FROM config_transport WHERE direction = 'import' AND bundle_hash = $1", [hash]);
    const parts = (input.parts ?? PARTS).filter((p) => input.bundle.parts[p] !== undefined);
    const changes: Change[] = [];
    for (const p of parts) changes.push(...(await this.apply(q, actor, p, input.bundle.parts[p], true)));
    const summary = summarise(changes);
    if (input.dryRun || done) {
      return { dryRun: true, alreadyImportedAt: done?.createdAt ?? null, source: input.bundle.source, exportedAt: input.bundle.exportedAt, summary, changes };
    }
    // Apply in a fixed order so references (category before template) resolve.
    const applied: Change[] = [];
    for (const p of PARTS.filter((x) => parts.includes(x))) applied.push(...(await this.apply(q, actor, p, input.bundle.parts[p], false)));
    const finalSummary = summarise(applied);
    try {
      await q.query('INSERT INTO config_transport (tenant_id, id, direction, bundle_hash, source_tenant, parts, summary, created_by) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)', [
        q.tenantId, newId(), 'import', hash, input.bundle.source.tenantCode, parts, finalSummary, actor,
      ]);
    } catch (e) {
      if ((e as { code?: string }).code === '23505') throw conflict('already_imported', 'This bundle was imported by someone else just now');
      throw e;
    }
    await this.events.record(q, 'config.imported', { source: input.bundle.source.tenantCode, parts, summary: finalSummary });
    return { dryRun: false, alreadyImportedAt: null, source: input.bundle.source, exportedAt: input.bundle.exportedAt, summary: finalSummary, changes: applied };
  }

  /** Plans (dry) or applies one part. Matching is by code; nothing is ever deleted. */
  private async apply(q: Tx, actor: string, p: Part, raw: unknown, dry: boolean): Promise<Change[]> {
    const out: Change[] = [];
    const diff = (a: Record<string, unknown>, b: Record<string, unknown>) => Object.keys(b).filter((k) => canonicalJson(a[k]) !== canonicalJson(b[k]));
    const parsed = schemas[p].safeParse(raw);
    if (!parsed.success) throw badRequest('validation_failed', `Part ${p} is not valid: ${parsed.error.issues[0]?.message}`);
    const rows = parsed.data;

    if (p === 'customFields') {
      for (const f of rows as z.infer<typeof schemas.customFields>) {
        const key = `${f.objectType}.${f.key}`;
        const cur = await q.one<Record<string, unknown> & { id: string; dataType: string }>('SELECT id, label, data_type, required, options, active FROM custom_field_def WHERE object_type = $1 AND key = $2', [f.objectType, f.key]);
        const next = { label: f.label, dataType: f.dataType, required: f.required, options: f.options, active: f.active };
        if (!cur) {
          out.push({ part: p, key, action: 'create' });
          if (!dry) {
            const id = newId();
            await q.query('INSERT INTO custom_field_def (tenant_id, id, object_type, key, label, data_type, required, options, active, created_by, updated_by) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $10)', [q.tenantId, id, f.objectType, f.key, f.label, f.dataType, f.required, JSON.stringify(f.options), f.active, actor]);
            await this.audit.record(q, { objectType: 'CUSTOM_FIELD_DEF', objectId: id, action: 'create', after: { ...f, source: 'transport' } });
          }
          continue;
        }
        const changed = diff(cur, next);
        if (!changed.length) out.push({ part: p, key, action: 'unchanged' });
        else if (cur.dataType !== f.dataType) out.push({ part: p, key, action: 'skipped', reason: `data type differs (${cur.dataType} here, ${f.dataType} in the bundle); existing values would not fit` });
        else {
          out.push({ part: p, key, action: 'update', changes: changed });
          if (!dry) {
            await q.query('UPDATE custom_field_def SET label = $2, required = $3, options = $4, active = $5, version = version + 1, updated_at = now(), updated_by = $6 WHERE id = $1', [cur.id, f.label, f.required, JSON.stringify(f.options), f.active, actor]);
            await this.audit.record(q, { objectType: 'CUSTOM_FIELD_DEF', objectId: cur.id, action: 'update', before: cur, after: { ...next, source: 'transport' } });
          }
        }
      }
    }

    if (p === 'numberRanges') {
      for (const n of rows as z.infer<typeof schemas.numberRanges>) {
        const cur = await q.one<{ prefix: string; padding: number }>('SELECT prefix, padding FROM number_range WHERE object_type = $1', [n.objectType]);
        // Only the format moves. The next number stays local, so numbers are never reused.
        if (cur && cur.prefix === n.prefix && cur.padding === n.padding) out.push({ part: p, key: n.objectType, action: 'unchanged' });
        else {
          out.push({ part: p, key: n.objectType, action: cur ? 'update' : 'create', changes: cur ? diff(cur, n).filter((k) => k !== 'objectType') : undefined });
          if (!dry) {
            await q.query('INSERT INTO number_range (tenant_id, object_type, prefix, padding) VALUES ($1, $2, $3, $4) ON CONFLICT (tenant_id, object_type) DO UPDATE SET prefix = EXCLUDED.prefix, padding = EXCLUDED.padding, updated_at = now()', [q.tenantId, n.objectType, n.prefix, n.padding]);
            await this.audit.record(q, { objectType: 'NUMBER_RANGE', objectId: n.objectType, action: cur ? 'update' : 'create', before: cur ?? null, after: { prefix: n.prefix, padding: n.padding, source: 'transport' } });
          }
        }
      }
    }

    if (p === 'riskCategories') {
      const list = rows as z.infer<typeof schemas.riskCategories>;
      // Parents first, so a child's parent exists when it is written.
      const ordered: typeof list = [];
      const pending = [...list];
      const placed = new Set<string>();
      while (pending.length) {
        const idx = pending.findIndex((c) => !c.parentCode || placed.has(c.parentCode) || !list.some((x) => x.code === c.parentCode));
        const [c] = pending.splice(idx === -1 ? 0 : idx, 1);
        ordered.push(c!);
        placed.add(c!.code);
      }
      for (const c of ordered) {
        const cur = await q.one<Record<string, unknown> & { id: string }>('SELECT c.id, c.name, c.description, p.code AS parent_code, c.active FROM risk_category c LEFT JOIN risk_category p ON p.tenant_id = c.tenant_id AND p.id = c.parent_id WHERE c.code = $1', [c.code]);
        const parentKnown = !c.parentCode || (await q.one('SELECT 1 FROM risk_category WHERE code = $1', [c.parentCode])) || list.some((x) => x.code === c.parentCode);
        if (!parentKnown) {
          out.push({ part: p, key: c.code, action: 'skipped', reason: `parent ${c.parentCode} is in neither this tenant nor the bundle` });
          continue;
        }
        const next = { name: c.name, description: c.description, parentCode: c.parentCode, active: c.active };
        const changed = cur ? diff(cur, next) : [];
        if (cur && !changed.length) {
          out.push({ part: p, key: c.code, action: 'unchanged' });
          continue;
        }
        out.push({ part: p, key: c.code, action: cur ? 'update' : 'create', changes: cur ? changed : undefined });
        if (dry) continue;
        const parentId = c.parentCode ? (await q.one<{ id: string }>('SELECT id FROM risk_category WHERE code = $1', [c.parentCode]))?.id ?? null : null;
        if (cur) {
          await q.query('UPDATE risk_category SET name = $2, description = $3, parent_id = $4, active = $5, version = version + 1, updated_at = now() WHERE id = $1', [cur.id, c.name, c.description, parentId, c.active]);
          await this.audit.record(q, { objectType: 'RISK_CATEGORY', objectId: cur.id, action: 'update', before: cur, after: { ...next, source: 'transport' } });
        } else {
          const id = newId();
          await q.query('INSERT INTO risk_category (tenant_id, id, parent_id, code, name, description, active) VALUES ($1, $2, $3, $4, $5, $6, $7)', [q.tenantId, id, parentId, c.code, c.name, c.description, c.active]);
          await this.audit.record(q, { objectType: 'RISK_CATEGORY', objectId: id, action: 'create', after: { ...c, source: 'transport' } });
        }
      }
    }

    if (p === 'driverCategories' || p === 'impactCategories') {
      const table = p === 'driverCategories' ? 'driver_category' : 'impact_category';
      for (const c of rows as { code: string; name: string; active: boolean; unit?: string }[]) {
        const cur = await q.one<Record<string, unknown> & { id: string }>(`SELECT id, name, active${table === 'impact_category' ? ', unit' : ''} FROM ${table} WHERE code = $1`, [c.code]);
        const next = table === 'impact_category' ? { name: c.name, active: c.active, unit: c.unit } : { name: c.name, active: c.active };
        const changed = cur ? diff(cur, next) : [];
        if (cur && !changed.length) {
          out.push({ part: p, key: c.code, action: 'unchanged' });
          continue;
        }
        out.push({ part: p, key: c.code, action: cur ? 'update' : 'create', changes: cur ? changed : undefined });
        if (dry) continue;
        if (cur) {
          if (table === 'impact_category') await q.query('UPDATE impact_category SET name = $2, active = $3, unit = $4 WHERE id = $1', [cur.id, c.name, c.active, c.unit]);
          else await q.query('UPDATE driver_category SET name = $2, active = $3 WHERE id = $1', [cur.id, c.name, c.active]);
          await this.audit.record(q, { objectType: table.toUpperCase(), objectId: cur.id, action: 'update', before: cur, after: { ...next, source: 'transport' } });
        } else {
          const id = newId();
          if (table === 'impact_category') await q.query('INSERT INTO impact_category (tenant_id, id, code, name, unit, active) VALUES ($1, $2, $3, $4, $5, $6)', [q.tenantId, id, c.code, c.name, c.unit, c.active]);
          else await q.query('INSERT INTO driver_category (tenant_id, id, code, name, active) VALUES ($1, $2, $3, $4, $5)', [q.tenantId, id, c.code, c.name, c.active]);
          await this.audit.record(q, { objectType: table.toUpperCase(), objectId: id, action: 'create', after: { ...c, source: 'transport' } });
        }
      }
    }

    if (p === 'riskTemplates') {
      for (const t of rows as z.infer<typeof schemas.riskTemplates>) {
        const cat = await q.one<{ id: string }>('SELECT id FROM risk_category WHERE code = $1', [t.categoryCode]);
        if (!cat && !dry) {
          out.push({ part: p, key: t.code, action: 'skipped', reason: `category ${t.categoryCode} does not exist; include riskCategories in the import` });
          continue;
        }
        const cur = await q.one<Record<string, unknown> & { id: string }>('SELECT t.id, t.title, t.description, c.code AS category_code, t.default_drivers, t.default_impacts, t.active FROM risk_template t JOIN risk_category c ON c.tenant_id = t.tenant_id AND c.id = t.category_id WHERE t.code = $1', [t.code]);
        const next = { title: t.title, description: t.description, categoryCode: t.categoryCode, defaultDrivers: t.defaultDrivers, defaultImpacts: t.defaultImpacts, active: t.active };
        const changed = cur ? diff(cur, next) : [];
        if (cur && !changed.length) {
          out.push({ part: p, key: t.code, action: 'unchanged' });
          continue;
        }
        out.push({ part: p, key: t.code, action: cur ? 'update' : 'create', changes: cur ? changed : undefined });
        if (dry) continue;
        if (cur) {
          await q.query('UPDATE risk_template SET title = $2, description = $3, category_id = $4, default_drivers = $5, default_impacts = $6, active = $7, version = version + 1, updated_at = now() WHERE id = $1', [cur.id, t.title, t.description, cat!.id, JSON.stringify(t.defaultDrivers), JSON.stringify(t.defaultImpacts), t.active]);
          await this.audit.record(q, { objectType: 'RISK_TEMPLATE', objectId: cur.id, action: 'update', before: cur, after: { ...next, source: 'transport' } });
        } else {
          const id = newId();
          await q.query('INSERT INTO risk_template (tenant_id, id, code, title, description, category_id, default_drivers, default_impacts, active) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)', [q.tenantId, id, t.code, t.title, t.description, cat!.id, JSON.stringify(t.defaultDrivers), JSON.stringify(t.defaultImpacts), t.active]);
          await this.audit.record(q, { objectType: 'RISK_TEMPLATE', objectId: id, action: 'create', after: { ...next, source: 'transport' } });
        }
      }
    }

    if (p === 'regulatorRules') {
      for (const r of rows as z.infer<typeof schemas.regulatorRules>) {
        const cur = await q.one<Record<string, unknown> & { id: string }>('SELECT id, regulator, description, hours, when_cyber, when_personal, min_severity, entity_types, requirement_ref, active FROM regulator_rule WHERE code = $1', [r.code]);
        const { code: k, ...next } = r;
        const changed = cur ? diff(cur, next) : [];
        if (cur && !changed.length) {
          out.push({ part: p, key: k, action: 'unchanged' });
          continue;
        }
        out.push({ part: p, key: k, action: cur ? 'update' : 'create', changes: cur ? changed : undefined });
        if (dry) continue;
        const args = [r.regulator, r.description, r.hours, r.whenCyber, r.whenPersonal, r.minSeverity, r.entityTypes, r.requirementRef, r.active];
        if (cur) {
          await q.query('UPDATE regulator_rule SET regulator = $2, description = $3, hours = $4, when_cyber = $5, when_personal = $6, min_severity = $7, entity_types = $8, requirement_ref = $9, active = $10 WHERE id = $1', [cur.id, ...args]);
          await this.audit.record(q, { objectType: 'REGULATOR_RULE', objectId: cur.id, action: 'update', before: cur, after: { ...next, source: 'transport' } });
        } else {
          const id = newId();
          await q.query('INSERT INTO regulator_rule (tenant_id, id, code, regulator, description, hours, when_cyber, when_personal, min_severity, entity_types, requirement_ref, active) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)', [q.tenantId, id, k, ...args]);
          await this.audit.record(q, { objectType: 'REGULATOR_RULE', objectId: id, action: 'create', after: { ...next, source: 'transport' } });
        }
      }
    }

    if (p === 'scoringProfile' && rows) {
      const sp = rows as NonNullable<z.infer<typeof schemas.scoringProfile>>;
      const def = profileDefinition.safeParse(sp.definition);
      if (!def.success) {
        out.push({ part: p, key: sp.code, action: 'skipped', reason: `definition is not valid: ${def.error.issues[0]?.message}` });
        return out;
      }
      const active = await q.one<{ code: string; definition: unknown }>("SELECT code, definition FROM scoring_profile WHERE status = 'active'");
      const draft = await q.one("SELECT 1 FROM scoring_profile WHERE status = 'draft' AND code = $1 AND definition = $2::jsonb", [sp.code, JSON.stringify(def.data)]);
      if ((active?.code === sp.code && canonicalJson(active.definition) === canonicalJson(def.data)) || draft) {
        out.push({ part: p, key: sp.code, action: 'unchanged' });
        return out;
      }
      // Never activated by a transport: a scoring change re-rates every risk, so it needs the usual approval.
      out.push({ part: p, key: sp.code, action: 'create', reason: 'arrives as a draft; activate it through the normal approval' });
      if (!dry) await this.assessments.createProfile(q, actor, { code: sp.code, name: sp.name, definition: def.data });
    }
    return out;
  }
}

function summarise(changes: Change[]) {
  const s = { create: 0, update: 0, unchanged: 0, skipped: 0 };
  for (const c of changes) s[c.action]++;
  return s;
}

const bundleHash = (b: Bundle) => createHash('sha256').update(canonicalJson(b)).digest('hex');
