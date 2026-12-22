import { Injectable } from '@nestjs/common';
import { z } from 'zod';
import { AuditService } from '../audit/audit.service.js';
import { notFound, badRequest } from '../common/errors.js';
import type { Tx } from '../database/db.service.js';
import { OPERATING_SQL } from '../controls/controls.service.js';
import { controlEffectiveness, Operating, Rating } from '../controls/effectiveness.js';
import { AuthzService } from '../iam/authz.service.js';

/** Entity types an org unit can carry; frameworks list which of these they apply to. */
export const ENTITY_TYPES = [
  'company', 'listed_entity', 'sebi_regulated_entity', 'rbi_regulated_entity', 'insurer', 'data_fiduciary', 'india_body_corporate', 'eu_personal_data',
] as const;

export const textInput = z.object({
  // Where the wording comes from, e.g. "ISO/IEC 27001:2022, licence 12345, purchased 2026-03".
  source: z.string().trim().min(3).max(300),
  texts: z.array(z.object({ ref: z.string().min(1).max(40), text: z.string().trim().min(1).max(20_000) })).min(1).max(500),
});
export const mapInput = z.object({ coverage: z.enum(['full', 'partial']).default('full'), rationale: z.string().max(4000).optional() });
export const applicabilityInput = z.object({ requirementId: z.string().uuid(), orgUnitId: z.string().uuid(), applicable: z.boolean(), rationale: z.string().trim().min(10).max(4000) });

export type CoverageStatus = 'covered' | 'covered_untested' | 'partial' | 'gap' | 'not_applicable';

/**
 * Coverage of one requirement from its mapped controls. A requirement is covered only when a
 * full-coverage control is effective; mapped but untested is reported separately so it is not
 * mistaken for assurance.
 */
export function coverageStatus(applicable: boolean, controls: { coverage: string; effectiveness: Rating }[]): CoverageStatus {
  if (!applicable) return 'not_applicable';
  const usable = controls.filter((c) => c.effectiveness !== 'ineffective');
  if (usable.length === 0) return 'gap';
  if (usable.some((c) => c.coverage === 'full' && c.effectiveness === 'effective')) return 'covered';
  if (usable.some((c) => c.coverage === 'full' && c.effectiveness !== 'partially_effective')) return 'covered_untested';
  return 'partial';
}

@Injectable()
export class ComplianceService {
  constructor(
    private readonly audit: AuditService,
    private readonly authz: AuthzService,
  ) {}

  frameworks(q: Tx) {
    return q.query(
      `SELECT f.id, f.code, f.name, f.version, f.jurisdiction, f.obligation_type, f.applies_to, f.effective_from, f.effective_to, f.status, f.superseded_by, f.checked_on, f.source_url, f.notes, f.review_status,
              (SELECT count(*)::int FROM requirement r WHERE r.framework_id = f.id) AS requirements
         FROM framework f ORDER BY f.jurisdiction DESC, f.code`,
    );
  }

  async requirements(q: Tx, frameworkId: string) {
    const f = await q.one('SELECT id FROM framework WHERE id = $1', [frameworkId]);
    if (!f) throw notFound('Framework');
    return q.query(
      `SELECT r.id, r.ref, r.title, r.detail, r.parent_id, r.effective_from, r.effective_to, r.citation, r.source_url, r.verify_note,
              t.text AS licensed_text, t.source AS licensed_text_source
         FROM requirement r LEFT JOIN tenant_requirement_text t ON t.requirement_id = r.id
        WHERE r.framework_id = $1 ORDER BY r.sort_order, r.ref`,
      [frameworkId],
    );
  }

  /**
   * Loads this tenant's own licensed wording for a framework's requirements (ISO, COSO, AICPA). The
   * text stays with the tenant; the shared catalog never holds licensed material.
   */
  async loadText(q: Tx, actor: string, frameworkId: string, input: z.infer<typeof textInput>) {
    const f = await q.one<{ code: string }>('SELECT code FROM framework WHERE id = $1', [frameworkId]);
    if (!f) throw notFound('Framework');
    const refs = new Map((await q.query<{ id: string; ref: string }>('SELECT id, ref FROM requirement WHERE framework_id = $1', [frameworkId])).map((r) => [r.ref, r.id]));
    const unknown = input.texts.filter((t) => !refs.has(t.ref)).map((t) => t.ref);
    if (unknown.length) throw badRequest('unknown_requirement', `No such requirement in ${f.code}: ${unknown.slice(0, 10).join(', ')}`, { unknown });
    for (const t of input.texts) {
      const id = refs.get(t.ref)!;
      const before = await q.one<{ text: string }>('SELECT text FROM tenant_requirement_text WHERE requirement_id = $1', [id]);
      await q.query(
        `INSERT INTO tenant_requirement_text (tenant_id, requirement_id, text, source, loaded_by) VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (tenant_id, requirement_id) DO UPDATE SET text = EXCLUDED.text, source = EXCLUDED.source, loaded_by = EXCLUDED.loaded_by, loaded_at = now()`,
        [q.tenantId, id, t.text, input.source, actor],
      );
      await this.audit.record(q, { objectType: 'REQUIREMENT_TEXT', objectId: id, action: before ? 'update' : 'create', before: before ? { length: before.text.length } : null, after: { framework: f.code, ref: t.ref, source: input.source, length: t.text.length } });
    }
    return { framework: f.code, loaded: input.texts.length };
  }

  /** One control can satisfy requirements in many frameworks (common-control mapping). */
  async map(q: Tx, actor: string, controlId: string, requirementId: string, input: z.infer<typeof mapInput>) {
    const c = await q.one<{ orgUnitId: string; controlNo: string }>('SELECT org_unit_id, control_no FROM control WHERE id = $1', [controlId]);
    if (!c) throw notFound('Control');
    if (!(await q.one('SELECT 1 FROM requirement WHERE id = $1', [requirementId]))) throw notFound('Requirement');
    await this.authz.assert(q, actor, 'COMPLIANCE', 'CHANGE', { orgUnitId: c.orgUnitId });
    await q.query(
      `INSERT INTO control_requirement_map (tenant_id, control_id, requirement_id, coverage, rationale) VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (tenant_id, control_id, requirement_id) DO UPDATE SET coverage = EXCLUDED.coverage, rationale = EXCLUDED.rationale`,
      [q.tenantId, controlId, requirementId, input.coverage, input.rationale ?? null],
    );
    await this.audit.record(q, { objectType: 'CONTROL', objectId: controlId, action: 'update', before: null, after: { [`requirement:${requirementId}`]: input.coverage } });
    return { controlId, requirementId, ...input };
  }

  async unmap(q: Tx, actor: string, controlId: string, requirementId: string) {
    const c = await q.one<{ orgUnitId: string }>('SELECT org_unit_id FROM control WHERE id = $1', [controlId]);
    if (!c) throw notFound('Control');
    await this.authz.assert(q, actor, 'COMPLIANCE', 'CHANGE', { orgUnitId: c.orgUnitId });
    const r = await q.one('DELETE FROM control_requirement_map WHERE control_id = $1 AND requirement_id = $2 RETURNING coverage', [controlId, requirementId]);
    if (!r) throw notFound('Mapping');
    await this.audit.record(q, { objectType: 'CONTROL', objectId: controlId, action: 'update', before: { [`requirement:${requirementId}`]: r }, after: null });
  }

  async decide(q: Tx, actor: string, input: z.infer<typeof applicabilityInput>) {
    await this.authz.assert(q, actor, 'COMPLIANCE', 'CHANGE', { orgUnitId: input.orgUnitId });
    if (!(await q.one('SELECT 1 FROM requirement WHERE id = $1', [input.requirementId]))) throw notFound('Requirement');
    await q.query(
      `INSERT INTO applicability (tenant_id, requirement_id, org_unit_id, applicable, rationale, decided_by) VALUES ($1, $2, $3, $4, $5, $6)
       ON CONFLICT (tenant_id, requirement_id, org_unit_id) DO UPDATE SET applicable = EXCLUDED.applicable, rationale = EXCLUDED.rationale, decided_by = EXCLUDED.decided_by, decided_at = now()`,
      [q.tenantId, input.requirementId, input.orgUnitId, input.applicable, input.rationale, actor],
    );
    await this.audit.record(q, { objectType: 'ORG_UNIT', objectId: input.orgUnitId, action: 'update', before: null, after: { [`applicability:${input.requirementId}`]: input.applicable, rationale: input.rationale } });
    return input;
  }

  /**
   * Coverage of a framework for an org unit. Applicability: an explicit decision on the unit or its
   * nearest ancestor wins; otherwise the framework applies when its entity types match the unit's or
   * an ancestor's. Voluntary frameworks with no entity types apply once adopted by an explicit decision.
   * Controls count when they sit in the unit, an ancestor or a descendant.
   */
  async coverage(q: Tx, frameworkId: string, orgUnitId: string) {
    const f = await q.one<{ code: string; name: string; appliesTo: string[]; obligationType: string; status: string; supersededBy: string | null }>('SELECT code, name, applies_to, obligation_type, status, superseded_by FROM framework WHERE id = $1', [frameworkId]);
    if (!f) throw notFound('Framework');
    const ou = await q.one<{ path: string }>('SELECT path FROM org_unit WHERE id = $1', [orgUnitId]);
    if (!ou) throw notFound('Org unit');
    const reqs = await q.query<{ id: string; ref: string; title: string; explicit: boolean | null; rationale: string | null; derived: boolean }>(
      `SELECT r.id, r.ref, r.title,
              (SELECT a.applicable FROM applicability a JOIN org_unit x ON x.tenant_id = a.tenant_id AND x.id = a.org_unit_id
                WHERE a.requirement_id = r.id AND $2 LIKE x.path || '%' ORDER BY length(x.path) DESC LIMIT 1) AS explicit,
              (SELECT a.rationale FROM applicability a JOIN org_unit x ON x.tenant_id = a.tenant_id AND x.id = a.org_unit_id
                WHERE a.requirement_id = r.id AND $2 LIKE x.path || '%' ORDER BY length(x.path) DESC LIMIT 1) AS rationale,
              EXISTS (SELECT 1 FROM org_unit x WHERE $2 LIKE x.path || '%' AND x.entity_types && $3::text[]) AS derived
         FROM requirement r WHERE r.framework_id = $1
          -- Grouping rows (a function, a chapter) are headings, unless a control was mapped to one directly.
          AND (NOT EXISTS (SELECT 1 FROM requirement c WHERE c.parent_id = r.id)
               OR EXISTS (SELECT 1 FROM control_requirement_map m WHERE m.requirement_id = r.id))
        ORDER BY r.sort_order, r.ref`,
      [frameworkId, ou.path, f.appliesTo],
    );
    const controls = await q.query<{ requirementId: string; controlId: string; controlNo: string; title: string; coverage: string; operating: Operating; design: Rating }>(
      `SELECT m.requirement_id, c.id AS control_id, c.control_no, c.title, m.coverage, ${OPERATING_SQL} AS operating,
              coalesce((SELECT CASE WHEN count(*) = 0 THEN 'not_rated'
                                    WHEN bool_and(rc.design_rating = 'effective') THEN 'effective'
                                    WHEN bool_or(rc.design_rating = 'ineffective') THEN 'ineffective'
                                    WHEN bool_and(rc.design_rating = 'not_rated') THEN 'not_rated' ELSE 'partially_effective' END
                          FROM risk_control rc WHERE rc.control_id = c.id), 'not_rated') AS design
         FROM control_requirement_map m JOIN control c ON c.tenant_id = m.tenant_id AND c.id = m.control_id
         JOIN org_unit co ON co.tenant_id = c.tenant_id AND co.id = c.org_unit_id
        WHERE c.status = 'active' AND m.requirement_id = ANY($1::uuid[]) AND ($2 LIKE co.path || '%' OR co.path LIKE $2 || '%')`,
      [reqs.map((r) => r.id), ou.path],
    );
    const items = reqs.map((r) => {
      // A repealed framework no longer applies by entity type; an explicit decision still counts.
      const applicable = r.explicit ?? (f.status !== 'superseded' && f.appliesTo.length > 0 && r.derived);
      const mapped = controls.filter((c) => c.requirementId === r.id).map((c) => ({ controlId: c.controlId, controlNo: c.controlNo, title: c.title, coverage: c.coverage, operating: c.operating, effectiveness: controlEffectiveness(c.design, c.operating) }));
      return {
        requirementId: r.id, ref: r.ref, title: r.title, applicable,
        applicabilitySource: r.explicit === null ? (applicable ? 'entity_type' : 'not_matched') : 'decision',
        rationale: r.rationale, status: coverageStatus(applicable, mapped), controls: mapped,
      };
    });
    const summary: Record<CoverageStatus, number> = { covered: 0, covered_untested: 0, partial: 0, gap: 0, not_applicable: 0 };
    for (const i of items) summary[i.status]++;
    return { framework: { id: frameworkId, ...f }, orgUnitId, summary, items };
  }
}
