import { Injectable } from '@nestjs/common';
import { z } from 'zod';
import { AuditService } from '../audit/audit.service.js';
import { badRequest, conflict, notFound, preconditionFailed } from '../common/errors.js';
import { newId } from '../common/ids.js';
import { NumberRangeService } from '../customizing/customizing.js';
import { Tx } from '../database/db.service.js';
import { assertDifferentActors, AuthzService, coversOrg } from '../iam/authz.service.js';

/**
 * Assessment items for AI systems (AIG-02). Each item is a NIST AI RMF 1.0 category (a public US
 * government framework; the ids are NIST's, the wording is ours) mapped to the ISO/IEC 42001:2023
 * Annex A control objective it corresponds to. ISO text is licensed, so only the clause numbers
 * and our own summaries are used; a tenant with its own copy can read the clauses there.
 */
export const AI_ASSESSMENT_ITEMS = [
  { id: 'GOVERN-1', fn: 'GOVERN', iso: 'A.2', text: 'Policies and procedures for managing AI risk are in place, known and applied.' },
  { id: 'GOVERN-2', fn: 'GOVERN', iso: 'A.3', text: 'Roles and responsibilities for this AI system are assigned and people are trained for them.' },
  { id: 'GOVERN-3', fn: 'GOVERN', iso: 'A.3', text: 'Diverse perspectives inform decisions about the system across its life cycle.' },
  { id: 'GOVERN-4', fn: 'GOVERN', iso: 'A.2', text: 'Teams are expected to think about and communicate the risks of the system.' },
  { id: 'GOVERN-5', fn: 'GOVERN', iso: 'A.8', text: 'There is a way to hear from people affected by the system and act on it.' },
  { id: 'GOVERN-6', fn: 'GOVERN', iso: 'A.10', text: 'Risks from third-party data, models and services are managed.' },
  { id: 'MAP-1', fn: 'MAP', iso: 'A.5', text: 'The intended purpose, context of use and its limits are written down.' },
  { id: 'MAP-2', fn: 'MAP', iso: 'A.6', text: 'The system is categorised: its task, methods and knowledge limits are understood.' },
  { id: 'MAP-3', fn: 'MAP', iso: 'A.5', text: 'Benefits and costs, including to affected people, are assessed against alternatives.' },
  { id: 'MAP-4', fn: 'MAP', iso: 'A.7', text: 'Risks from each component, including data and third-party parts, are mapped.' },
  { id: 'MAP-5', fn: 'MAP', iso: 'A.5', text: 'Likely impacts on individuals, groups and society are identified and their size judged.' },
  { id: 'MEASURE-1', fn: 'MEASURE', iso: 'A.6', text: 'Suitable methods and metrics for the identified risks are chosen and applied.' },
  { id: 'MEASURE-2', fn: 'MEASURE', iso: 'A.6', text: 'The system is evaluated for validity, reliability, safety, security, fairness, privacy and explainability.' },
  { id: 'MEASURE-3', fn: 'MEASURE', iso: 'A.6', text: 'Identified risks are tracked over time, including drift in production.' },
  { id: 'MEASURE-4', fn: 'MEASURE', iso: 'A.8', text: 'Feedback on how well measurement works is gathered and used.' },
  { id: 'MANAGE-1', fn: 'MANAGE', iso: 'A.9', text: 'Risks found are prioritised and responded to, including a decision on whether to deploy.' },
  { id: 'MANAGE-2', fn: 'MANAGE', iso: 'A.9', text: 'Ways to get the most benefit and least harm are planned, including stopping or rolling back the system.' },
  { id: 'MANAGE-3', fn: 'MANAGE', iso: 'A.10', text: 'Risks and benefits from third parties are monitored.' },
  { id: 'MANAGE-4', fn: 'MANAGE', iso: 'A.8', text: 'Incidents, responses and changes are documented and communicated, with post-deployment monitoring.' },
] as const;
const ITEM_IDS = AI_ASSESSMENT_ITEMS.map((i) => i.id) as [string, ...string[]];
const STATUS_POINTS = { implemented: 1, partial: 0.5, not_implemented: 0 } as const;

const SENSITIVE = ['health', 'biometric', 'financial', 'children', 'caste', 'religion', 'sexual_orientation', 'location', 'genetic'];
const HIGH_PURPOSE = /\b(credit|lending|loan|underwrit|hiring|recruit|employment|insurance|claims?|fraud|kyc|aml|surveillance|biometric|medical|diagnos)/i;

export function aiTier(s: { purpose: string; personalData: boolean; dataCategories: string[]; automatedDecisions: boolean; affects: string[] }) {
  const basis: string[] = [];
  const people = s.affects.some((a) => ['customers', 'employees', 'applicants', 'public', 'patients', 'students'].includes(a));
  if (s.automatedDecisions && people) basis.push('Makes or shapes decisions about people');
  if (s.personalData && s.dataCategories.some((c) => SENSITIVE.includes(c))) basis.push('Processes sensitive personal data');
  if (HIGH_PURPOSE.test(s.purpose)) basis.push('Used for a purpose with significant effects on people (credit, employment, insurance, fraud, health)');
  if (basis.length) return { tier: 'high' as const, basis };
  if (s.personalData) basis.push('Processes personal data');
  if (people) basis.push('Affects people outside the team');
  return { tier: basis.length ? ('medium' as const) : ('low' as const), basis: basis.length ? basis : ['Internal use without personal data'] };
}

export const systemInput = z.object({
  name: z.string().trim().min(3).max(200),
  purpose: z.string().trim().min(10).max(4000),
  ownerId: z.string().uuid(),
  orgUnitId: z.string().uuid(),
  vendorId: z.string().uuid().optional(),
  provider: z.string().max(200).optional(),
  model: z.string().max(200).optional(),
  deployment: z.enum(['built_in_house', 'vendor_product', 'embedded_in_vendor_service', 'api_model']),
  lifecycle: z.enum(['idea', 'development', 'pilot', 'production', 'retired']).default('idea'),
  dataCategories: z.array(z.string().regex(/^[a-z_]{2,40}$/)).max(30).default([]),
  personalData: z.boolean().default(false),
  automatedDecisions: z.boolean().default(false),
  affects: z.array(z.enum(['customers', 'employees', 'applicants', 'public', 'patients', 'students', 'internal_only'])).max(10).default([]),
});
export const systemUpdate = systemInput.partial().extend({
  tierOverride: z.enum(['high', 'medium', 'low']).nullable().optional(),
  tierOverrideReason: z.string().trim().min(10).max(2000).optional(),
});
export const answersInput = z.object({
  answers: z.record(z.enum(ITEM_IDS), z.object({ status: z.enum(['implemented', 'partial', 'not_implemented', 'not_applicable']), evidence: z.string().max(4000).optional() })),
});
export const assessmentDecision = z.object({ decision: z.enum(['approve', 'return']), note: z.string().trim().min(5).max(4000) });

const SCOLS = `s.id, s.system_no, s.name, s.purpose, s.owner_id, s.org_unit_id, s.vendor_id, s.provider, s.model, s.deployment, s.lifecycle, s.data_categories, s.personal_data,
  s.automated_decisions, s.affects, s.risk_tier, s.tier_basis, s.tier_override, s.tier_override_reason, coalesce(s.tier_override, s.risk_tier) AS effective_tier, s.managed_by_platform, s.version, s.created_at, s.updated_at`;

interface SystemRow { id: string; systemNo: string; name: string; purpose: string; orgUnitId: string; personalData: boolean; dataCategories: string[]; automatedDecisions: boolean; affects: string[]; version: number; effectiveTier: string; lifecycle: string }

/** AI and model governance (AIG-01, AIG-02). */
@Injectable()
export class AiGovernanceService {
  constructor(
    private readonly audit: AuditService,
    private readonly authz: AuthzService,
    private readonly ranges: NumberRangeService,
  ) {}

  async system(q: Tx, user: string, id: string) {
    const s = await q.one<SystemRow>(`SELECT ${SCOLS} FROM ai_system s WHERE s.id = $1`, [id]);
    if (!s || !(await this.authz.has(q, user, 'AI_SYSTEM', 'DISPLAY', { orgUnitId: s.orgUnitId }))) throw notFound('AI system');
    const assessments = await q.query('SELECT id, version, status, scores, assessor_id, approver_id, approved_at, created_at FROM ai_assessment WHERE system_id = $1 ORDER BY version DESC', [id]);
    const risks = await q.query('SELECT r.id, r.risk_no, r.title FROM ai_system_risk l JOIN risk r ON r.tenant_id = l.tenant_id AND r.id = l.risk_id WHERE l.system_id = $1', [id]);
    const approved = assessments.find((a) => a.status === 'approved') as { approvedAt: Date } | undefined;
    const needsAssessment = s.effectiveTier === 'high' && ['pilot', 'production'].includes(s.lifecycle) && (!approved || Date.now() - new Date(approved.approvedAt).getTime() > 365 * 864e5);
    return { ...s, assessments, risks, needsAssessment };
  }

  list(q: Tx, user: string) {
    return q.query(
      `SELECT ${SCOLS}, (SELECT a.status FROM ai_assessment a WHERE a.system_id = s.id ORDER BY a.version DESC LIMIT 1) AS latest_assessment
         FROM ai_system s WHERE ${coversOrg('AI_SYSTEM', 'DISPLAY', 's.org_unit_id', '$1')} ORDER BY array_position(ARRAY['high', 'medium', 'low'], coalesce(s.tier_override, s.risk_tier)), s.system_no`,
      [user],
    );
  }

  async create(q: Tx, actor: string, input: z.infer<typeof systemInput>, managedByPlatform = false) {
    if (!managedByPlatform) await this.authz.assert(q, actor, 'AI_SYSTEM', 'CHANGE', { orgUnitId: input.orgUnitId });
    if (input.vendorId && !(await q.one('SELECT 1 FROM vendor WHERE id = $1', [input.vendorId]))) throw badRequest('invalid_vendor', 'No such vendor');
    const t = aiTier(input);
    const id = newId();
    const no = await this.ranges.next(q, 'AI_SYSTEM');
    await q.query(
      `INSERT INTO ai_system (tenant_id, id, system_no, name, purpose, owner_id, org_unit_id, vendor_id, provider, model, deployment, lifecycle, data_categories, personal_data, automated_decisions, affects, risk_tier, tier_basis, managed_by_platform)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19)`,
      [q.tenantId, id, no, input.name, input.purpose, input.ownerId, input.orgUnitId, input.vendorId ?? null, input.provider ?? null, input.model ?? null, input.deployment, input.lifecycle,
        input.dataCategories, input.personalData, input.automatedDecisions, input.affects, t.tier, JSON.stringify(t.basis), managedByPlatform],
    );
    await this.audit.record(q, { objectType: 'AI_SYSTEM', objectId: id, action: 'create', after: { systemNo: no, ...input, tier: t.tier } });
    return id;
  }

  async update(q: Tx, actor: string, id: string, version: number, input: z.infer<typeof systemUpdate>) {
    const s = await this.system(q, actor, id);
    await this.authz.assert(q, actor, 'AI_SYSTEM', 'CHANGE', { orgUnitId: s.orgUnitId });
    if (input.tierOverride && !input.tierOverrideReason) throw badRequest('reason_required', 'Say why the tier is overridden');
    const next = { purpose: input.purpose ?? s.purpose, personalData: input.personalData ?? s.personalData, dataCategories: input.dataCategories ?? s.dataCategories, automatedDecisions: input.automatedDecisions ?? s.automatedDecisions, affects: input.affects ?? s.affects };
    const t = aiTier(next);
    const cols: [string, unknown][] = [
      ['name', input.name], ['purpose', input.purpose], ['owner_id', input.ownerId], ['org_unit_id', input.orgUnitId], ['vendor_id', input.vendorId], ['provider', input.provider], ['model', input.model],
      ['deployment', input.deployment], ['lifecycle', input.lifecycle], ['data_categories', input.dataCategories], ['personal_data', input.personalData], ['automated_decisions', input.automatedDecisions],
      ['affects', input.affects], ['tier_override', input.tierOverride], ['tier_override_reason', input.tierOverride === null ? null : input.tierOverrideReason], ['risk_tier', t.tier], ['tier_basis', JSON.stringify(t.basis)],
    ];
    const set = cols.filter(([, v]) => v !== undefined);
    const r = await q.one(`UPDATE ai_system SET ${[...set.map(([c], i) => `${c} = $${i + 3}`), 'version = version + 1', 'updated_at = now()'].join(', ')} WHERE id = $1 AND version = $2 RETURNING id`, [id, version, ...set.map(([, v]) => v)]);
    if (!r) throw preconditionFailed();
    await this.audit.record(q, { objectType: 'AI_SYSTEM', objectId: id, action: 'update', before: { tier: s.effectiveTier, lifecycle: s.lifecycle }, after: { ...input, tier: t.tier } });
    return this.system(q, actor, id);
  }

  async linkRisk(q: Tx, actor: string, id: string, riskId: string, linked: boolean) {
    const s = await this.system(q, actor, id);
    await this.authz.assert(q, actor, 'AI_SYSTEM', 'CHANGE', { orgUnitId: s.orgUnitId });
    if (!(await q.one('SELECT 1 FROM risk WHERE id = $1', [riskId]))) throw badRequest('invalid_risk', 'No such risk');
    if (linked) await q.query('INSERT INTO ai_system_risk (tenant_id, system_id, risk_id) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING', [q.tenantId, id, riskId]);
    else await q.query('DELETE FROM ai_system_risk WHERE system_id = $1 AND risk_id = $2', [id, riskId]);
    await this.audit.record(q, { objectType: 'AI_SYSTEM', objectId: id, action: 'update', before: null, after: { [linked ? 'riskLinked' : 'riskUnlinked']: riskId } });
    return this.system(q, actor, id);
  }

  // ---------- assessments ----------

  static score(answers: Record<string, { status: string }>) {
    const byFn: Record<string, { applicable: number; points: number; gaps: string[] }> = {};
    for (const item of AI_ASSESSMENT_ITEMS) {
      const f = (byFn[item.fn] ??= { applicable: 0, points: 0, gaps: [] });
      const a = answers[item.id];
      if (!a || a.status === 'not_applicable') continue;
      f.applicable++;
      f.points += STATUS_POINTS[a.status as keyof typeof STATUS_POINTS] ?? 0;
      if (a.status !== 'implemented') f.gaps.push(item.id);
    }
    const functions = Object.fromEntries(Object.entries(byFn).map(([k, v]) => [k, { score: v.applicable ? Math.round((v.points / v.applicable) * 1000) / 10 : null, gaps: v.gaps }]));
    const iso = Object.fromEntries([...new Set(AI_ASSESSMENT_ITEMS.map((i) => i.iso))].map((code) => {
      const items = AI_ASSESSMENT_ITEMS.filter((i) => i.iso === code && answers[i.id] && answers[i.id]!.status !== 'not_applicable');
      const pts = items.reduce((a, i) => a + (STATUS_POINTS[answers[i.id]!.status as keyof typeof STATUS_POINTS] ?? 0), 0);
      return [code, items.length ? Math.round((pts / items.length) * 1000) / 10 : null];
    }));
    const applicable = Object.values(byFn).reduce((a, v) => a + v.applicable, 0);
    const points = Object.values(byFn).reduce((a, v) => a + v.points, 0);
    return { overall: applicable ? Math.round((points / applicable) * 1000) / 10 : null, functions, iso42001: iso };
  }

  async startAssessment(q: Tx, actor: string, systemId: string) {
    const s = await this.system(q, actor, systemId);
    await this.authz.assert(q, actor, 'AI_SYSTEM', 'ASSESS', { orgUnitId: s.orgUnitId });
    if (await q.one("SELECT 1 FROM ai_assessment WHERE system_id = $1 AND status IN ('draft', 'submitted', 'returned')", [systemId])) throw conflict('assessment_open', 'An assessment is already in progress');
    const prev = await q.one<{ version: number; answers: Record<string, unknown> }>('SELECT version, answers FROM ai_assessment WHERE system_id = $1 ORDER BY version DESC LIMIT 1', [systemId]);
    const id = newId();
    // A reassessment starts from the last answers, so only changes need work.
    await q.query('INSERT INTO ai_assessment (tenant_id, id, system_id, version, answers, assessor_id) VALUES ($1, $2, $3, $4, $5, $6)', [q.tenantId, id, systemId, (prev?.version ?? 0) + 1, JSON.stringify(prev?.answers ?? {}), actor]);
    await this.audit.record(q, { objectType: 'AI_SYSTEM', objectId: systemId, action: 'update', before: null, after: { assessmentStarted: id } });
    return this.assessment(q, actor, id);
  }

  async assessment(q: Tx, user: string, id: string) {
    const a = await q.one<{ id: string; systemId: string; status: string; answers: Record<string, { status: string }>; assessorId: string; rowVersion: number }>(
      'SELECT id, system_id, version, answers, scores, status, assessor_id, approver_id, approved_at, note, created_at, row_version FROM ai_assessment WHERE id = $1',
      [id],
    );
    if (!a) throw notFound('Assessment');
    await this.system(q, user, a.systemId);
    return { ...a, items: AI_ASSESSMENT_ITEMS, live: AiGovernanceService.score(a.answers) };
  }

  async answer(q: Tx, actor: string, id: string, version: number, input: z.infer<typeof answersInput>) {
    const a = await this.assessment(q, actor, id);
    if (!['draft', 'returned'].includes(a.status)) throw conflict('invalid_status', 'Only a draft or returned assessment can be changed');
    if (actor !== a.assessorId) throw badRequest('not_assessor', 'Only the assessor answers');
    const merged = { ...a.answers, ...input.answers };
    const r = await q.one("UPDATE ai_assessment SET answers = $3, status = 'draft', row_version = row_version + 1 WHERE id = $1 AND row_version = $2 RETURNING id", [id, version, JSON.stringify(merged)]);
    if (!r) throw preconditionFailed();
    return this.assessment(q, actor, id);
  }

  async submit(q: Tx, actor: string, id: string) {
    const a = await this.assessment(q, actor, id);
    if (a.status !== 'draft') throw conflict('invalid_status', `Only a draft can be submitted (this one is ${a.status})`);
    const missing = AI_ASSESSMENT_ITEMS.filter((i) => !a.answers[i.id]).map((i) => i.id);
    if (missing.length) throw conflict('incomplete', 'Answer every item first', { missing });
    const scores = AiGovernanceService.score(a.answers);
    await q.query("UPDATE ai_assessment SET status = 'submitted', scores = $2, row_version = row_version + 1 WHERE id = $1", [id, JSON.stringify(scores)]);
    await this.audit.record(q, { objectType: 'AI_SYSTEM', objectId: a.systemId, action: 'update', before: null, after: { assessmentSubmitted: id, overall: scores.overall } });
    return this.assessment(q, actor, id);
  }

  async decide(q: Tx, actor: string, id: string, input: z.infer<typeof assessmentDecision>) {
    const a = await this.assessment(q, actor, id);
    const s = await this.system(q, actor, a.systemId);
    await this.authz.assert(q, actor, 'AI_SYSTEM', 'APPROVE', { orgUnitId: s.orgUnitId });
    if (a.status !== 'submitted') throw conflict('invalid_status', 'Only a submitted assessment can be decided');
    assertDifferentActors(actor, a.assessorId, 'the assessor cannot approve their own assessment');
    await q.query('UPDATE ai_assessment SET status = $2, approver_id = $3, approved_at = CASE WHEN $2 = \'approved\' THEN now() END, note = $4, row_version = row_version + 1 WHERE id = $1', [
      id, input.decision === 'approve' ? 'approved' : 'returned', actor, input.note,
    ]);
    await this.audit.record(q, { objectType: 'AI_SYSTEM', objectId: a.systemId, action: 'update', before: null, after: { assessment: id, decision: input.decision, note: input.note } });
    return this.assessment(q, actor, id);
  }

  /**
   * When a tenant turns AI assistance on, the platform's own assistant is entered in the inventory
   * (once), so the organisation governs it like any other AI system.
   */
  async registerPlatformAssistant(q: Tx, actor: string, provider: { id: string; region: string; models: { standard: string; fast: string } }) {
    const existing = await q.one<{ id: string }>('SELECT id FROM ai_system WHERE managed_by_platform');
    if (existing) return existing.id;
    const root = (await q.one<{ id: string }>('SELECT id FROM org_unit WHERE parent_id IS NULL'))!.id;
    return this.create(q, actor, {
      name: 'ERM platform AI assistant',
      purpose: 'Suggests risk categories, control mappings, duplicate risks, evidence facts, regulatory impacts and report drafts; every suggestion is accepted or rejected by a person.',
      ownerId: actor, orgUnitId: root, provider: `${provider.id} (${provider.region})`, model: `${provider.models.standard}; ${provider.models.fast}`,
      deployment: 'api_model', lifecycle: 'production', dataCategories: ['business_records'], personalData: false, automatedDecisions: false, affects: ['internal_only'],
    }, true);
  }
}
