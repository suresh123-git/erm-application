import { createHash, randomBytes } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { SignJWT } from 'jose';
import { z } from 'zod';
import { AuditService } from '../audit/audit.service.js';
import { APP_CONFIG, AppConfig } from '../common/config.js';
import { ApiError, badRequest, conflict, notFound, preconditionFailed } from '../common/errors.js';
import { newId } from '../common/ids.js';
import { NumberRangeService } from '../customizing/customizing.js';
import { Db, Tx } from '../database/db.service.js';
import { assertDifferentActors, AuthzService, coversOrg } from '../iam/authz.service.js';
import { IssueService } from '../issues/issues.js';
import { MAILER, Mailer } from '../notifications/mailer.js';
import { NotificationService } from '../notifications/notifications.js';
import { Answers, QuestionnaireDefinition, questionnaireDefinition, residualRating, scoreAnswers, STARTER_QUESTIONNAIRE, Tier, validateAnswers } from './rules.js';
import { VendorService } from './vendors.service.js';

export const VENDOR_ISSUER = 'erm-vendor';
const hash = (s: string) => createHash('sha256').update(s).digest('hex');
const esc = (t: string) => t.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const mail = (to: string, subject: string, text: string) => ({ to, subject, text, html: `<p>${esc(text).replace(/\n/g, '<br>')}</p>` });

export const questionnaireCreate = z.object({ code: z.string().regex(/^[A-Z][A-Z0-9_]{1,39}$/), name: z.string().trim().min(3).max(200), definition: questionnaireDefinition });
export const questionnaireUpdate = z.object({ name: z.string().trim().min(3).max(200).optional(), definition: questionnaireDefinition.optional() });
export const assessmentCreate = z.object({ questionnaireCode: z.string().regex(/^[A-Z][A-Z0-9_]{1,39}$/), dueDate: z.iso.date() });
export const reviewInput = z.object({
  decision: z.enum(['complete', 'return']),
  note: z.string().trim().min(5).max(4000),
  // A reviewer may move the residual rating, with the reason in the note.
  residualOverride: z.enum(['critical', 'high', 'medium', 'low']).optional(),
  findings: z.array(z.object({ title: z.string().trim().min(5).max(300), severity: z.enum(['low', 'medium', 'high', 'critical']), dueInDays: z.number().int().min(1).max(365).default(60) })).max(30).default([]),
});
export const portalUserInput = z.object({ email: z.string().trim().toLowerCase().email().max(254), name: z.string().trim().min(2).max(200) });
export const answersInput = z.object({ answers: z.record(z.string(), z.unknown()) });

export interface VendorSession { tenantId: string; vendorUserId: string; vendorId: string }

@Injectable()
export class VendorAssessmentService {
  constructor(
    @Inject(APP_CONFIG) private readonly cfg: AppConfig,
    @Inject(MAILER) private readonly mailer: Mailer,
    private readonly db: Db,
    private readonly audit: AuditService,
    private readonly authz: AuthzService,
    private readonly ranges: NumberRangeService,
    private readonly vendors: VendorService,
    private readonly issues: IssueService,
    private readonly notifications: NotificationService,
  ) {}

  // ---------- questionnaires ----------

  listQuestionnaires(q: Tx) {
    return q.query('SELECT id, code, version, name, status, published_at, created_at FROM questionnaire ORDER BY code, version');
  }

  async questionnaire(q: Tx, id: string) {
    const r = await q.one('SELECT id, code, version, name, status, definition, published_at FROM questionnaire WHERE id = $1', [id]);
    if (!r) throw notFound('Questionnaire');
    return r;
  }

  async createQuestionnaire(q: Tx, actor: string, input: z.infer<typeof questionnaireCreate>) {
    await this.authz.assert(q, actor, 'VENDOR', 'ASSESS');
    const next = (await q.one<{ v: number }>('SELECT coalesce(max(version), 0) + 1 AS v FROM questionnaire WHERE code = $1', [input.code]))!.v;
    const id = newId();
    await q.query('INSERT INTO questionnaire (tenant_id, id, code, version, name, definition, created_by) VALUES ($1, $2, $3, $4, $5, $6, $7)', [q.tenantId, id, input.code, next, input.name, JSON.stringify(input.definition), actor]);
    await this.audit.record(q, { objectType: 'QUESTIONNAIRE', objectId: id, action: 'create', after: { code: input.code, version: next, name: input.name } });
    return this.questionnaire(q, id);
  }

  /** Changes a draft in place; published versions are frozen. */
  async updateQuestionnaire(q: Tx, actor: string, id: string, input: { name?: string; definition?: QuestionnaireDefinition }) {
    await this.authz.assert(q, actor, 'VENDOR', 'ASSESS');
    const qn = await q.one<{ status: string; name: string }>('SELECT status, name FROM questionnaire WHERE id = $1', [id]);
    if (!qn) throw notFound('Questionnaire');
    if (qn.status !== 'draft') throw conflict('invalid_status', `Only drafts can be changed (this one is ${qn.status}); start a new version instead`);
    await q.query('UPDATE questionnaire SET name = coalesce($2, name), definition = coalesce($3, definition) WHERE id = $1', [id, input.name ?? null, input.definition ? JSON.stringify(input.definition) : null]);
    await this.audit.record(q, { objectType: 'QUESTIONNAIRE', objectId: id, action: 'update', before: { name: qn.name }, after: { name: input.name ?? qn.name, definitionChanged: !!input.definition } });
    return this.questionnaire(q, id);
  }

  /** Publishing freezes a version and retires the previous one; open assessments keep their version. */
  async publishQuestionnaire(q: Tx, actor: string, id: string) {
    await this.authz.assert(q, actor, 'VENDOR', 'ASSESS');
    const qn = await q.one<{ code: string; status: string }>('SELECT code, status FROM questionnaire WHERE id = $1', [id]);
    if (!qn) throw notFound('Questionnaire');
    if (qn.status !== 'draft') throw conflict('invalid_status', `Only drafts can be published (this one is ${qn.status})`);
    await q.query("UPDATE questionnaire SET status = 'retired' WHERE code = $1 AND status = 'published'", [qn.code]);
    await q.query("UPDATE questionnaire SET status = 'published', published_at = now(), published_by = $2 WHERE id = $1", [id, actor]);
    await this.audit.record(q, { objectType: 'QUESTIONNAIRE', objectId: id, action: 'update', before: { status: 'draft' }, after: { status: 'published' } });
    return this.questionnaire(q, id);
  }

  /** Every tenant starts with the baseline questionnaire, published. Idempotent. */
  async seedStarter(q: Tx) {
    if (await q.one('SELECT 1 FROM questionnaire WHERE code = $1', [STARTER_QUESTIONNAIRE.code])) return;
    const def = questionnaireDefinition.parse(STARTER_QUESTIONNAIRE.definition);
    await q.query("INSERT INTO questionnaire (tenant_id, id, code, version, name, status, definition, published_at) VALUES ($1, $2, $3, 1, $4, 'published', $5, now())", [
      q.tenantId, newId(), STARTER_QUESTIONNAIRE.code, STARTER_QUESTIONNAIRE.name, JSON.stringify(def),
    ]);
  }

  // ---------- assessments (TPR-04) ----------

  private async assessmentRow(q: Tx, id: string) {
    return q.one<{ id: string; assessmentNo: string; vendorId: string; questionnaireId: string; status: string; answers: Answers; version: number; requestedBy: string; inherentRating: Tier | null; score: string | null; dueDate: string }>(
      'SELECT id, assessment_no, vendor_id, questionnaire_id, status, answers, version, requested_by, inherent_rating, score, due_date::text FROM vendor_assessment WHERE id = $1',
      [id],
    );
  }

  /** Assessments across the vendors this user can see: the reviewer's queue and the overdue list. */
  list(q: Tx, user: string, f: { status?: string; overdue?: boolean }) {
    return q.query(
      `SELECT a.id, a.assessment_no, a.vendor_id, v.vendor_no, v.name AS vendor_name, v.owner_id AS vendor_owner_id, a.status, a.score::float8,
              a.inherent_rating, a.residual_rating, a.due_date::text, a.submitted_at, a.reviewed_at, qn.name AS questionnaire
         FROM vendor_assessment a
         JOIN vendor v ON v.tenant_id = a.tenant_id AND v.id = a.vendor_id
         JOIN questionnaire qn ON qn.tenant_id = a.tenant_id AND qn.id = a.questionnaire_id
        WHERE ${coversOrg('VENDOR', 'DISPLAY', 'v.org_unit_id', '$1')}
          AND ($2::text IS NULL OR a.status = $2)
          AND (NOT $3::boolean OR (a.due_date < current_date AND a.status IN ('draft', 'sent')))
        ORDER BY a.due_date, a.assessment_no LIMIT 1000`,
      [user, f.status ?? null, f.overdue ?? false],
    );
  }

  async get(q: Tx, user: string, id: string) {
    const a = await this.assessmentRow(q, id);
    if (!a) throw notFound('Vendor assessment');
    await this.vendors.get(q, user, a.vendorId);
    const full = await q.one<Record<string, unknown> & { vendorId: string; status: string; dueDate: string; assessmentNo: string }>(
      `SELECT a.id, a.assessment_no, a.vendor_id, a.status, a.due_date::text, a.answers, a.score, a.section_scores, a.inherent_rating, a.residual_rating,
              a.reviewer_note, a.requested_by, a.submitted_at, a.reviewed_by, a.reviewed_at, a.version, qn.code AS questionnaire_code, qn.version AS questionnaire_version, qn.definition
         FROM vendor_assessment a JOIN questionnaire qn ON qn.tenant_id = a.tenant_id AND qn.id = a.questionnaire_id WHERE a.id = $1`,
      [id],
    );
    const issues = await q.query('SELECT i.id, i.issue_no, i.title, i.severity, i.status FROM vendor_assessment_finding f JOIN issue i ON i.tenant_id = f.tenant_id AND i.id = f.issue_id WHERE f.assessment_id = $1', [id]);
    return { ...full!, issues };
  }

  async create(q: Tx, actor: string, vendorId: string, input: z.infer<typeof assessmentCreate>) {
    const v = await this.vendors.get(q, actor, vendorId);
    await this.authz.assert(q, actor, 'VENDOR', 'ASSESS', { orgUnitId: v.orgUnitId });
    const qn = await q.one<{ id: string }>("SELECT id FROM questionnaire WHERE code = $1 AND status = 'published'", [input.questionnaireCode]);
    if (!qn) throw badRequest('invalid_questionnaire', `No published questionnaire ${input.questionnaireCode}`);
    const open = await q.one("SELECT 1 FROM vendor_assessment WHERE vendor_id = $1 AND status IN ('draft', 'sent', 'submitted', 'in_review')", [vendorId]);
    if (open) throw conflict('assessment_open', 'This vendor already has an assessment in progress');
    const id = newId();
    const no = await this.ranges.next(q, 'VENDOR_ASSESSMENT');
    await q.query(
      'INSERT INTO vendor_assessment (tenant_id, id, assessment_no, vendor_id, questionnaire_id, due_date, inherent_rating, requested_by) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)',
      [q.tenantId, id, no, vendorId, qn.id, input.dueDate, v.effectiveTier ?? 'low', actor],
    );
    await this.audit.record(q, { objectType: 'VENDOR_ASSESSMENT', objectId: id, action: 'create', after: { assessmentNo: no, vendorId, questionnaire: input.questionnaireCode, dueDate: input.dueDate, inherent: v.effectiveTier } });
    return this.get(q, actor, id);
  }

  /** Sends the questionnaire to the vendor's portal users. */
  async send(q: Tx, actor: string, id: string) {
    const a = await this.get(q, actor, id);
    const v = await this.vendors.get(q, actor, a.vendorId as string);
    await this.authz.assert(q, actor, 'VENDOR', 'ASSESS', { orgUnitId: v.orgUnitId });
    if (a.status !== 'draft') throw conflict('invalid_status', `Only draft assessments can be sent (this one is ${a.status})`);
    const users = await q.query<{ email: string; name: string }>("SELECT email, name FROM vendor_user WHERE vendor_id = $1 AND status <> 'disabled'", [a.vendorId]);
    if (!users.length) throw conflict('no_portal_users', 'Invite at least one person from the vendor before sending');
    await q.query("UPDATE vendor_assessment SET status = 'sent', version = version + 1 WHERE id = $1", [id]);
    await this.audit.record(q, { objectType: 'VENDOR_ASSESSMENT', objectId: id, action: 'update', before: { status: 'draft' }, after: { status: 'sent', recipients: users.length } });
    for (const u of users) {
      await this.mailer.send(mail(u.email, `Questionnaire from ${(await this.tenantName(q))}: due ${a.dueDate}`, `Hello ${u.name},\n\nPlease answer the vendor assessment ${a.assessmentNo} by ${a.dueDate}. Sign in to the vendor portal with your email to start${this.cfg.APP_BASE_URL ? `: ${this.cfg.APP_BASE_URL.replace(/\/$/, '')}/vendor` : ''}.`)).catch(() => undefined);
    }
    return this.get(q, actor, id);
  }

  private async tenantName(q: Tx) {
    return (await q.one<{ name: string }>('SELECT name FROM tenant WHERE id = $1', [q.tenantId]))!.name;
  }

  /** Reviewer decision. The vendor's relationship owner may not review their own vendor. */
  async review(q: Tx, actor: string, id: string, input: z.infer<typeof reviewInput>) {
    const a = await this.assessmentRow(q, id);
    if (!a) throw notFound('Vendor assessment');
    const v = await this.vendors.get(q, actor, a.vendorId);
    await this.authz.assert(q, actor, 'VENDOR', 'ASSESS', { orgUnitId: v.orgUnitId });
    if (!['submitted', 'in_review'].includes(a.status)) throw conflict('invalid_status', `Only submitted assessments can be reviewed (this one is ${a.status})`);
    assertDifferentActors(actor, v.ownerId, 'the vendor\'s relationship owner cannot review its assessment');
    if (input.decision === 'return') {
      await q.query("UPDATE vendor_assessment SET status = 'sent', reviewer_note = $2, version = version + 1 WHERE id = $1", [id, input.note]);
      await this.audit.record(q, { objectType: 'VENDOR_ASSESSMENT', objectId: id, action: 'update', before: { status: a.status }, after: { status: 'sent', returned: input.note } });
      return this.get(q, actor, id);
    }
    const computed = residualRating(a.inherentRating ?? 'low', Number(a.score ?? 0));
    const residual = input.residualOverride ?? computed;
    await q.query("UPDATE vendor_assessment SET status = 'completed', residual_rating = $2, reviewer_note = $3, reviewed_by = $4, reviewed_at = now(), version = version + 1 WHERE id = $1", [id, residual, input.note, actor]);
    for (const f of input.findings) {
      const findingId = newId();
      const issue = await this.issues.raise(q, { sourceType: 'vendor_assessment', sourceId: findingId, title: `${v.name}: ${f.title}`, description: `From vendor assessment ${a.assessmentNo}.`, severity: f.severity, orgUnitId: v.orgUnitId, ownerId: v.ownerId, dueInDays: f.dueInDays });
      await q.query('INSERT INTO vendor_assessment_finding (tenant_id, id, assessment_id, issue_id) VALUES ($1, $2, $3, $4)', [q.tenantId, findingId, id, (issue as { id: string }).id]);
    }
    await this.vendors.recordAssessment(q, a.vendorId, residual);
    await this.audit.record(q, { objectType: 'VENDOR_ASSESSMENT', objectId: id, action: 'update', before: { status: a.status }, after: { status: 'completed', residual, computedResidual: computed, findings: input.findings.length } });
    return this.get(q, actor, id);
  }

  // ---------- vendor portal (TPR-02) ----------

  async inviteUser(q: Tx, actor: string, vendorId: string, input: z.infer<typeof portalUserInput>) {
    const v = await this.vendors.get(q, actor, vendorId);
    await this.authz.assert(q, actor, 'VENDOR', 'ASSESS', { orgUnitId: v.orgUnitId });
    const token = randomBytes(32).toString('base64url');
    const existing = await q.one<{ id: string }>('SELECT id FROM vendor_user WHERE vendor_id = $1 AND email = $2', [vendorId, input.email]);
    const id = existing?.id ?? newId();
    if (existing) {
      await q.query("UPDATE vendor_user SET name = $2, status = CASE WHEN status = 'disabled' THEN 'invited' ELSE status END, invite_hash = $3, invite_expires_at = now() + interval '14 days' WHERE id = $1", [id, input.name, hash(token)]);
    } else {
      await q.query("INSERT INTO vendor_user (tenant_id, id, vendor_id, email, name, invite_hash, invite_expires_at, invited_by) VALUES ($1, $2, $3, $4, $5, $6, now() + interval '14 days', $7)", [
        q.tenantId, id, vendorId, input.email, input.name, hash(token), actor,
      ]);
    }
    await this.audit.record(q, { objectType: 'VENDOR', objectId: vendorId, action: 'update', before: null, after: { portalUserInvited: input.email } });
    const link = this.cfg.APP_BASE_URL ? `${this.cfg.APP_BASE_URL.replace(/\/$/, '')}/vendor?invite=${token}` : null;
    await this.mailer.send(mail(input.email, `${await this.tenantName(q)} invited you to its vendor portal`, `Hello ${input.name},\n\nUse this link within 14 days to sign in: ${link ?? `invite code ${token}`}`)).catch(() => undefined);
    // Returned once, so an administrator can pass it on if email is not set up.
    return { vendorUserId: id, invite: token, expiresInDays: 14 };
  }

  listUsers(q: Tx, vendorId: string) {
    return q.query('SELECT id, email, name, status, last_sign_in_at, created_at FROM vendor_user WHERE vendor_id = $1 ORDER BY email', [vendorId]);
  }

  async disableUser(q: Tx, actor: string, vendorId: string, userId: string) {
    const v = await this.vendors.get(q, actor, vendorId);
    await this.authz.assert(q, actor, 'VENDOR', 'ASSESS', { orgUnitId: v.orgUnitId });
    const r = await q.one("UPDATE vendor_user SET status = 'disabled', invite_hash = NULL WHERE id = $1 AND vendor_id = $2 RETURNING id", [userId, vendorId]);
    if (!r) throw notFound('Portal user');
    await this.audit.record(q, { objectType: 'VENDOR', objectId: vendorId, action: 'update', before: null, after: { portalUserDisabled: userId } });
    return { disabled: true };
  }

  /** Exchanges a one-time invite or sign-in link for a short portal session scoped to one vendor. */
  async exchange(invite: string) {
    if (!this.cfg.SESSION_SIGNING_SECRET) throw new ApiError(503, 'portal_unavailable', 'The vendor portal is not configured (SESSION_SIGNING_SECRET)');
    const hit = await this.db.global((g) => g.one<{ tenantId: string; vendorUserId: string }>('SELECT * FROM app_vendor_invite_lookup($1)', [hash(invite)]));
    if (!hit) throw new ApiError(401, 'invalid_invite', 'This link has expired or was already used');
    const u = await this.db.txAs(hit.tenantId, null, async (q) => {
      const row = await q.one<{ vendorId: string; email: string }>(
        "UPDATE vendor_user SET status = 'active', invite_hash = NULL, invite_expires_at = NULL, last_sign_in_at = now() WHERE id = $1 RETURNING vendor_id, email",
        [hit.vendorUserId],
      );
      await this.audit.record(q, { objectType: 'VENDOR', objectId: row!.vendorId, action: 'update', before: null, after: { portalSignIn: row!.email } });
      return row!;
    });
    const token = await new SignJWT({ tid: hit.tenantId, vid: u.vendorId })
      .setProtectedHeader({ alg: 'HS256' })
      .setIssuer(VENDOR_ISSUER)
      .setAudience('erm-vendor-portal')
      .setSubject(hit.vendorUserId)
      .setIssuedAt()
      .setExpirationTime('8h')
      .sign(new TextEncoder().encode(this.cfg.SESSION_SIGNING_SECRET));
    return { token, expiresIn: 8 * 3600 };
  }

  /**
   * Sends a fresh sign-in link to a known portal user. Always answers the same way, so it cannot be
   * used to find out who has an account.
   */
  async requestLink(tenantCode: string, email: string) {
    const tenantId = (await this.db.global((g) => g.one<{ id: string | null }>('SELECT app_tenant_by_code($1) AS id', [tenantCode])))?.id;
    if (!tenantId) return { sent: true };
    await this.db.txAs(tenantId, null, async (q) => {
      const u = await q.one<{ id: string; name: string }>("SELECT id, name FROM vendor_user WHERE email = lower($1) AND status = 'active'", [email]);
      if (!u) return;
      const token = randomBytes(32).toString('base64url');
      await q.query("UPDATE vendor_user SET invite_hash = $2, invite_expires_at = now() + interval '30 minutes' WHERE id = $1", [u.id, hash(token)]);
      const link = this.cfg.APP_BASE_URL ? `${this.cfg.APP_BASE_URL.replace(/\/$/, '')}/vendor?invite=${token}` : `sign-in code ${token}`;
      await this.mailer.send(mail(email, 'Your vendor portal sign-in link', `Hello ${u.name},\n\nThis link works once in the next 30 minutes: ${link}`)).catch(() => undefined);
    });
    return { sent: true };
  }

  portalMe(s: VendorSession) {
    return this.db.txAs(s.tenantId, null, async (q) => {
      const u = await q.one('SELECT u.id, u.email, u.name, v.name AS vendor_name, v.vendor_no FROM vendor_user u JOIN vendor v ON v.tenant_id = u.tenant_id AND v.id = u.vendor_id WHERE u.id = $1', [s.vendorUserId]);
      return { ...u, organisation: await this.tenantName(q) };
    });
  }

  /** A vendor user sees only their own vendor's assessments, and only once sent. */
  portalAssessments(s: VendorSession) {
    return this.db.txAs(s.tenantId, null, (q) =>
      q.query(
        `SELECT a.id, a.assessment_no, a.status, a.due_date::text, a.version, qn.name AS questionnaire FROM vendor_assessment a
           JOIN questionnaire qn ON qn.tenant_id = a.tenant_id AND qn.id = a.questionnaire_id
          WHERE a.vendor_id = $1 AND a.status IN ('sent', 'submitted', 'in_review', 'completed') ORDER BY a.created_at DESC`,
        [s.vendorId],
      ),
    );
  }

  private async portalAssessment(q: Tx, s: VendorSession, id: string) {
    const a = await q.one<{ id: string; assessmentNo: string; status: string; answers: Answers; version: number; dueDate: string; definition: QuestionnaireDefinition; reviewerNote: string | null }>(
      `SELECT a.id, a.assessment_no, a.status, a.answers, a.version, a.due_date::text, a.reviewer_note, qn.definition FROM vendor_assessment a
         JOIN questionnaire qn ON qn.tenant_id = a.tenant_id AND qn.id = a.questionnaire_id
        WHERE a.id = $1 AND a.vendor_id = $2 AND a.status IN ('sent', 'submitted', 'in_review', 'completed')`,
      [id, s.vendorId],
    );
    if (!a) throw notFound('Assessment');
    return a;
  }

  portalGet(s: VendorSession, id: string) {
    // Scores, ratings and internal notes stay internal; a returned assessment shows why it came back.
    return this.db.txAs(s.tenantId, null, async (q) => {
      const a = await this.portalAssessment(q, s, id);
      return { id: a.id, assessmentNo: a.assessmentNo, status: a.status, dueDate: a.dueDate, version: a.version, questionnaire: a.definition, answers: a.answers, returnedWithNote: a.status === 'sent' ? a.reviewerNote : null };
    });
  }

  portalSave(s: VendorSession, id: string, version: number, answers: Answers) {
    return this.db.txAs(s.tenantId, null, async (q) => {
      const a = await this.portalAssessment(q, s, id);
      if (a.status !== 'sent') throw conflict('invalid_status', 'This assessment has been submitted and can no longer be changed');
      const merged = { ...a.answers, ...answers };
      const problems = validateAnswers(a.definition, merged, false);
      if (problems.length) throw badRequest('validation_failed', 'Some answers are not valid', { problems });
      const row = await q.one<{ version: number }>('UPDATE vendor_assessment SET answers = $3, version = version + 1 WHERE id = $1 AND version = $2 RETURNING version', [id, version, JSON.stringify(merged)]);
      if (!row) throw preconditionFailed();
      return { version: row.version, saved: Object.keys(answers).length };
    });
  }

  portalSubmit(s: VendorSession, id: string, version: number) {
    return this.db.txAs(s.tenantId, null, async (q) => {
      const a = await this.portalAssessment(q, s, id);
      if (a.status !== 'sent') throw conflict('invalid_status', `Already ${a.status}`);
      const problems = validateAnswers(a.definition, a.answers, true);
      if (problems.length) throw badRequest('validation_failed', 'Answer every required question before submitting', { problems });
      const { score, sections } = scoreAnswers(a.definition, a.answers);
      const row = await q.one(
        "UPDATE vendor_assessment SET status = 'submitted', score = $3, section_scores = $4, submitted_by_vendor_user = $5, submitted_at = now(), version = version + 1 WHERE id = $1 AND version = $2 RETURNING id",
        [id, version, score, sections, s.vendorUserId],
      );
      if (!row) throw preconditionFailed();
      const v = (await q.one<{ id: string; name: string; ownerId: string; orgUnitId: string }>('SELECT v.id, v.name, v.owner_id, v.org_unit_id FROM vendor v JOIN vendor_assessment a ON a.tenant_id = v.tenant_id AND a.vendor_id = v.id WHERE a.id = $1', [id]))!;
      await this.audit.record(q, { objectType: 'VENDOR_ASSESSMENT', objectId: id, action: 'update', before: { status: 'sent' }, after: { status: 'submitted', score, byVendorUser: s.vendorUserId } });
      const reviewers = (await this.authz.holders(q, 'VENDOR', 'ASSESS', v.orgUnitId)).filter((u) => u !== v.ownerId);
      await this.notifications.notify(q, reviewers, 'vendor.assessment_submitted', { assessmentId: id, assessmentNo: a.assessmentNo, vendorName: v.name, score });
      return { status: 'submitted' };
    });
  }
}
