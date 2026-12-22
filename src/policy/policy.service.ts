import { createHash } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { z } from 'zod';
import { AuditService } from '../audit/audit.service.js';
import { badRequest, conflict, forbidden, notFound, preconditionFailed } from '../common/errors.js';
import { newId } from '../common/ids.js';
import { ComplianceService } from '../compliance/compliance.service.js';
import { NumberRangeService } from '../customizing/customizing.js';
import { Tx } from '../database/db.service.js';
import { assertDifferentActors, AuthzService, coversOrg } from '../iam/authz.service.js';
import { NotificationService } from '../notifications/notifications.js';

const sha = (s: string) => createHash('sha256').update(s.normalize('NFC')).digest('hex');
const CATEGORIES = ['information_security', 'risk', 'compliance', 'hr', 'finance', 'operations', 'conduct', 'privacy', 'other'] as const;

export const policyCreate = z.object({
  title: z.string().trim().min(3).max(300),
  category: z.enum(CATEGORIES),
  ownerId: z.string().uuid(),
  orgUnitId: z.string().uuid(),
  reviewMonths: z.number().int().min(1).max(60).default(12),
  // The first version's text.
  content: z.string().trim().min(20).max(500_000),
  ext: z.record(z.string(), z.unknown()).default({}),
});
export const policyUpdate = z.object({
  title: z.string().trim().min(3).max(300).optional(),
  category: z.enum(CATEGORIES).optional(),
  ownerId: z.string().uuid().optional(),
  reviewMonths: z.number().int().min(1).max(60).optional(),
  ext: z.record(z.string(), z.unknown()).optional(),
});
export const versionCreate = z.object({
  content: z.string().trim().min(20).max(500_000),
  changeSummary: z.string().trim().min(5).max(4000),
  changeKind: z.enum(['material', 'minor']).default('material'),
});
export const versionUpdate = versionCreate.partial();
export const decisionInput = z.object({
  decision: z.enum(['approve', 'reject']),
  note: z.string().trim().max(4000).optional(),
  // Publish on approval, or on this date.
  effectiveFrom: z.iso.date().optional(),
});
export const reviewInput = z.object({ outcome: z.enum(['no_change', 'revision_started']), note: z.string().trim().min(10).max(4000) });
export const mappingInput = z.object({ objectType: z.enum(['REQUIREMENT', 'CONTROL', 'RISK']), objectId: z.string().uuid(), note: z.string().max(1000).optional(), mapped: z.boolean().default(true) });
export const campaignCreate = z.object({
  title: z.string().trim().min(3).max(300),
  policyIds: z.array(z.string().uuid()).min(1).max(20),
  audience: z.object({
    orgUnits: z.array(z.object({ orgUnitId: z.string().uuid(), includeChildren: z.boolean().default(true) })).min(1).max(100),
    roleCodes: z.array(z.string().regex(/^[A-Z][A-Z0-9_]{1,39}$/)).max(20).default([]),
  }),
  dueDate: z.iso.date(),
});
export const attestInput = z.object({ decision: z.enum(['attest', 'decline']), comment: z.string().trim().max(2000).optional(), contentHashes: z.array(z.string().regex(/^[0-9a-f]{64}$/)).max(20) });

const PCOLS = `p.id, p.policy_no, p.title, p.category, p.owner_id, p.org_unit_id, p.review_months, p.current_version_id, p.next_review_on::text, p.status, p.ext, p.version, p.created_at, p.updated_at`;
const VCOLS = `v.id, v.policy_id, v.version_no, v.content, v.content_sha256, v.change_summary, v.change_kind, v.status, v.effective_from::text, v.author_id, v.approved_by, v.approved_at, v.published_at, v.decision_note, v.created_at`;

interface PolicyRow { id: string; policyNo: string; title: string; ownerId: string; orgUnitId: string; reviewMonths: number; currentVersionId: string | null; status: string; version: number }
interface VersionRow { id: string; policyId: string; versionNo: number; content: string; contentSha256: string; status: string; authorId: string; changeKind: string; effectiveFrom: string | null }

@Injectable()
export class PolicyService {
  constructor(
    private readonly audit: AuditService,
    private readonly authz: AuthzService,
    private readonly ranges: NumberRangeService,
    private readonly notifications: NotificationService,
    private readonly compliance: ComplianceService,
  ) {}

  private canManage(q: Tx, user: string, p: { orgUnitId: string }) {
    return this.authz.has(q, user, 'POLICY', 'CHANGE', { orgUnitId: p.orgUnitId });
  }

  /**
   * Published policies are readable by anyone with POLICY/DISPLAY (every employee). Drafts and
   * history only by those who manage or approve policies in that org unit.
   */
  async policy(q: Tx, user: string, id: string) {
    const p = await q.one<PolicyRow>(`SELECT ${PCOLS} FROM policy p WHERE p.id = $1`, [id]);
    if (!p) throw notFound('Policy');
    const manage = (await this.canManage(q, user, p)) || (await this.authz.has(q, user, 'POLICY', 'APPROVE', { orgUnitId: p.orgUnitId }));
    if (!manage && (p.status !== 'active' || !(await this.authz.has(q, user, 'POLICY', 'DISPLAY')))) throw notFound('Policy');
    return { p, manage };
  }

  async detail(q: Tx, user: string, id: string) {
    const { p, manage } = await this.policy(q, user, id);
    const current = p.currentVersionId ? await q.one(`SELECT ${VCOLS} FROM policy_version v WHERE v.id = $1`, [p.currentVersionId]) : null;
    if (!manage) return { ...p, current };
    const versions = await q.query('SELECT id, version_no, status, change_kind, change_summary, effective_from::text, author_id, approved_by, approved_at, published_at FROM policy_version WHERE policy_id = $1 ORDER BY version_no DESC', [id]);
    const mappings = await q.query(
      `SELECT m.object_type, m.object_id, m.note, coalesce(r.ref || ' ' || r.title, c.control_no || ' ' || c.title, k.risk_no || ' ' || k.title) AS label
         FROM policy_mapping m
         LEFT JOIN requirement r ON m.object_type = 'REQUIREMENT' AND r.id = m.object_id
         LEFT JOIN control c ON m.object_type = 'CONTROL' AND c.tenant_id = m.tenant_id AND c.id = m.object_id
         LEFT JOIN risk k ON m.object_type = 'RISK' AND k.tenant_id = m.tenant_id AND k.id = m.object_id
        WHERE m.policy_id = $1 ORDER BY m.object_type, label`,
      [id],
    );
    const reviews = await q.query('SELECT id, outcome, note, reviewed_by, reviewed_at, version_id FROM policy_review WHERE policy_id = $1 ORDER BY reviewed_at DESC', [id]);
    return { ...p, current, versions, mappings, reviews };
  }

  /** The library. Managers see drafts and retired policies in their scope; everyone sees what is in force. */
  list(q: Tx, user: string, f: { category?: string; status?: string; search?: string }) {
    return q.query(
      `SELECT p.id, p.policy_no, p.title, p.category, p.owner_id, p.status, p.next_review_on::text, v.version_no AS current_version, v.effective_from::text,
              (p.status = 'active' AND p.next_review_on < current_date) AS review_overdue
         FROM policy p LEFT JOIN policy_version v ON v.tenant_id = p.tenant_id AND v.id = p.current_version_id
        WHERE (p.status = 'active' OR ${coversOrg('POLICY', 'CHANGE', 'p.org_unit_id', '$1')} OR ${coversOrg('POLICY', 'APPROVE', 'p.org_unit_id', '$1')})
          AND ($2::text IS NULL OR p.category = $2) AND ($3::text IS NULL OR p.status = $3) AND ($4::text IS NULL OR p.title ILIKE '%' || $4 || '%')
        ORDER BY p.policy_no`,
      [user, f.category ?? null, f.status ?? null, f.search ?? null],
    );
  }

  async create(q: Tx, actor: string, input: z.infer<typeof policyCreate>) {
    await this.authz.assert(q, actor, 'POLICY', 'CHANGE', { orgUnitId: input.orgUnitId });
    const id = newId();
    const no = await this.ranges.next(q, 'POLICY');
    await q.query('INSERT INTO policy (tenant_id, id, policy_no, title, category, owner_id, org_unit_id, review_months, ext) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)', [
      q.tenantId, id, no, input.title, input.category, input.ownerId, input.orgUnitId, input.reviewMonths, input.ext,
    ]);
    await this.insertVersion(q, actor, id, 1, input.content, 'First version', 'material');
    await this.audit.record(q, { objectType: 'POLICY', objectId: id, action: 'create', after: { policyNo: no, title: input.title, category: input.category, ownerId: input.ownerId } });
    return this.detail(q, actor, id);
  }

  private async insertVersion(q: Tx, actor: string, policyId: string, no: number, content: string, summary: string, kind: string) {
    const vid = newId();
    await q.query('INSERT INTO policy_version (tenant_id, id, policy_id, version_no, content, content_sha256, change_summary, change_kind, author_id) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)', [
      q.tenantId, vid, policyId, no, content, sha(content), summary, kind, actor,
    ]);
    return vid;
  }

  async update(q: Tx, actor: string, id: string, version: number, input: z.infer<typeof policyUpdate>) {
    const { p } = await this.policy(q, actor, id);
    await this.authz.assert(q, actor, 'POLICY', 'CHANGE', { orgUnitId: p.orgUnitId });
    const r = await q.one(
      `UPDATE policy SET title = coalesce($3, title), category = coalesce($4, category), owner_id = coalesce($5, owner_id), review_months = coalesce($6, review_months),
              ext = coalesce($7, ext), version = version + 1, updated_at = now() WHERE id = $1 AND version = $2 RETURNING id`,
      [id, version, input.title ?? null, input.category ?? null, input.ownerId ?? null, input.reviewMonths ?? null, input.ext ?? null],
    );
    if (!r) throw preconditionFailed();
    await this.audit.record(q, { objectType: 'POLICY', objectId: id, action: 'update', before: { title: p.title, ownerId: p.ownerId, reviewMonths: p.reviewMonths }, after: { ...input } });
    return this.detail(q, actor, id);
  }

  async retire(q: Tx, actor: string, id: string, note: string) {
    const { p } = await this.policy(q, actor, id);
    await this.authz.assert(q, actor, 'POLICY', 'APPROVE', { orgUnitId: p.orgUnitId });
    if (p.status === 'retired') throw conflict('invalid_status', 'Already retired');
    await q.query("UPDATE policy SET status = 'retired', next_review_on = NULL, version = version + 1, updated_at = now() WHERE id = $1", [id]);
    await q.query("UPDATE policy_version SET status = 'rejected', decision_note = 'Policy retired' WHERE policy_id = $1 AND status IN ('draft', 'in_review', 'approved')", [id]);
    await this.audit.record(q, { objectType: 'POLICY', objectId: id, action: 'update', before: { status: p.status }, after: { status: 'retired', note } });
    return this.detail(q, actor, id);
  }

  // ---------- versions, review and approval (POL-01, POL-02) ----------

  private async versionRow(q: Tx, actor: string, vid: string) {
    const v = await q.one<VersionRow>(`SELECT ${VCOLS} FROM policy_version v WHERE v.id = $1`, [vid]);
    if (!v) throw notFound('Policy version');
    const { p, manage } = await this.policy(q, actor, v.policyId);
    if (!manage && v.id !== p.currentVersionId) throw notFound('Policy version');
    return { v, p };
  }

  async version(q: Tx, actor: string, vid: string) {
    return (await this.versionRow(q, actor, vid)).v;
  }

  async newVersion(q: Tx, actor: string, policyId: string, input: z.infer<typeof versionCreate>) {
    const { p } = await this.policy(q, actor, policyId);
    await this.authz.assert(q, actor, 'POLICY', 'CHANGE', { orgUnitId: p.orgUnitId });
    if (p.status === 'retired') throw conflict('invalid_status', 'The policy is retired');
    if (await q.one("SELECT 1 FROM policy_version WHERE policy_id = $1 AND status IN ('draft', 'in_review', 'approved')", [policyId])) throw conflict('version_open', 'A new version is already being prepared');
    const current = p.currentVersionId ? await q.one<{ contentSha256: string }>('SELECT content_sha256 FROM policy_version WHERE id = $1', [p.currentVersionId]) : null;
    if (current && current.contentSha256 === sha(input.content)) throw badRequest('no_change', 'The text is the same as the version in force; record a review with no change instead');
    const no = (await q.one<{ n: number }>('SELECT max(version_no) + 1 AS n FROM policy_version WHERE policy_id = $1', [policyId]))!.n;
    const vid = await this.insertVersion(q, actor, policyId, no, input.content, input.changeSummary, input.changeKind);
    await this.audit.record(q, { objectType: 'POLICY', objectId: policyId, action: 'update', before: null, after: { versionStarted: no, changeKind: input.changeKind, changeSummary: input.changeSummary } });
    return this.version(q, actor, vid);
  }

  async editVersion(q: Tx, actor: string, vid: string, input: z.infer<typeof versionUpdate>) {
    const { v, p } = await this.versionRow(q, actor, vid);
    await this.authz.assert(q, actor, 'POLICY', 'CHANGE', { orgUnitId: p.orgUnitId });
    if (v.status !== 'draft') throw conflict('invalid_status', 'Only a draft version can be edited');
    await q.query(
      'UPDATE policy_version SET content = coalesce($2, content), content_sha256 = coalesce($3, content_sha256), change_summary = coalesce($4, change_summary), change_kind = coalesce($5, change_kind) WHERE id = $1',
      [vid, input.content ?? null, input.content ? sha(input.content) : null, input.changeSummary ?? null, input.changeKind ?? null],
    );
    await this.audit.record(q, { objectType: 'POLICY', objectId: p.id, action: 'update', before: { versionNo: v.versionNo, sha256: v.contentSha256 }, after: { versionNo: v.versionNo, edited: Object.keys(input) } });
    return this.version(q, actor, vid);
  }

  async submit(q: Tx, actor: string, vid: string) {
    const { v, p } = await this.versionRow(q, actor, vid);
    await this.authz.assert(q, actor, 'POLICY', 'CHANGE', { orgUnitId: p.orgUnitId });
    if (v.status !== 'draft') throw conflict('invalid_status', `Only a draft can be submitted (this one is ${v.status})`);
    await q.query("UPDATE policy_version SET status = 'in_review' WHERE id = $1", [vid]);
    await this.audit.record(q, { objectType: 'POLICY', objectId: p.id, action: 'update', before: { version: v.versionNo, status: 'draft' }, after: { version: v.versionNo, status: 'in_review' } });
    const approvers = (await this.authz.holders(q, 'POLICY', 'APPROVE', p.orgUnitId)).filter((u) => u !== v.authorId);
    await this.notifications.notify(q, approvers, 'approval.requested', { objectType: 'POLICY', objectId: p.id, title: `${p.policyNo} v${v.versionNo}: ${p.title}` });
    return this.version(q, actor, vid);
  }

  /**
   * The author never approves their own version. Approval publishes at once, or on the effective
   * date (the daily job publishes approved versions whose date has come).
   */
  async decide(q: Tx, actor: string, vid: string, input: z.infer<typeof decisionInput>) {
    const { v, p } = await this.versionRow(q, actor, vid);
    await this.authz.assert(q, actor, 'POLICY', 'APPROVE', { orgUnitId: p.orgUnitId });
    if (v.status !== 'in_review') throw conflict('invalid_status', `Only a version in review can be decided (this one is ${v.status})`);
    assertDifferentActors(actor, v.authorId, 'the author of a policy version cannot approve it');
    const today = new Date().toISOString().slice(0, 10);
    if (input.decision === 'reject') {
      await q.query("UPDATE policy_version SET status = 'rejected', decision_note = $2 WHERE id = $1", [vid, input.note ?? null]);
    } else {
      if (input.effectiveFrom && input.effectiveFrom < today) throw badRequest('invalid_effective_from', 'The effective date cannot be in the past');
      const eff = input.effectiveFrom ?? today;
      await q.query("UPDATE policy_version SET status = 'approved', approved_by = $2, approved_at = now(), effective_from = $3, decision_note = $4 WHERE id = $1", [vid, actor, eff, input.note ?? null]);
      if (eff <= today) await this.publish(q, vid);
    }
    await this.audit.record(q, { objectType: 'POLICY', objectId: p.id, action: 'update', before: { version: v.versionNo, status: 'in_review' }, after: { version: v.versionNo, decision: input.decision, effectiveFrom: input.effectiveFrom, note: input.note } });
    return this.version(q, actor, vid);
  }

  private async publish(q: Tx, vid: string) {
    const v = (await q.one<{ policyId: string; versionNo: number }>('SELECT policy_id, version_no FROM policy_version WHERE id = $1', [vid]))!;
    await q.query("UPDATE policy_version SET status = 'superseded' WHERE policy_id = $1 AND status = 'published'", [v.policyId]);
    await q.query("UPDATE policy_version SET status = 'published', published_at = now() WHERE id = $1", [vid]);
    await q.query(
      "UPDATE policy SET status = 'active', current_version_id = $2, next_review_on = current_date + make_interval(months => review_months), version = version + 1, updated_at = now() WHERE id = $1",
      [v.policyId, vid],
    );
    await this.audit.record(q, { objectType: 'POLICY', objectId: v.policyId, action: 'update', before: null, after: { published: v.versionNo } });
  }

  /** A periodic review either confirms the policy unchanged or starts a revision (POL-02). */
  async review(q: Tx, actor: string, policyId: string, input: z.infer<typeof reviewInput>) {
    const { p } = await this.policy(q, actor, policyId);
    if (actor !== p.ownerId) await this.authz.assert(q, actor, 'POLICY', 'CHANGE', { orgUnitId: p.orgUnitId });
    if (p.status !== 'active' || !p.currentVersionId) throw conflict('invalid_status', 'Only a policy in force can be reviewed');
    const id = newId();
    await q.query('INSERT INTO policy_review (tenant_id, id, policy_id, version_id, outcome, note, reviewed_by) VALUES ($1, $2, $3, $4, $5, $6, $7)', [q.tenantId, id, policyId, p.currentVersionId, input.outcome, input.note, actor]);
    // Confirming unchanged restarts the cycle; a revision keeps the due date until the new version is published.
    if (input.outcome === 'no_change') await q.query('UPDATE policy SET next_review_on = current_date + make_interval(months => review_months), version = version + 1, updated_at = now() WHERE id = $1', [policyId]);
    await this.audit.record(q, { objectType: 'POLICY', objectId: policyId, action: 'update', before: null, after: { review: input.outcome, note: input.note } });
    return this.detail(q, actor, policyId);
  }

  // ---------- mapping (POL-04) ----------

  async map(q: Tx, actor: string, policyId: string, input: z.infer<typeof mappingInput>) {
    const { p } = await this.policy(q, actor, policyId);
    await this.authz.assert(q, actor, 'POLICY', 'CHANGE', { orgUnitId: p.orgUnitId });
    const table = { REQUIREMENT: 'requirement', CONTROL: 'control', RISK: 'risk' }[input.objectType];
    if (!(await q.one(`SELECT 1 FROM ${table} WHERE id = $1`, [input.objectId]))) throw badRequest('invalid_object', `No such ${table}`);
    if (input.mapped) {
      await q.query('INSERT INTO policy_mapping (tenant_id, policy_id, object_type, object_id, note) VALUES ($1, $2, $3, $4, $5) ON CONFLICT (tenant_id, policy_id, object_type, object_id) DO UPDATE SET note = EXCLUDED.note', [
        q.tenantId, policyId, input.objectType, input.objectId, input.note ?? null,
      ]);
    } else {
      await q.query('DELETE FROM policy_mapping WHERE policy_id = $1 AND object_type = $2 AND object_id = $3', [policyId, input.objectType, input.objectId]);
    }
    await this.audit.record(q, { objectType: 'POLICY', objectId: policyId, action: 'update', before: null, after: { [input.mapped ? 'mapped' : 'unmapped']: { type: input.objectType, id: input.objectId } } });
    return this.detail(q, actor, policyId);
  }

  /**
   * Which applicable requirements of a framework have a policy in force behind them, directly or
   * through a mapped control. A requirement with controls but no policy is a "control_only" gap.
   */
  async coverage(q: Tx, user: string, frameworkId: string, orgUnitId: string) {
    await this.authz.assert(q, user, 'COMPLIANCE', 'DISPLAY', { orgUnitId });
    const cov = await this.compliance.coverage(q, frameworkId, orgUnitId);
    const ids = cov.items.map((i) => i.requirementId);
    const rows = await q.query<{ requirementId: string; policyId: string; policyNo: string; title: string; via: string }>(
      `SELECT m.object_id AS requirement_id, p.id AS policy_id, p.policy_no, p.title, 'direct' AS via
         FROM policy_mapping m JOIN policy p ON p.tenant_id = m.tenant_id AND p.id = m.policy_id
        WHERE m.object_type = 'REQUIREMENT' AND m.object_id = ANY($1) AND p.status = 'active'
       UNION
       SELECT cr.requirement_id, p.id, p.policy_no, p.title, 'control'
         FROM control_requirement_map cr JOIN policy_mapping m ON m.tenant_id = cr.tenant_id AND m.object_type = 'CONTROL' AND m.object_id = cr.control_id
         JOIN policy p ON p.tenant_id = m.tenant_id AND p.id = m.policy_id
        WHERE cr.requirement_id = ANY($1) AND p.status = 'active'`,
      [ids],
    );
    const by = new Map<string, { policyId: string; policyNo: string; title: string; via: string }[]>();
    for (const r of rows) by.set(r.requirementId, [...(by.get(r.requirementId) ?? []), { policyId: r.policyId, policyNo: r.policyNo, title: r.title, via: r.via }]);
    const items = cov.items.map((i) => {
      const policies = by.get(i.requirementId) ?? [];
      const policyStatus = !i.applicable ? 'not_applicable' : policies.length ? 'covered' : i.controls.length ? 'control_only' : 'gap';
      return { requirementId: i.requirementId, ref: i.ref, title: i.title, applicable: i.applicable, policyStatus, policies, controls: i.controls.length };
    });
    const summary = { covered: 0, control_only: 0, gap: 0, not_applicable: 0 } as Record<string, number>;
    for (const i of items) summary[i.policyStatus]!++;
    return { framework: cov.framework, orgUnitId, summary, items };
  }

  // ---------- attestation campaigns (POL-03) ----------

  async campaign(q: Tx, user: string, id: string) {
    await this.authz.assert(q, user, 'POLICY', 'CAMPAIGN');
    const c = await q.one<{ id: string; campaignNo: string; title: string; status: string; versionIds: string[]; dueDate: string; audience: { orgUnits: { orgUnitId: string; includeChildren: boolean }[]; roleCodes: string[] }; createdBy: string }>(
      'SELECT id, campaign_no, title, version_ids, audience, due_date::text, status, launched_at, closed_at, created_by, created_at FROM attestation_campaign WHERE id = $1',
      [id],
    );
    if (!c) throw notFound('Campaign');
    const stats = (await q.one<Record<string, number>>(
      `SELECT count(*)::int AS total, count(*) FILTER (WHERE status = 'attested')::int AS attested, count(*) FILTER (WHERE status = 'declined')::int AS declined,
              count(*) FILTER (WHERE status = 'pending')::int AS pending, count(*) FILTER (WHERE status = 'overdue')::int AS overdue, count(*) FILTER (WHERE status = 'excused')::int AS excused
         FROM policy_attestation WHERE campaign_id = $1`,
      [id],
    ))!;
    const byUnit = await q.query(
      `SELECT o.id AS org_unit_id, o.name, count(*)::int AS total, count(*) FILTER (WHERE a.status = 'attested')::int AS attested
         FROM policy_attestation a JOIN org_unit o ON o.tenant_id = a.tenant_id AND o.id = a.org_unit_id WHERE a.campaign_id = $1 GROUP BY o.id, o.name ORDER BY o.name`,
      [id],
    );
    const answerable = stats.total! - stats.excused!;
    return { ...c, stats: { ...stats, completionPct: answerable ? Math.round((stats.attested! / answerable) * 1000) / 10 : null }, byOrgUnit: byUnit };
  }

  listCampaigns(q: Tx) {
    return q.query('SELECT id, campaign_no, title, status, due_date::text, launched_at, closed_at FROM attestation_campaign ORDER BY created_at DESC');
  }

  async createCampaign(q: Tx, actor: string, input: z.infer<typeof campaignCreate>) {
    await this.authz.assert(q, actor, 'POLICY', 'CAMPAIGN');
    if (input.dueDate <= new Date().toISOString().slice(0, 10)) throw badRequest('invalid_due_date', 'The due date must be in the future');
    const versions = await q.query<{ policyId: string; currentVersionId: string | null; status: string }>('SELECT id AS policy_id, current_version_id, status FROM policy WHERE id = ANY($1)', [input.policyIds]);
    if (versions.length !== new Set(input.policyIds).size || versions.some((v) => v.status !== 'active' || !v.currentVersionId)) throw badRequest('invalid_policy', 'Every policy must exist and be in force');
    const units = input.audience.orgUnits.map((o) => o.orgUnitId);
    if ((await q.one<{ n: number }>('SELECT count(*)::int AS n FROM org_unit WHERE id = ANY($1)', [units]))!.n !== new Set(units).size) throw badRequest('invalid_org_unit', 'Some org units do not exist');
    const id = newId();
    const no = await this.ranges.next(q, 'ATTESTATION_CAMPAIGN');
    await q.query('INSERT INTO attestation_campaign (tenant_id, id, campaign_no, title, version_ids, audience, due_date, created_by) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)', [
      q.tenantId, id, no, input.title, versions.map((v) => v.currentVersionId), JSON.stringify(input.audience), input.dueDate, actor,
    ]);
    await this.audit.record(q, { objectType: 'ATTESTATION_CAMPAIGN', objectId: id, action: 'create', after: { campaignNo: no, ...input } });
    return this.campaign(q, actor, id);
  }

  /** Active users in the audience's org units, optionally only those holding one of the roles. */
  private async audienceUsers(q: Tx, audience: { orgUnits: { orgUnitId: string; includeChildren: boolean }[]; roleCodes: string[] }) {
    return q.query<{ id: string; orgUnitId: string }>(
      `SELECT DISTINCT u.id, u.org_unit_id FROM app_user u JOIN org_unit uo ON uo.tenant_id = u.tenant_id AND uo.id = u.org_unit_id
         JOIN jsonb_to_recordset($1::jsonb) AS a(org_unit_id uuid, include_children boolean) ON true
         JOIN org_unit ao ON ao.tenant_id = u.tenant_id AND ao.id = a.org_unit_id
        WHERE u.status = 'active' AND (uo.id = ao.id OR (a.include_children AND uo.path LIKE ao.path || '%'))
          AND (cardinality($2::text[]) = 0 OR EXISTS (
                SELECT 1 FROM user_role ur JOIN role r ON r.tenant_id = ur.tenant_id AND r.id = ur.role_id
                 WHERE ur.user_id = u.id AND r.code = ANY($2) AND current_date >= ur.valid_from AND (ur.valid_to IS NULL OR current_date <= ur.valid_to)))`,
      [JSON.stringify(audience.orgUnits.map((o) => ({ org_unit_id: o.orgUnitId, include_children: o.includeChildren }))), audience.roleCodes],
    );
  }

  /** Launch resolves the audience to people; refresh adds joiners and movers while it is open. */
  async launch(q: Tx, actor: string, id: string, refresh = false) {
    const c = await this.campaign(q, actor, id);
    if (refresh ? c.status !== 'open' : c.status !== 'draft') throw conflict('invalid_status', refresh ? 'Only an open campaign can be refreshed' : 'The campaign was already launched');
    const users = await this.audienceUsers(q, c.audience);
    if (!refresh && !users.length) throw conflict('empty_audience', 'Nobody matches the audience');
    const added = await q.query<{ userId: string }>(
      `INSERT INTO policy_attestation (tenant_id, campaign_id, user_id, org_unit_id)
       SELECT $1, $2, x.id, x.org FROM unnest($3::uuid[], $4::uuid[]) AS x(id, org) ON CONFLICT DO NOTHING RETURNING user_id`,
      [q.tenantId, id, users.map((u) => u.id), users.map((u) => u.orgUnitId)],
    );
    if (!refresh) await q.query("UPDATE attestation_campaign SET status = 'open', launched_at = now() WHERE id = $1", [id]);
    await this.audit.record(q, { objectType: 'ATTESTATION_CAMPAIGN', objectId: id, action: 'update', before: { status: c.status }, after: { status: 'open', added: added.length } });
    await this.notifications.notify(q, added.map((a) => a.userId), 'policy.attestation_requested', { campaignNo: c.campaignNo, title: c.title, dueDate: c.dueDate });
    return this.campaign(q, actor, id);
  }

  async excuse(q: Tx, actor: string, id: string, userId: string, reason: string) {
    if (actor === userId) throw forbidden('You cannot excuse yourself');
    const c = await this.campaign(q, actor, id);
    if (c.status !== 'open') throw conflict('invalid_status', 'Only an open campaign');
    const r = await q.one("UPDATE policy_attestation SET status = 'excused', comment = $3, answered_at = now() WHERE campaign_id = $1 AND user_id = $2 AND status IN ('pending', 'overdue') RETURNING user_id", [id, userId, reason]);
    if (!r) throw notFound('Pending attestation');
    await this.audit.record(q, { objectType: 'ATTESTATION_CAMPAIGN', objectId: id, action: 'update', before: null, after: { excused: userId, reason } });
    return this.campaign(q, actor, id);
  }

  /** Closing marks the unanswered as overdue; the record stays for reporting. */
  async close(q: Tx, actor: string, id: string) {
    const c = await this.campaign(q, actor, id);
    if (c.status !== 'open') throw conflict('invalid_status', 'Only an open campaign can be closed');
    await q.query("UPDATE policy_attestation SET status = 'overdue' WHERE campaign_id = $1 AND status = 'pending'", [id]);
    await q.query("UPDATE attestation_campaign SET status = 'closed', closed_at = now() WHERE id = $1", [id]);
    await this.audit.record(q, { objectType: 'ATTESTATION_CAMPAIGN', objectId: id, action: 'update', before: { status: 'open' }, after: { status: 'closed' } });
    return this.campaign(q, actor, id);
  }

  /** The person's own open attestations, with the exact texts to read. */
  async mine(q: Tx, user: string) {
    const rows = await q.query<{ campaignId: string; campaignNo: string; title: string; dueDate: string; status: string; versionIds: string[] }>(
      `SELECT c.id AS campaign_id, c.campaign_no, c.title, c.due_date::text, a.status, c.version_ids
         FROM policy_attestation a JOIN attestation_campaign c ON c.tenant_id = a.tenant_id AND c.id = a.campaign_id
        WHERE a.user_id = $1 AND c.status = 'open' AND a.status IN ('pending', 'overdue') ORDER BY c.due_date`,
      [user],
    );
    return Promise.all(rows.map(async (r) => ({
      ...r,
      policies: await q.query(
        `SELECT p.policy_no, p.title, v.id AS version_id, v.version_no, v.content, v.content_sha256 FROM policy_version v JOIN policy p ON p.tenant_id = v.tenant_id AND p.id = v.policy_id
          WHERE v.id = ANY($1) ORDER BY p.policy_no`,
        [r.versionIds],
      ),
    })));
  }

  /**
   * The person confirms the exact texts they were shown: the hashes must match the campaign's
   * versions, so an attestation is never recorded against wording the person did not see.
   */
  async attest(q: Tx, user: string, campaignId: string, input: z.infer<typeof attestInput>) {
    const a = await q.one<{ status: string; versionIds: string[]; campaignStatus: string }>(
      'SELECT a.status, c.version_ids, c.status AS campaign_status FROM policy_attestation a JOIN attestation_campaign c ON c.tenant_id = a.tenant_id AND c.id = a.campaign_id WHERE a.campaign_id = $1 AND a.user_id = $2',
      [campaignId, user],
    );
    if (!a) throw notFound('Attestation');
    if (a.campaignStatus !== 'open') throw conflict('campaign_closed', 'This campaign is closed');
    if (!['pending', 'overdue'].includes(a.status)) throw conflict('already_answered', `Already ${a.status}`);
    const expected = (await q.query<{ contentSha256: string }>('SELECT content_sha256 FROM policy_version WHERE id = ANY($1)', [a.versionIds])).map((v) => v.contentSha256).sort();
    if (input.decision === 'attest' && JSON.stringify([...input.contentHashes].sort()) !== JSON.stringify(expected)) {
      throw conflict('content_mismatch', 'The texts confirmed are not the ones in this campaign; reload and read them again');
    }
    if (input.decision === 'decline' && !input.comment) throw badRequest('comment_required', 'Say why you cannot confirm');
    await q.query('UPDATE policy_attestation SET status = $3, attested_hashes = $4, comment = $5, answered_at = now() WHERE campaign_id = $1 AND user_id = $2', [
      campaignId, user, input.decision === 'attest' ? 'attested' : 'declined', input.decision === 'attest' ? expected : null, input.comment ?? null,
    ]);
    await this.audit.record(q, { objectType: 'ATTESTATION_CAMPAIGN', objectId: campaignId, action: 'update', before: null, after: { user, decision: input.decision } });
    return { status: input.decision === 'attest' ? 'attested' : 'declined' };
  }

  async responses(q: Tx, actor: string, id: string, status?: string) {
    await this.campaign(q, actor, id);
    if (status && !['pending', 'attested', 'declined', 'overdue', 'excused'].includes(status)) throw badRequest('invalid_status', 'Unknown status');
    return q.query(
      `SELECT a.user_id, u.name, u.email, o.name AS org_unit, a.status, a.comment, a.answered_at FROM policy_attestation a
         JOIN app_user u ON u.tenant_id = a.tenant_id AND u.id = a.user_id JOIN org_unit o ON o.tenant_id = a.tenant_id AND o.id = a.org_unit_id
        WHERE a.campaign_id = $1 AND ($2::text IS NULL OR a.status = $2) ORDER BY o.name, u.name`,
      [id, status ?? null],
    );
  }

  // ---------- daily job ----------

  /** Publishes approved versions whose date has come, flags reviews due, and reminds attesters weekly. */
  async daily(q: Tx) {
    const ready = await q.query<{ id: string }>("SELECT id FROM policy_version WHERE status = 'approved' AND effective_from <= current_date");
    for (const v of ready) await this.publish(q, v.id);
    const due = await q.query<{ id: string; policyNo: string; title: string; ownerId: string; dueOn: string }>(
      `SELECT p.id, p.policy_no, p.title, p.owner_id, p.next_review_on::text AS due_on FROM policy p
        WHERE p.status = 'active' AND p.next_review_on <= current_date + 30
          AND NOT EXISTS (SELECT 1 FROM notification n WHERE n.template_code = 'policy.review_due' AND n.payload->>'policyId' = p.id::text AND n.created_at > now() - interval '14 days')`,
    );
    for (const p of due) await this.notifications.notify(q, [p.ownerId], 'policy.review_due', { policyId: p.id, policyNo: p.policyNo, title: p.title, dueOn: p.dueOn });
    const remind = await q.query<{ userId: string; campaignNo: string; title: string; dueDate: string }>(
      `UPDATE policy_attestation a SET reminded_at = now() FROM attestation_campaign c
        WHERE c.tenant_id = a.tenant_id AND c.id = a.campaign_id AND c.status = 'open' AND a.status = 'pending'
          AND (a.reminded_at IS NULL OR a.reminded_at < now() - interval '7 days') AND c.launched_at < now() - interval '3 days'
        RETURNING a.user_id, c.campaign_no, c.title, c.due_date::text`,
    );
    for (const r of remind) await this.notifications.notify(q, [r.userId], 'policy.attestation_requested', { campaignNo: r.campaignNo, title: r.title, dueDate: r.dueDate });
    return { published: ready.length, reviewsDue: due.length, reminders: remind.length };
  }
}
