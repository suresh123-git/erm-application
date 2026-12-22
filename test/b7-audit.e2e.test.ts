import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AuditJobs } from '../src/internal-audit/internal-audit.module.js';
import { asApp, assign, newTenant, newUser, roleId, startApp, type TestApp, type TestTenant } from './helpers.js';

let t: TestApp;
let ten: TestTenant;
type U = { id: string; token: string };
let cae: U, lead: U, reviewer: U, auditee: U, actionOwner: U, external: U, committee: U;
const as = (u: { token: string }) => ({ authorization: `Bearer ${u.token}` });

beforeAll(async () => {
  t = await startApp();
  ten = await newTenant(t, 'aud');
  const root = ten.rootOrgUnitId;
  const users = await Promise.all(['Cae', 'Lead', 'Reviewer', 'Auditee', 'Owner', 'External', 'Committee'].map((n) => newUser(t, ten, root, n)));
  [cae, lead, reviewer, auditee, actionOwner, external, committee] = users as [U, U, U, U, U, U, U];
  await assign(t, ten, cae.id, await roleId(t, ten, 'CHIEF_AUDIT_EXECUTIVE'), root);
  await assign(t, ten, committee.id, await roleId(t, ten, 'CHIEF_AUDIT_EXECUTIVE'), root);
  const ia = await roleId(t, ten, 'INTERNAL_AUDITOR');
  await assign(t, ten, lead.id, ia, root);
  await assign(t, ten, reviewer.id, ia, root);
});
afterAll(() => t.close());

const entity = (name: string, o: Record<string, unknown> = {}) => t.http.post('/v1/audit-universe').set(as(cae)).send({ name, kind: 'process', orgUnitId: ten.rootOrgUnitId, auditeeId: auditee.id, inherentRisk: 3, ...o }).expect(201).then((r) => r.body);

describe('audit universe and plan (AUM-01)', () => {
  let planId: string;
  it('ranks the universe and explains each score', async () => {
    await entity('Treasury operations', { inherentRisk: 5, controlEnvironment: 2, regulatory: true });
    await entity('Facilities', { inherentRisk: 1, controlEnvironment: 4, lastAuditedOn: '2026-06-01', lastOpinion: 'satisfactory' });
    await entity('Payroll', { inherentRisk: 3, lastAuditedOn: '2022-01-15', lastOpinion: 'needs_improvement' });
    const ranked = (await t.http.get('/v1/audit-universe').set(as(cae)).expect(200)).body;
    expect(ranked.map((e: { name: string }) => e.name)).toEqual(['Treasury operations', 'Payroll', 'Facilities']);
    expect(ranked[0].priority.due).toBe(true);
    expect(ranked[2].priority.due).toBe(false);
    expect(ranked[0].priority.basis.map((b: { factor: string }) => b.factor)).toContain('Regulatory requirement to audit');
  });

  it('proposes a plan within capacity, and only someone else approves it', async () => {
    const p = await t.http.post('/v1/audit-plans').set(as(cae)).send({ periodLabel: 'FY2027-28', periodStart: '2027-04-01', periodEnd: '2028-03-31', capacityDays: 40 }).expect(201);
    planId = p.body.id;
    expect(p.body.items.map((i: { name: string }) => i.name)).toEqual(['Treasury operations', 'Payroll']);
    expect(p.body.plannedDays).toBe(40);
    expect(p.body.items[0].rationale).toMatch(/Due for audit/);
    await t.http.post('/v1/audit-plans').set(as(cae)).send({ periodLabel: 'FY2027-28', periodStart: '2027-04-01', periodEnd: '2028-03-31', capacityDays: 40 }).expect(409);
    await t.http.post(`/v1/audit-plans/${planId}/submit`).set(as(cae)).expect(200);
    await t.http.post(`/v1/audit-plans/${planId}/decision`).set(as(cae)).send({ decision: 'approve' }).expect(403);
    const ok = await t.http.post(`/v1/audit-plans/${planId}/decision`).set(as(committee)).send({ decision: 'approve', comment: 'Approved by the audit committee on 20 Mar 2027' }).expect(200);
    expect(ok.body.status).toBe('approved');
    await t.http.put(`/v1/audit-plans/${planId}/items`).set(as(cae)).send({ items: [] }).expect(409);
  });
});

describe('engagement, workpapers, findings and the report (AUM-02, AUM-03)', () => {
  let engId: string;
  let wp: { id: string };
  let findingId: string;
  let entityId: string;

  beforeAll(async () => {
    entityId = (await t.http.get('/v1/audit-universe').set(as(cae)).expect(200)).body.find((e: { name: string }) => e.name === 'Treasury operations').id;
  });

  it('opens an engagement with separate lead and reviewer, from the approved plan', async () => {
    const plans = (await t.http.get('/v1/audit-plans').set(as(cae)).expect(200)).body;
    const base = { title: 'Treasury dealing and settlement', entityId, scope: 'FX and money-market deals, Apr-Sep 2027.', objectives: 'Deals are authorised, confirmed and settled correctly.', plannedStart: '2027-05-01', plannedEnd: '2027-06-15', leadId: lead.id, reviewerId: reviewer.id };
    await t.http.post('/v1/audit-engagements').set(as(cae)).send({ ...base, reviewerId: lead.id }).expect(400);
    await t.http.post('/v1/audit-engagements').set(as(cae)).send({ ...base, reviewerId: auditee.id }).expect(400); // no review rights
    const e = await t.http.post('/v1/audit-engagements').set(as(cae)).send({ ...base, planId: plans[0].id }).expect(201);
    engId = e.body.id;
    expect(e.body.engagementNo).toMatch(/^AE-/);
    expect(e.body.team.map((m: { role: string }) => m.role).sort()).toEqual(['lead', 'reviewer']);
    expect(e.body.readiness.blockers).toContain('No workpapers');
    await t.http.post(`/v1/audit-engagements/${engId}/status`).set(as(cae)).send({ status: 'fieldwork' }).expect(403);
    await t.http.post(`/v1/audit-engagements/${engId}/status`).set(as(lead)).send({ status: 'fieldwork' }).expect(200);
  });

  it('runs workpaper preparation, review notes and sign-off with separate people', async () => {
    wp = (await t.http.post(`/v1/audit-engagements/${engId}/workpapers`).set(as(lead)).send({ ref: 'WP-1', title: 'Deal confirmations', procedure: 'Sample 25 deals and agree to counterparty confirmations.' }).expect(201)).body;
    await t.http.post(`/v1/audit-engagements/${engId}/workpapers`).set(as(lead)).send({ ref: 'WP-1', title: 'Again', procedure: 'Duplicate reference.' }).expect(409);
    await t.http.post(`/v1/audit-workpapers/${wp.id}/prepare`).set(as(lead)).expect(409); // no results yet
    let w = await t.http.get(`/v1/audit-workpapers/${wp.id}`).set(as(lead)).expect(200);
    await t.http.patch(`/v1/audit-workpapers/${wp.id}`).set(as(lead)).set('if-match', w.headers.etag!).send({ sampleSize: 25, exceptions: 30 }).expect(400);
    w = await t.http.patch(`/v1/audit-workpapers/${wp.id}`).set(as(lead)).set('if-match', w.headers.etag!).send({ sampleSize: 25, exceptions: 3, results: 'Three deals confirmed after settlement.', conclusion: 'exception' }).expect(200);
    await t.http.patch(`/v1/audit-workpapers/${wp.id}`).set(as(reviewer)).set('if-match', w.headers.etag!).send({ results: 'x y z' }).expect(403);
    await t.http.post(`/v1/audit-workpapers/${wp.id}/prepare`).set(as(lead)).expect(200);
    await t.http.post(`/v1/audit-workpapers/${wp.id}/sign-off`).set(as(lead)).expect(403); // own workpaper
    const noted = await t.http.post(`/v1/audit-workpapers/${wp.id}/review-notes`).set(as(reviewer)).send({ note: 'Name the three deals and their values.' }).expect(201);
    expect(noted.body.status).toBe('draft');
    await t.http.post(`/v1/audit-workpapers/${wp.id}/prepare`).set(as(lead)).expect(409); // note unanswered
    await t.http.post(`/v1/audit-workpapers/${wp.id}/review-notes/${noted.body.reviewNotes[0].id}/response`).set(as(lead)).send({ response: 'Added deal numbers D-101, D-117 and D-142.' }).expect(200);
    await t.http.post(`/v1/audit-workpapers/${wp.id}/prepare`).set(as(lead)).expect(200);
    const signed = await t.http.post(`/v1/audit-workpapers/${wp.id}/sign-off`).set(as(reviewer)).expect(200);
    expect(signed.body).toMatchObject({ status: 'reviewed', reviewerId: reviewer.id });
    expect(signed.body.reviewNotes[0].clearedBy).toBe(reviewer.id);
  });

  it('asks the auditee to respond and needs an owner and a date for agreed actions', async () => {
    const f = await t.http.post(`/v1/audit-engagements/${engId}/findings`).set(as(lead)).send({
      title: 'Deals confirmed after settlement', rating: 'high', condition: '3 of 25 deals were confirmed only after settlement.', criteria: 'Treasury policy requires confirmation before settlement.',
      effect: 'Settlement on unconfirmed terms risks loss and disputes.', recommendation: 'Block settlement until confirmation is matched.', workpaperIds: [wp.id],
    }).expect(201);
    findingId = f.body.id;
    expect(f.body.responderId).toBe(auditee.id);
    // The auditee cannot see a draft finding.
    await t.http.get(`/v1/audit-findings/${findingId}`).set(as(auditee)).expect(404);
    await t.http.post(`/v1/audit-findings/${findingId}/request-response`).set(as(lead)).send({}).expect(200);
    const mine = (await t.http.get('/v1/audit-findings/awaiting-my-response').set(as(auditee)).expect(200)).body;
    expect(mine.map((x: { id: string }) => x.id)).toEqual([findingId]);
    const got = await t.http.get(`/v1/audit-findings/${findingId}`).set(as(auditee)).expect(200);
    await t.http.post(`/v1/audit-findings/${findingId}/response`).set(as(lead)).set('if-match', got.headers.etag!).send({ response: 'disagree', text: 'Not mine.' }).expect(403);
    await t.http.post(`/v1/audit-findings/${findingId}/response`).set(as(auditee)).set('if-match', got.headers.etag!).send({ response: 'agree', text: 'We agree with the finding.' }).expect(400);
    const r = await t.http.post(`/v1/audit-findings/${findingId}/response`).set(as(auditee)).set('if-match', got.headers.etag!)
      .send({ response: 'agree', text: 'We agree with the finding.', actionPlan: 'Add a settlement block in the treasury system until confirmations match.', actionOwnerId: actionOwner.id, targetDate: '2027-09-30' }).expect(200);
    expect(r.body.status).toBe('responded');
  });

  it('issues the report only when everything is signed off, raising issues for agreed actions', async () => {
    // A second workpaper, still in draft, blocks the report.
    const wp2 = (await t.http.post(`/v1/audit-engagements/${engId}/workpapers`).set(as(lead)).send({ ref: 'WP-2', title: 'Limits', procedure: 'Review dealer limit breaches.' }).expect(201)).body;
    await t.http.post(`/v1/audit-engagements/${engId}/status`).set(as(lead)).send({ status: 'reporting' }).expect(200);
    await t.http.post(`/v1/audit-engagements/${engId}/workpapers`).set(as(lead)).send({ ref: 'WP-3', title: 'Late', procedure: 'Too late to add work.' }).expect(409);
    let e = await t.http.get(`/v1/audit-engagements/${engId}`).set(as(reviewer)).expect(200);
    expect(e.body.readiness.ready).toBe(false);
    await t.http.post(`/v1/audit-engagements/${engId}/issue`).set(as(reviewer)).set('if-match', e.headers.etag!).send({ opinion: 'needs_improvement', summary: 'Controls over deal confirmation need strengthening.' }).expect(409);
    await t.http.post(`/v1/audit-engagements/${engId}/status`).set(as(lead)).send({ status: 'fieldwork' }).expect(200);
    let w2 = await t.http.get(`/v1/audit-workpapers/${wp2.id}`).set(as(lead)).expect(200);
    await t.http.patch(`/v1/audit-workpapers/${wp2.id}`).set(as(lead)).set('if-match', w2.headers.etag!).send({ results: 'Two breaches approved after the event.', conclusion: 'exception' }).expect(200);
    await t.http.post(`/v1/audit-workpapers/${wp2.id}/prepare`).set(as(lead)).expect(200);
    await t.http.post(`/v1/audit-workpapers/${wp2.id}/sign-off`).set(as(reviewer)).expect(200);
    // A disagreed finding still goes in the report but raises no issue.
    const f2 = (await t.http.post(`/v1/audit-engagements/${engId}/findings`).set(as(lead)).send({ title: 'Limit breaches approved afterwards', rating: 'medium', condition: 'Two limit breaches were approved after the event.', criteria: 'Limits policy: prior approval.', effect: 'Unapproved exposure.', recommendation: 'Hard limits in the dealing system.', workpaperIds: [wp2.id] }).expect(201)).body;
    await t.http.post(`/v1/audit-findings/${f2.id}/request-response`).set(as(lead)).send({}).expect(200);
    const g2 = await t.http.get(`/v1/audit-findings/${f2.id}`).set(as(auditee)).expect(200);
    await t.http.post(`/v1/audit-findings/${f2.id}/response`).set(as(auditee)).set('if-match', g2.headers.etag!).send({ response: 'disagree', text: 'Breaches were within the desk head’s discretion.' }).expect(200);
    await t.http.post(`/v1/audit-engagements/${engId}/status`).set(as(lead)).send({ status: 'reporting' }).expect(200);

    e = await t.http.get(`/v1/audit-engagements/${engId}`).set(as(reviewer)).expect(200);
    expect(e.body.readiness).toEqual({ ready: true, blockers: [] });
    await t.http.post(`/v1/audit-engagements/${engId}/issue`).set(as(lead)).set('if-match', e.headers.etag!).send({ opinion: 'needs_improvement', summary: 'Controls over deal confirmation need strengthening.' }).expect(403);
    const issued = await t.http.post(`/v1/audit-engagements/${engId}/issue`).set(as(reviewer)).set('if-match', e.headers.etag!).send({ opinion: 'needs_improvement', summary: 'Controls over deal confirmation need strengthening.' }).expect(200);
    expect(issued.body.status).toBe('issued');
    expect(issued.body.reportSha256).toMatch(/^[0-9a-f]{64}$/);
    const f = (await t.http.get(`/v1/audit-findings/${findingId}`).set(as(lead)).expect(200)).body;
    const issue = (await asApp(ten.tenantId, (q) => q.query('SELECT owner_id, severity, source_type, due_date::text FROM issue WHERE id = $1', [f.issueId]))).rows[0];
    expect(issue).toMatchObject({ owner_id: actionOwner.id, severity: 'high', source_type: 'audit', due_date: '2027-09-30' });
    expect((await t.http.get(`/v1/audit-findings/${f2.id}`).set(as(lead)).expect(200)).body.issueId).toBeNull();
    const report = (await t.http.get(`/v1/audit-engagements/${engId}/report`).set(as(cae)).expect(200)).body;
    expect(report.ratings).toEqual({ critical: 0, high: 1, medium: 1, low: 0 });
    expect(report.findings[1].response).toBe('disagree');
    const ent = (await t.http.get(`/v1/audit-universe/${entityId}`).set(as(cae)).expect(200)).body;
    expect(ent).toMatchObject({ lastOpinion: 'needs_improvement', lastAuditedOn: new Date().toISOString().slice(0, 10) });
    // Everything is frozen.
    w2 = await t.http.get(`/v1/audit-workpapers/${wp2.id}`).set(as(lead)).expect(200);
    await t.http.post(`/v1/audit-workpapers/${wp2.id}/review-notes`).set(as(reviewer)).send({ note: 'Too late now.' }).expect(409);
    await t.http.post(`/v1/audit-findings/${f2.id}/withdraw`).set(as(lead)).send({ reason: 'Changed my mind' }).expect(409);
  });

  it('time-boxes auditor access, logs what they read, and ends it when the engagement closes', async () => {
    const tooLong = new Date(Date.now() + 200 * 864e5).toISOString().slice(0, 10);
    const ok = new Date(Date.now() + 30 * 864e5).toISOString().slice(0, 10);
    await t.http.post('/v1/audit-access-grants').set(as(cae)).send({ userId: external.id, orgUnitId: ten.rootOrgUnitId, validTo: tooLong, reason: 'Statutory audit FY2027' }).expect(400);
    const g = await t.http.post('/v1/audit-access-grants').set(as(cae)).send({ userId: external.id, orgUnitId: ten.rootOrgUnitId, validTo: ok, reason: 'Statutory audit FY2027', engagementId: engId }).expect(201);
    expect(g.body.active).toBe(true);
    await t.http.get(`/v1/audit-engagements/${engId}/report`).set(as(external)).expect(200);
    await t.http.get('/v1/risks').set(as(external)).expect(200);
    await t.http.post('/v1/org-units').set(as(external)).send({ parentId: ten.rootOrgUnitId, code: 'X', name: 'X', type: 'business_unit' }).expect(403);
    await new Promise((r) => setTimeout(r, 300)); // the log is written after the response
    const log = (await t.http.get(`/v1/audit-access-grants/${g.body.id}/log`).set(as(cae)).expect(200)).body;
    expect(log.requests.map((r: { path: string; status: number }) => `${r.status} ${r.path}`)).toEqual(expect.arrayContaining([`200 /v1/audit-engagements/${engId}/report`, '200 /v1/risks', '403 /v1/org-units']));
    await t.http.post(`/v1/audit-engagements/${engId}/close`).set(as(cae)).expect(200);
    await t.http.get('/v1/risks').set(as(external)).expect(403);
    const after = (await t.http.get('/v1/audit-access-grants').set(as(cae)).expect(200)).body[0];
    expect(after).toMatchObject({ active: false, revokedBy: cae.id });
  });

  it('removes expired access each night', async () => {
    const g = await t.http.post('/v1/audit-access-grants').set(as(cae)).send({ userId: external.id, orgUnitId: ten.rootOrgUnitId, validTo: new Date(Date.now() + 5 * 864e5).toISOString().slice(0, 10), reason: 'Regulator inspection' }).expect(201);
    await t.owner.query("UPDATE audit_access_grant SET valid_from = current_date - 10, valid_to = current_date - 1 WHERE id = $1", [g.body.id]);
    expect(await t.app.get(AuditJobs).runTenant(ten.tenantId)).toBe(1);
    const left = await asApp(ten.tenantId, (q) => q.query('SELECT 1 FROM user_role WHERE id = $1', [g.body.assignmentId]));
    expect(left.rowCount).toBe(0);
  });
});
