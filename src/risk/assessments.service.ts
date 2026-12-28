import { Injectable } from '@nestjs/common';
import { z } from 'zod';
import { AuditService } from '../audit/audit.service.js';
import { badRequest, conflict, forbidden, notFound, preconditionFailed } from '../common/errors.js';
import { newId } from '../common/ids.js';
import type { Tx } from '../database/db.service.js';
import { AuthzService, coversOrg } from '../iam/authz.service.js';
import { NotificationService } from '../notifications/notifications.js';
import { WorkflowService } from '../workflow/workflow.service.js';
import { AppetiteService } from './appetite.service.js';
import { RiskService } from './risks.service.js';
import { bandRank, computeScore, profileDefinition, ProfileDefinition, ScoringError } from './scoring.js';

export const ASSESSMENT_WORKFLOW = 'RISK_ASSESSMENT';

const rating = z.object({ level: z.number().int().min(1).max(10), rationale: z.string().trim().max(2000).optional(), rawValue: z.number().optional() });
export const assessmentInput = z.object({
  kind: z.enum(['inherent', 'residual', 'target']),
  ratings: z.record(z.string(), rating).default({}),
  overrideBand: z.string().regex(/^[A-Z][A-Z_]{1,19}$/).nullable().optional(),
  overrideReason: z.string().trim().min(10).max(2000).nullable().optional(),
  exposure: z.number().min(0).nullable().optional(),
  currency: z.string().regex(/^[A-Z]{3}$/).nullable().optional(),
  comment: z.string().max(4000).nullable().optional(),
});
// No defaults here: a PATCH changes only what it sends.
export const assessmentUpdate = z.object({
  ratings: z.record(z.string(), rating).optional(),
  overrideBand: z.string().regex(/^[A-Z][A-Z_]{1,19}$/).nullable().optional(),
  overrideReason: z.string().trim().min(10).max(2000).nullable().optional(),
  exposure: z.number().min(0).nullable().optional(),
  currency: z.string().regex(/^[A-Z]{3}$/).nullable().optional(),
  comment: z.string().max(4000).nullable().optional(),
});

interface Profile { id: string; code: string; version: number; status: string; definition: ProfileDefinition }
interface Assessment {
  id: string; riskId: string; profileId: string; kind: string; status: string; assessorId: string; campaignId: string | null;
  computedScore: string | null; computedBand: string | null; overrideBand: string | null; overrideReason: string | null;
  finalScore: string | null; finalBand: string | null; exposure: string | null; currency: string | null; version: number;
}
const ACOLS = 'id, risk_id, profile_id, kind, campaign_id, status, assessor_id, computed_score, computed_band, override_band, override_reason, final_score, final_band, exposure, currency, comment, due_date, submitted_at, decided_at, version';

@Injectable()
export class AssessmentService {
  constructor(
    private readonly audit: AuditService,
    private readonly authz: AuthzService,
    private readonly risks: RiskService,
    private readonly workflow: WorkflowService,
    private readonly appetite: AppetiteService,
    private readonly notifications: NotificationService,
  ) {}

  // ---------- profiles ----------
  async activeProfile(q: Tx): Promise<Profile> {
    const p = await q.one<Profile>("SELECT id, code, version, status, definition FROM scoring_profile WHERE status = 'active'");
    if (!p) throw badRequest('no_active_profile', 'No scoring profile is active for this tenant');
    return p;
  }

  profile(q: Tx, id: string) {
    return q.one<Profile>('SELECT id, code, version, name, status, definition, effective_from, activated_at FROM scoring_profile WHERE id = $1', [id]);
  }

  listProfiles(q: Tx) {
    return q.query('SELECT id, code, version, name, status, effective_from, activated_at, created_at FROM scoring_profile ORDER BY code, version');
  }

  /** New profiles start as drafts; the next version number is assigned per code. */
  async createProfile(q: Tx, actor: string, input: { code: string; name: string; definition: unknown }) {
    const def = this.parseDefinition(input.definition);
    const next = await q.one<{ v: number }>('SELECT coalesce(max(version), 0) + 1 AS v FROM scoring_profile WHERE code = $1', [input.code]);
    const id = newId();
    await q.query('INSERT INTO scoring_profile (tenant_id, id, code, version, name, definition, created_by) VALUES ($1, $2, $3, $4, $5, $6, $7)', [
      q.tenantId, id, input.code, next!.v, input.name, JSON.stringify(def), actor,
    ]);
    await this.audit.record(q, { objectType: 'SCORING_PROFILE', objectId: id, action: 'create', after: { code: input.code, version: next!.v, name: input.name, definition: def } });
    return this.profile(q, id);
  }

  async updateDraftProfile(q: Tx, id: string, input: { name?: string; definition?: unknown }) {
    const p = await this.profile(q, id);
    if (!p) throw notFound('Scoring profile');
    if (p.status !== 'draft') throw conflict('profile_immutable', 'Active and retired profiles cannot change; create a new version');
    const def = input.definition ? this.parseDefinition(input.definition) : p.definition;
    await q.query('UPDATE scoring_profile SET name = coalesce($2, name), definition = $3 WHERE id = $1', [id, input.name ?? null, JSON.stringify(def)]);
    await this.audit.record(q, { objectType: 'SCORING_PROFILE', objectId: id, action: 'update', before: { definition: p.definition }, after: { definition: def } });
    return this.profile(q, id);
  }

  /** Makes a draft the active profile for new assessments; existing assessments keep their pinned version. */
  async activateProfile(q: Tx, actor: string, id: string, effectiveFrom?: string) {
    const p = await this.profile(q, id);
    if (!p) throw notFound('Scoring profile');
    if (p.status !== 'draft' && p.status !== 'scheduled') throw conflict('invalid_status', 'Only a draft or scheduled profile can be activated');
    const today = (await q.one<{ d: string }>('SELECT current_date::text AS d'))!.d;
    // CFG-01: a future date schedules the switch; the change takes effect at the start of that day
    // in the tenant's time zone, through the config-activation job.
    if (effectiveFrom && effectiveFrom > today) {
      if (await q.one("SELECT 1 FROM scoring_profile WHERE status = 'scheduled' AND id <> $1", [id])) throw conflict('already_scheduled', 'Another profile is already scheduled; cancel it first');
      await q.query("UPDATE scoring_profile SET status = 'scheduled', effective_from = $2, activated_by = $3 WHERE id = $1", [id, effectiveFrom, actor]);
      await this.audit.record(q, { objectType: 'SCORING_PROFILE', objectId: id, action: 'update', before: { status: p.status }, after: { status: 'scheduled', effectiveFrom } });
      return this.profile(q, id);
    }
    await q.query("UPDATE scoring_profile SET status = 'retired' WHERE status = 'active'");
    await q.query("UPDATE scoring_profile SET status = 'active', effective_from = current_date, activated_by = $2, activated_at = now() WHERE id = $1", [id, actor]);
    await this.audit.record(q, { objectType: 'SCORING_PROFILE', objectId: id, action: 'update', before: { status: p.status }, after: { status: 'active' } });
    return this.profile(q, id);
  }

  async cancelScheduledProfile(q: Tx, id: string) {
    const r = await q.one("UPDATE scoring_profile SET status = 'draft', effective_from = NULL WHERE id = $1 AND status = 'scheduled' RETURNING id", [id]);
    if (!r) throw conflict('invalid_status', 'This profile is not scheduled');
    await this.audit.record(q, { objectType: 'SCORING_PROFILE', objectId: id, action: 'update', before: { status: 'scheduled' }, after: { status: 'draft' } });
    return this.profile(q, id);
  }

  /** Activates a scheduled profile whose day has come. Assessments already started keep their pinned profile. */
  async activateDueProfiles(q: Tx): Promise<number> {
    const due = await q.one<{ id: string; activatedBy: string }>("SELECT id, activated_by FROM scoring_profile WHERE status = 'scheduled' AND effective_from <= current_date");
    if (!due) return 0;
    await q.query("UPDATE scoring_profile SET status = 'retired' WHERE status = 'active'");
    await q.query("UPDATE scoring_profile SET status = 'active', activated_at = now() WHERE id = $1", [due.id]);
    await this.audit.record(q, { objectType: 'SCORING_PROFILE', objectId: due.id, action: 'update', before: { status: 'scheduled' }, after: { status: 'active', by: 'schedule' } });
    return 1;
  }

  preview(definition: unknown, ratings: Record<string, number>) {
    const def = this.parseDefinition(definition);
    try {
      return computeScore(def, ratings);
    } catch (e) {
      if (e instanceof ScoringError) throw badRequest('invalid_ratings', e.message);
      throw e;
    }
  }

  // ---------- assessments ----------
  async get(q: Tx, user: string, id: string): Promise<Assessment & { scores: unknown[] }> {
    const a = await q.one<Assessment>(
      `SELECT ${ACOLS} FROM assessment a WHERE a.id = $1 AND (a.assessor_id = $2 OR EXISTS (SELECT 1 FROM risk r WHERE r.tenant_id = a.tenant_id AND r.id = a.risk_id AND ${RiskService.visible('$2')}))`,
      [id, user],
    );
    if (!a) throw notFound('Assessment');
    const scores = await q.query('SELECT dimension, level, raw_value, rationale, source FROM assessment_score WHERE assessment_id = $1 ORDER BY dimension', [id]);
    return { ...a, scores };
  }

  forRisk(q: Tx, user: string, riskId: string) {
    return this.risks.get(q, user, riskId).then(() => q.query(`SELECT ${ACOLS} FROM assessment WHERE risk_id = $1 ORDER BY created_at DESC`, [riskId]));
  }

  async create(q: Tx, actor: string, riskId: string, input: z.infer<typeof assessmentInput>, opts: { campaignId?: string; assessorId?: string; dueDate?: string } = {}) {
    const risk = await this.risks.get(q, actor, riskId);
    if (risk.status === 'retired') throw conflict('risk_retired', 'A retired risk cannot be assessed');
    if (risk.ownerId !== actor) await this.authz.assert(q, actor, 'RISK_ASSESSMENT', 'CREATE', { orgUnitId: risk.orgUnitId });
    else await this.authz.assert(q, actor, 'RISK_ASSESSMENT', 'CREATE');
    if (await q.one("SELECT 1 FROM assessment WHERE risk_id = $1 AND kind = $2 AND status IN ('draft', 'in_review')", [riskId, input.kind])) {
      throw conflict('assessment_open', `This risk already has an open ${input.kind} assessment`);
    }
    const profile = await this.activeProfile(q);
    const id = newId();
    await q.query(
      `INSERT INTO assessment (tenant_id, id, risk_id, profile_id, kind, campaign_id, assessor_id, due_date, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
      [q.tenantId, id, riskId, profile.id, input.kind, opts.campaignId ?? null, opts.assessorId ?? actor, opts.dueDate ?? null, actor],
    );
    await this.writeRatings(q, id, profile.definition, input);
    const after = await this.get(q, actor, id);
    await this.audit.record(q, { objectType: 'ASSESSMENT', objectId: id, action: 'create', after: { ...after } });
    return after;
  }

  async update(q: Tx, actor: string, id: string, version: number, input: z.infer<typeof assessmentUpdate>) {
    const before = await this.get(q, actor, id);
    if (before.assessorId !== actor) throw forbidden('Only the assessor can edit this assessment');
    if (before.status !== 'draft') throw conflict('invalid_status', 'Only draft assessments can be edited');
    const ok = await q.one('UPDATE assessment SET version = version + 1, updated_at = now() WHERE id = $1 AND version = $2 RETURNING id', [id, version]);
    if (!ok) throw preconditionFailed();
    const profile = (await this.profile(q, before.profileId))!;
    const changes = Object.fromEntries(Object.entries(input).filter(([, v]) => v !== undefined));
    await this.writeRatings(q, id, profile.definition, { ...this.currentInput(before), ...changes });
    const after = await this.get(q, actor, id);
    await this.audit.record(q, { objectType: 'ASSESSMENT', objectId: id, action: 'update', before: { ...before }, after: { ...after } });
    return after;
  }

  /** Submits a complete draft for approval by a risk manager covering the risk's org unit. */
  async submit(q: Tx, actor: string, id: string) {
    const a = await this.get(q, actor, id);
    if (a.assessorId !== actor) throw forbidden('Only the assessor can submit this assessment');
    if (a.status !== 'draft') throw conflict('invalid_status', 'Only draft assessments can be submitted');
    if (a.computedScore === null) throw badRequest('assessment_incomplete', 'Rate every scored dimension before submitting');
    const risk = (await q.one<{ orgUnitId: string }>('SELECT org_unit_id FROM risk WHERE id = $1', [a.riskId]))!;
    const open = await this.workflow.openFor(q, ASSESSMENT_WORKFLOW, id);
    const inst = open ?? (await this.workflow.start(q, actor, { objectType: ASSESSMENT_WORKFLOW, objectId: id, orgUnitId: risk.orgUnitId }));
    return this.workflow.act(q, actor, inst.id, 'submit');
  }

  /** Workflow hook. On approval the final score is posted to the ledger, escalated by band and checked against appetite. */
  async onState(q: Tx, id: string, state: string) {
    const status = ({ draft: 'draft', in_review: 'in_review', approved: 'approved', rejected: 'rejected' } as Record<string, string>)[state];
    if (!status) return;
    const a = (await q.one<Assessment>(`SELECT ${ACOLS} FROM assessment WHERE id = $1`, [id]))!;
    await q.query(
      `UPDATE assessment SET status = $2, submitted_at = CASE WHEN $2 = 'in_review' THEN now() ELSE submitted_at END,
              decided_at = CASE WHEN $2 IN ('approved', 'rejected') THEN now() ELSE decided_at END, version = version + 1, updated_at = now()
        WHERE id = $1`,
      [id, status],
    );
    await this.audit.record(q, { objectType: 'ASSESSMENT', objectId: id, action: 'transition', before: { status: a.status }, after: { status } });
    if (status !== 'approved') return;
    await q.query(
      `INSERT INTO risk_score_ledger (tenant_id, id, risk_id, assessment_id, profile_id, score_type, score, band_code, exposure, currency)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
      [q.tenantId, newId(), a.riskId, a.id, a.profileId, a.kind, a.finalScore, a.finalBand, a.exposure, a.currency],
    );
    const profile = (await this.profile(q, a.profileId))!;
    const band = profile.definition.bands.find((b) => b.code === a.finalBand);
    const risk = (await q.one<{ orgUnitId: string; ownerId: string; riskNo: string }>('SELECT org_unit_id, owner_id, risk_no FROM risk WHERE id = $1', [a.riskId]))!;
    if (band?.escalateToRole) {
      const role = await q.one<{ id: string }>('SELECT id FROM role WHERE code = $1', [band.escalateToRole]);
      const holders = role ? await this.authz.roleHolders(q, role.id, risk.orgUnitId) : [];
      await this.notifications.notify(q, holders, 'risk.band_escalation', { riskId: a.riskId, riskNo: risk.riskNo, kind: a.kind, band: a.finalBand, score: Number(a.finalScore) });
    }
    if (a.kind === 'residual') await this.appetite.evaluate(q, a.riskId, Number(a.finalScore), a.finalBand!);
  }

  private currentInput(a: Assessment & { scores: unknown[] }): z.infer<typeof assessmentUpdate> {
    const ratings: Record<string, { level: number; rationale?: string }> = {};
    for (const s of a.scores as { dimension: string; level: number; rationale: string | null }[]) ratings[s.dimension] = { level: s.level, ...(s.rationale ? { rationale: s.rationale } : {}) };
    return {
      ratings,
      overrideBand: a.overrideBand, overrideReason: a.overrideReason,
      exposure: a.exposure === null ? null : Number(a.exposure), currency: a.currency,
    };
  }

  /** Stores ratings and recomputes. An override needs a reason; the computed score is always kept beside it. */
  private async writeRatings(q: Tx, id: string, def: ProfileDefinition, input: z.infer<typeof assessmentUpdate>) {
    const ratings = input.ratings ?? {};
    for (const [k, r] of Object.entries(ratings)) {
      const dim = def.dimensions.find((d) => d.key === k);
      if (!dim) throw badRequest('invalid_ratings', `unknown dimension ${k}`);
      if (r.level > dim.levels.length) throw badRequest('invalid_ratings', `${k} must be a level from 1 to ${dim.levels.length}`);
    }
    if ((input.overrideBand ?? null) !== null && !(input.overrideReason ?? null)) throw badRequest('override_reason_required', 'An override needs a reason');
    if (input.overrideBand && bandRank(def, input.overrideBand) < 0) throw badRequest('invalid_band', `Band ${input.overrideBand} is not in the profile`);
    if (input.exposure != null && !input.currency) throw badRequest('currency_required', 'Give a currency with an exposure amount');

    await q.query('DELETE FROM assessment_score WHERE assessment_id = $1', [id]);
    for (const [k, r] of Object.entries(ratings)) {
      await q.query('INSERT INTO assessment_score (tenant_id, assessment_id, dimension, level, raw_value, rationale) VALUES ($1, $2, $3, $4, $5, $6)', [
        q.tenantId, id, k, r.level, r.rawValue ?? null, r.rationale ?? null,
      ]);
    }
    const complete = def.scoredDimensions.every((k) => ratings[k]);
    const result = complete ? computeScore(def, Object.fromEntries(Object.entries(ratings).map(([k, r]) => [k, r.level]))) : null;
    const override = input.overrideBand ?? null;
    await q.query(
      `UPDATE assessment SET computed_score = $2, computed_band = $3, override_band = $4, override_reason = $5,
              final_score = $2, final_band = coalesce($4, $3), exposure = $6, currency = $7, comment = coalesce($8, comment)
        WHERE id = $1`,
      [id, result?.score ?? null, result?.band.code ?? null, override, override ? input.overrideReason : null, input.exposure ?? null, input.currency ?? null, input.comment ?? null],
    );
  }

  private parseDefinition(d: unknown): ProfileDefinition {
    const r = profileDefinition.safeParse(d);
    if (!r.success) throw badRequest('invalid_profile', 'The scoring profile is not valid', { errors: r.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })) });
    return r.data;
  }

  // ---------- campaigns ----------
  async createCampaign(q: Tx, actor: string, input: { name: string; kind: 'inherent' | 'residual' | 'target'; scopeOrgId: string; includeChildren: boolean; dueDate: string }) {
    await this.authz.assert(q, actor, 'RISK_ASSESSMENT', 'CAMPAIGN', { orgUnitId: input.scopeOrgId });
    const id = newId();
    await q.query(
      'INSERT INTO assessment_campaign (tenant_id, id, name, kind, scope_org_id, include_children, due_date, created_by) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)',
      [q.tenantId, id, input.name, input.kind, input.scopeOrgId, input.includeChildren, input.dueDate, actor],
    );
    await this.audit.record(q, { objectType: 'ASSESSMENT_CAMPAIGN', objectId: id, action: 'create', after: { ...input } });
    return this.campaign(q, id);
  }

  /** Campaigns with their progress counts, newest first (UAS-02). */
  campaigns(q: Tx) {
    return q.query(
      `SELECT c.id, c.name, c.kind, c.scope_org_id, c.include_children, c.due_date, c.status, c.launched_at,
              count(a.id)::int AS total,
              count(a.id) FILTER (WHERE a.status IN ('approved', 'rejected'))::int AS done,
              count(a.id) FILTER (WHERE a.status IN ('draft', 'in_review') AND a.due_date < current_date)::int AS overdue
         FROM assessment_campaign c LEFT JOIN assessment a ON a.tenant_id = c.tenant_id AND a.campaign_id = c.id
        GROUP BY c.tenant_id, c.id ORDER BY c.due_date DESC, c.name LIMIT 200`,
    );
  }

  campaign(q: Tx, id: string) {
    return q.one('SELECT id, name, kind, scope_org_id, include_children, due_date, status, launched_at FROM assessment_campaign WHERE id = $1', [id]);
  }

  /** Creates a draft assessment for every active risk in scope that has none open, assigned to the risk owner. */
  async launch(q: Tx, actor: string, id: string) {
    const c = await q.one<{ id: string; kind: 'inherent' | 'residual' | 'target'; scopeOrgId: string; includeChildren: boolean; dueDate: string; status: string; name: string }>(
      'SELECT id, kind, scope_org_id, include_children, due_date, status, name FROM assessment_campaign WHERE id = $1 FOR UPDATE',
      [id],
    );
    if (!c) throw notFound('Campaign');
    if (c.status !== 'draft') throw conflict('invalid_status', 'This campaign has already been launched');
    await this.authz.assert(q, actor, 'RISK_ASSESSMENT', 'CAMPAIGN', { orgUnitId: c.scopeOrgId });
    const risks = await q.query<{ id: string; ownerId: string }>(
      `SELECT r.id, r.owner_id FROM risk r JOIN org_unit ro ON ro.tenant_id = r.tenant_id AND ro.id = r.org_unit_id
         JOIN org_unit s ON s.tenant_id = r.tenant_id AND s.id = $1
        WHERE r.status = 'active' AND (ro.id = s.id OR ($2 AND ro.path LIKE s.path || '%'))
          AND NOT EXISTS (SELECT 1 FROM assessment a WHERE a.risk_id = r.id AND a.kind = $3 AND a.status IN ('draft', 'in_review'))`,
      [c.scopeOrgId, c.includeChildren, c.kind],
    );
    const profile = await this.activeProfile(q);
    for (const r of risks) {
      await q.query(
        `INSERT INTO assessment (tenant_id, id, risk_id, profile_id, kind, campaign_id, assessor_id, due_date, created_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
        [q.tenantId, newId(), r.id, profile.id, c.kind, c.id, r.ownerId, c.dueDate, actor],
      );
    }
    await q.query("UPDATE assessment_campaign SET status = 'launched', launched_at = now() WHERE id = $1", [id]);
    await this.notifications.notify(q, risks.map((r) => r.ownerId), 'assessment.requested', { campaignId: id, campaign: c.name, dueDate: c.dueDate });
    await this.audit.record(q, { objectType: 'ASSESSMENT_CAMPAIGN', objectId: id, action: 'update', before: { status: 'draft' }, after: { status: 'launched', assessments: risks.length } });
    return { launched: risks.length };
  }

  progress(q: Tx, id: string) {
    return q.query(
      `SELECT status, count(*)::int AS count, count(*) FILTER (WHERE due_date < current_date AND status IN ('draft', 'in_review'))::int AS overdue
         FROM assessment WHERE campaign_id = $1 GROUP BY status ORDER BY status`,
      [id],
    );
  }

  /** Open assessments assigned to the user. */
  mine(q: Tx, user: string) {
    return q.query(`SELECT ${ACOLS} FROM assessment WHERE assessor_id = $1 AND status IN ('draft', 'in_review') ORDER BY due_date NULLS LAST`, [user]);
  }

  /** Risks visible to the user with their current inherent and residual band, for a heatmap. */
  heatmapSource(q: Tx, user: string) {
    return q.query(
      `SELECT r.id, r.risk_no, r.title, s.score_type, s.score, s.band_code, a.likelihood, a.impact
         FROM risk r JOIN v_risk_current_score s ON s.risk_id = r.id
         LEFT JOIN LATERAL (SELECT max(level) FILTER (WHERE dimension = 'likelihood') AS likelihood, max(level) FILTER (WHERE dimension = 'impact') AS impact
                              FROM assessment_score x WHERE x.tenant_id = s.tenant_id AND x.assessment_id = s.assessment_id) a ON true
        WHERE r.status = 'active' AND ${coversOrg('RISK', 'DISPLAY', 'r.org_unit_id', '$1')}`,
      [user],
    );
  }
}
