import { randomBytes } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { MAILER, type MemoryMailer } from '../src/notifications/mailer.js';
import { VendorReminders } from '../src/tprm/tprm.module.js';
import { asApp, assign, newTenant, newUser, roleId, startApp, type TestApp, type TestTenant } from './helpers.js';

let t: TestApp;
let ten: TestTenant;
let mail: MemoryMailer;
let owner: { id: string; token: string };
let reviewer: { id: string; token: string };
let viewer: { id: string; token: string };
const as = (u: { token: string }) => ({ authorization: `Bearer ${u.token}` });

beforeAll(async () => {
  t = await startApp({ MAIL_TRANSPORT: 'memory', APP_BASE_URL: 'https://erm.example.test', SESSION_SIGNING_SECRET: randomBytes(32).toString('base64url') });
  mail = t.app.get(MAILER) as MemoryMailer;
  ten = await newTenant(t, 'tpr');
  const tprm = await roleId(t, ten, 'TPRM_MANAGER');
  owner = await newUser(t, ten, ten.rootOrgUnitId, 'Owner');
  reviewer = await newUser(t, ten, ten.rootOrgUnitId, 'Reviewer');
  viewer = await newUser(t, ten, ten.rootOrgUnitId, 'Viewer');
  await assign(t, ten, owner.id, tprm, ten.rootOrgUnitId);
  await assign(t, ten, reviewer.id, tprm, ten.rootOrgUnitId);
});
afterAll(() => t.close());

async function vendor(name: string, services: Record<string, unknown>[] = []) {
  const v = await t.http.post('/v1/vendors').set(as(owner)).send({ name, orgUnitId: ten.rootOrgUnitId, ownerId: owner.id, annualSpend: 2e7 }).expect(201);
  for (const s of services) await t.http.post(`/v1/vendors/${v.body.id}/services`).set(as(owner)).send(s).expect(201);
  return (await t.http.get(`/v1/vendors/${v.body.id}`).set(as(owner)).expect(200)).body;
}

const coreBanking = { name: 'Core banking hosting', dataAccess: 'sensitive_personal', materialOutsourcing: true, itService: true, cloud: true, substitutability: 'hard', customerFacing: true };

describe('vendors and tiering (TPR-01)', () => {
  it('tiers a vendor from its services and explains why', async () => {
    const v = await vendor('Acme Cloud Banking', [coreBanking]);
    expect(v.vendorNo).toMatch(/^V-/);
    expect(v.effectiveTier).toBe('critical');
    expect(v.tierBasis.basis.map((b: { factor: string }) => b.factor)).toEqual(expect.arrayContaining(['Material outsourcing', 'Sensitive personal data', 'Hard to replace']));
    expect(v.lastAssessedOn).toBeNull();
  });

  it('flags a likely duplicate and requires a reason to override the tier', async () => {
    await vendor('Northwind Couriers');
    const dup = await t.http.post('/v1/vendors').set(as(owner)).send({ name: 'Northwind Couriers.', orgUnitId: ten.rootOrgUnitId, ownerId: owner.id }).expect(409);
    expect(dup.body.code).toBe('duplicate_vendor');
    const v = await vendor('Contoso Stationery');
    expect(v.effectiveTier).toBe('low');
    await t.http.patch(`/v1/vendors/${v.id}`).set(as(owner)).set('if-match', `"${v.version}"`).send({ tierOverride: 'medium' }).expect(400);
    const ok = await t.http.patch(`/v1/vendors/${v.id}`).set(as(owner)).set('if-match', `"${v.version}"`).send({ tierOverride: 'medium', tierOverrideReason: 'Holds the only stock of cheque leaves' }).expect(200);
    expect(ok.body.effectiveTier).toBe('medium');
  });

  it('hides vendors from users without the role', async () => {
    await t.http.get('/v1/vendors').set(as(viewer)).expect(403);
  });
});

describe('contracts, subcontractors and the outsourcing register (TPR-05, TPR-06)', () => {
  it('lists the clauses a contract is missing and gates subcontractors', async () => {
    const v = await vendor('Fabrikam Payments', [{ ...coreBanking, name: 'Card processing' }]);
    const c = await t.http.post(`/v1/vendors/${v.id}/contracts`).set(as(owner)).send({ title: 'Master services agreement', startDate: '2026-01-01', endDate: '2027-01-31', subcontractingNeedsApproval: true }).expect(201);
    expect(c.body.gaps.join(' ')).toMatch(/audit rights/i);
    expect(c.body.gaps.join(' ')).toMatch(/regulator/i);
    expect(c.body.gaps.join(' ')).toMatch(/exit plan/i);
    const sub = await t.http.post(`/v1/contracts/${c.body.id}/subcontractors`).set(as(owner)).send({ name: 'Data centre operator', service: 'Hosting', country: 'IN' }).expect(201);
    const proposed = sub.body.subcontractors.find((x: { name: string }) => x.name === 'Data centre operator');
    expect(proposed.status).toBe('proposed');
    // The person who proposed it cannot approve it.
    await t.http.post(`/v1/contracts/${c.body.id}/subcontractors/${proposed.id}/decision`).set(as(owner)).send({ decision: 'approved' }).expect(403);
    const ok = await t.http.post(`/v1/contracts/${c.body.id}/subcontractors/${proposed.id}/decision`).set(as(reviewer)).send({ decision: 'approved' }).expect(200);
    expect(ok.body.subcontractors.find((x: { id: string }) => x.id === proposed.id).status).toBe('approved');

    // Prospective vendors are not on the register; it lists material outsourcing in force.
    let reg = await t.http.get('/v1/vendors/outsourcing-register').set(as(owner)).expect(200);
    expect(reg.body.find((r: { vendorNo: string }) => r.vendorNo === v.vendorNo)).toBeUndefined();
    await t.http.patch(`/v1/vendors/${v.id}`).set(as(owner)).set('if-match', `"${v.version}"`).send({ status: 'active' }).expect(200);
    reg = await t.http.get('/v1/vendors/outsourcing-register').set(as(owner)).expect(200);
    const row = reg.body.find((r: { vendorNo: string }) => r.vendorNo === v.vendorNo);
    expect(row).toMatchObject({ service: 'Card processing', tier: 'critical' });
    const x = await t.http.get('/v1/vendors/outsourcing-register.xlsx').set(as(owner)).buffer(true).parse((res, cb) => { const b: Buffer[] = []; res.on('data', (d: Buffer) => b.push(d)); res.on('end', () => cb(null, Buffer.concat(b))); }).expect(200);
    expect((x.body as Buffer).subarray(0, 2).toString()).toBe('PK');
  });

  it('alerts the owner once when a contract enters its renewal window', async () => {
    const v = await vendor('Litware Telecom');
    const end = new Date(Date.now() + 30 * 864e5).toISOString().slice(0, 10);
    await t.http.post(`/v1/vendors/${v.id}/contracts`).set(as(owner)).send({ title: 'Leased lines', startDate: '2025-01-01', endDate: end, renewalNoticeDays: 60, auditRights: true }).expect(201);
    const c = await asApp(ten.tenantId, (q) => q.query("UPDATE vendor_contract SET status = 'active' WHERE title = 'Leased lines' RETURNING id"));
    expect(c.rowCount).toBe(1);
    const jobs = t.app.get(VendorReminders);
    const first = await jobs.runTenant(ten.tenantId);
    expect(first.renewals).toBeGreaterThanOrEqual(1);
    const again = await jobs.runTenant(ten.tenantId);
    expect(again.renewals).toBe(0);
    // One alert per channel, not one per run.
    const n = await asApp(ten.tenantId, (q) => q.query("SELECT channel, count(*)::int AS n FROM notification WHERE template_code = 'vendor.contract_renewal' AND user_id = $1 AND payload->>'vendorName' = 'Litware Telecom' GROUP BY channel", [owner.id]));
    expect(n.rows.length).toBeGreaterThanOrEqual(1);
    expect(n.rows.every((r) => r.n === 1)).toBe(true);
  });
});

describe('questionnaires, the vendor portal and assessments (TPR-02..04)', () => {
  let v: { id: string; vendorNo: string };
  let assessmentId: string;
  let session: string;
  const portal = () => ({ authorization: `Bearer ${session}` });
  const strong = { iso27001: true, soc2: true, security_owner: 'Head of security', data_in_india: true, encryption: 'customer_keys', dpdp_processor_terms: true, breach_notice: 'h6', mfa: true, vapt: 'm6', bcp_tested: true, subcontractors: false, exit_support: true };

  beforeAll(async () => {
    v = await vendor('Tailspin Analytics', [coreBanking]);
  });

  it('starts every tenant with a published baseline questionnaire, and freezes published versions', async () => {
    const list = await t.http.get('/v1/questionnaires').set(as(owner)).expect(200);
    expect(list.body.find((q: { code: string }) => q.code === 'VENDOR_SECURITY_BASELINE')?.status).toBe('published');
    const draft = await t.http.post('/v1/questionnaires').set(as(owner)).send({ code: 'VENDOR_SECURITY_BASELINE', name: 'Baseline v2', definition: { sections: [{ id: 's', title: 'Access', questions: [{ id: 'mfa', text: 'MFA?', type: 'yes_no' }] }] } }).expect(201);
    expect(draft.body.version).toBe(2);
    await t.http.post(`/v1/questionnaires/${draft.body.id}/publish`).set(as(owner)).expect(200);
    await t.http.post(`/v1/questionnaires/${draft.body.id}/publish`).set(as(owner)).expect(409);
    const again = await t.http.get('/v1/questionnaires').set(as(owner)).expect(200);
    expect(again.body.filter((q: { code: string; status: string }) => q.code === 'VENDOR_SECURITY_BASELINE' && q.status === 'published')).toHaveLength(1);
    // Put the full baseline back as v3 for the rest of the suite.
    const base = (await t.http.get(`/v1/questionnaires/${list.body.find((q: { version: number }) => q.version === 1).id}`).set(as(owner)).expect(200)).body;
    const v3 = await t.http.post('/v1/questionnaires').set(as(owner)).send({ code: base.code, name: base.name, definition: base.definition }).expect(201);
    await t.http.post(`/v1/questionnaires/${v3.body.id}/publish`).set(as(owner)).expect(200);
  });

  it('needs a portal user before sending, then emails them', async () => {
    const a = await t.http.post(`/v1/vendors/${v.id}/assessments`).set(as(owner)).send({ questionnaireCode: 'VENDOR_SECURITY_BASELINE', dueDate: '2027-02-15' }).expect(201);
    assessmentId = a.body.id;
    expect(a.body.inherentRating).toBe('critical');
    await t.http.post(`/v1/vendors/${v.id}/assessments`).set(as(owner)).send({ questionnaireCode: 'VENDOR_SECURITY_BASELINE', dueDate: '2027-02-15' }).expect(409);
    await t.http.post(`/v1/vendor-assessments/${assessmentId}/send`).set(as(owner)).expect(409);

    const inv = await t.http.post(`/v1/vendors/${v.id}/portal-users`).set(as(owner)).send({ email: 'Security@Tailspin.test', name: 'Tailspin Security' }).expect(201);
    const stored = await asApp(ten.tenantId, (q) => q.query('SELECT email, invite_hash FROM vendor_user WHERE id = $1', [inv.body.vendorUserId]));
    expect(stored.rows[0].email).toBe('security@tailspin.test');
    expect(stored.rows[0].invite_hash).not.toContain(inv.body.invite);

    const before = mail.sent.length;
    const sent = await t.http.post(`/v1/vendor-assessments/${assessmentId}/send`).set(as(owner)).expect(200);
    expect(sent.body.status).toBe('sent');
    expect(mail.sent.slice(before).some((m) => m.to === 'security@tailspin.test' && m.subject.includes('due 2027-02-15'))).toBe(true);

    const s = await t.http.post('/v1/vendor-portal/session').send({ invite: inv.body.invite }).expect(200);
    session = s.body.token;
    // An invite works once.
    await t.http.post('/v1/vendor-portal/session').send({ invite: inv.body.invite }).expect(401);
  });

  it('keeps portal sessions and staff tokens apart', async () => {
    await t.http.get('/v1/vendor-portal/me').expect(401);
    await t.http.get('/v1/vendor-portal/me').set(as(owner)).expect(401);
    await t.http.get('/v1/vendors').set(portal()).expect(401);
    const me = await t.http.get('/v1/vendor-portal/me').set(portal()).expect(200);
    expect(me.body.vendorNo).toBe(v.vendorNo);
  });

  it('shows a vendor only its own assessments, without scores', async () => {
    const other = await vendor('Wide World Importers');
    const o = await t.http.post(`/v1/vendors/${other.id}/assessments`).set(as(owner)).send({ questionnaireCode: 'VENDOR_SECURITY_BASELINE', dueDate: '2027-02-15' }).expect(201);
    await t.http.get(`/v1/vendor-portal/assessments/${o.body.id}`).set(portal()).expect(404);
    const list = await t.http.get('/v1/vendor-portal/assessments').set(portal()).expect(200);
    expect(list.body.map((a: { id: string }) => a.id)).toEqual([assessmentId]);
    const got = await t.http.get(`/v1/vendor-portal/assessments/${assessmentId}`).set(portal()).expect(200);
    expect(got.body.questionnaire.sections).toHaveLength(4);
    expect(got.body).not.toHaveProperty('score');
    expect(got.body).not.toHaveProperty('inherentRating');
  });

  it('saves drafts with If-Match, validates, and scores on submit', async () => {
    let got = await t.http.get(`/v1/vendor-portal/assessments/${assessmentId}`).set(portal()).expect(200);
    const bad = await t.http.put(`/v1/vendor-portal/assessments/${assessmentId}/answers`).set(portal()).set('if-match', got.headers.etag!).send({ answers: { mfa: 'sure' } }).expect(400);
    expect(bad.body.problems[0].question).toBe('mfa');
    const { security_owner: _skip, ...partial } = strong;
    const saved = await t.http.put(`/v1/vendor-portal/assessments/${assessmentId}/answers`).set(portal()).set('if-match', got.headers.etag!).send({ answers: partial }).expect(200);
    await t.http.put(`/v1/vendor-portal/assessments/${assessmentId}/answers`).set(portal()).set('if-match', got.headers.etag!).send({ answers: {} }).expect(412);
    const missing = await t.http.post(`/v1/vendor-assessments/${assessmentId}/submit`.replace('/v1/vendor-assessments', '/v1/vendor-portal/assessments')).set(portal()).set('if-match', saved.headers.etag!).expect(400);
    expect(missing.body.problems.map((p: { question: string }) => p.question)).toEqual(['security_owner']);
    const saved2 = await t.http.put(`/v1/vendor-portal/assessments/${assessmentId}/answers`).set(portal()).set('if-match', saved.headers.etag!).send({ answers: { security_owner: 'Head of security' } }).expect(200);
    await t.http.post(`/v1/vendor-portal/assessments/${assessmentId}/submit`).set(portal()).set('if-match', saved2.headers.etag!).expect(200);
    got = await t.http.get(`/v1/vendor-portal/assessments/${assessmentId}`).set(portal()).expect(200);
    expect(got.body.status).toBe('submitted');
    await t.http.put(`/v1/vendor-portal/assessments/${assessmentId}/answers`).set(portal()).set('if-match', got.headers.etag!).send({ answers: { mfa: false } }).expect(409);

    const internal = await t.http.get(`/v1/vendor-assessments/${assessmentId}`).set(as(owner)).expect(200);
    expect(Number(internal.body.score)).toBe(100);
    // The reviewer, not the vendor owner, hears about it.
    const n = await asApp(ten.tenantId, (q) => q.query("SELECT user_id FROM notification WHERE template_code = 'vendor.assessment_submitted'"));
    expect(n.rows.map((r) => r.user_id)).toContain(reviewer.id);
    expect(n.rows.map((r) => r.user_id)).not.toContain(owner.id);
  });

  it('lets only someone other than the owner review, and turns findings into issues', async () => {
    const review = { decision: 'complete', note: 'Strong answers; SOC 2 report still to be read.', findings: [{ title: 'Obtain and read the SOC 2 Type II report', severity: 'medium' }] };
    await t.http.post(`/v1/vendor-assessments/${assessmentId}/review`).set(as(owner)).send(review).expect(403);
    const done = await t.http.post(`/v1/vendor-assessments/${assessmentId}/review`).set(as(reviewer)).send(review).expect(200);
    expect(done.body.status).toBe('completed');
    expect(done.body.residualRating).toBe('medium');
    expect(done.body.issues).toHaveLength(1);
    expect(done.body.issues[0].title).toContain('SOC 2');
    const vend = await t.http.get(`/v1/vendors/${v.id}`).set(as(owner)).expect(200);
    expect(vend.body.residualRating).toBe('medium');
    expect(vend.body.lastAssessedOn).toBeTruthy();
    await t.http.post(`/v1/vendor-assessments/${assessmentId}/review`).set(as(reviewer)).send(review).expect(409);
  });

  it('answers sign-in link requests the same way whether or not the email is known', async () => {
    const code = (await asApp(null, (q) => q.query('SELECT code FROM tenant WHERE id = $1', [ten.tenantId]))).rows[0].code;
    const before = mail.sent.length;
    const known = await t.http.post('/v1/vendor-portal/sign-in-link').send({ organisation: code, email: 'security@tailspin.test' }).expect(202);
    const unknown = await t.http.post('/v1/vendor-portal/sign-in-link').send({ organisation: code, email: 'nobody@tailspin.test' }).expect(202);
    await t.http.post('/v1/vendor-portal/sign-in-link').send({ organisation: 'no-such-tenant', email: 'x@y.test' }).expect(202);
    expect(known.body).toEqual(unknown.body);
    expect(mail.sent.length).toBe(before + 1);
  });
});

describe('continuous monitoring (TPR-07)', () => {
  it('matches signals by vendor number or domain, ignores repeats and escalates serious ones', async () => {
    const v = (await t.http.post('/v1/vendors').set(as(owner)).send({ name: 'Adventure Works Payroll', website: 'https://www.adventure-works.test/about', orgUnitId: ten.rootOrgUnitId, ownerId: owner.id }).expect(201)).body;
    await t.http.patch(`/v1/vendors/${v.id}`).set(as(owner)).set('if-match', `"${v.version}"`).send({ status: 'active' }).expect(200);
    const batch = {
      source: 'security_scorecard', ratingThreshold: 60,
      signals: [
        { externalId: 's1', domain: 'adventure-works.test', kind: 'security_rating', score: 55, title: 'Rating fell from 82 to 55', observedAt: '2026-12-20T00:00:00Z' },
        { externalId: 's2', vendorNo: v.vendorNo, kind: 'adverse_media', severity: 'low', title: 'Office relocation reported', observedAt: '2026-12-21T00:00:00Z' },
        { externalId: 's3', domain: 'unknown.test', kind: 'breach', title: 'Breach at unknown company', observedAt: '2026-12-21T00:00:00Z' },
      ],
    };
    const r = await t.http.post('/v1/vendors/monitoring-signals').set(as(owner)).send(batch).expect(200);
    expect(r.body).toMatchObject({ recorded: 2, escalated: 1, unmatched: ['unknown.test'] });
    const again = await t.http.post('/v1/vendors/monitoring-signals').set(as(owner)).send(batch).expect(200);
    expect(again.body).toMatchObject({ recorded: 0, duplicates: 2 });
    const list = (await t.http.get(`/v1/vendors/${v.id}/signals`).set(as(owner)).expect(200)).body;
    expect(list.find((x: { title: string }) => x.title.startsWith('Rating fell')).severity).toBe('high');
    const after = (await t.http.get(`/v1/vendors/${v.id}`).set(as(owner)).expect(200)).body;
    expect(after.nextReviewOn).toBe(new Date().toISOString().slice(0, 10));
    await t.http.post(`/v1/vendors/${v.id}/signals/${list[0].id}/acknowledge`).set(as(owner)).expect(200);
    await t.http.post(`/v1/vendors/${v.id}/signals/${list[0].id}/acknowledge`).set(as(owner)).expect(409);
  });
});

