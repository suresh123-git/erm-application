import { createHash } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PolicyJobs } from '../src/policy/policy.module.js';
import { asApp, assign, newTenant, newUser, roleId, startApp, type TestApp, type TestTenant } from './helpers.js';

let t: TestApp;
let ten: TestTenant;
type U = { id: string; token: string };
let manager: U, approver: U, staffA: U, staffB: U, outsider: U;
let branch: string;
const as = (u: { token: string }) => ({ authorization: `Bearer ${u.token}` });
const sha = (s: string) => createHash('sha256').update(s.normalize('NFC')).digest('hex');
const V1 = 'Staff must lock their screens when away. Passwords are never shared. Report suspected phishing at once.';
const V2 = `${V1} Removable media needs written approval from IT security.`;

beforeAll(async () => {
  t = await startApp();
  ten = await newTenant(t, 'pol');
  const root = ten.rootOrgUnitId;
  branch = (await t.http.post('/v1/org-units').set(ten.auth()).send({ parentId: root, code: 'BR1', name: 'Branch 1', type: 'business_unit' }).expect(201)).body.id;
  const other = (await t.http.post('/v1/org-units').set(ten.auth()).send({ parentId: root, code: 'HQ', name: 'Head office', type: 'business_unit' }).expect(201)).body.id;
  manager = await newUser(t, ten, root, 'PolicyManager');
  approver = await newUser(t, ten, root, 'Approver');
  staffA = await newUser(t, ten, branch, 'StaffA');
  staffB = await newUser(t, ten, branch, 'StaffB');
  outsider = await newUser(t, ten, other, 'Outsider');
  await assign(t, ten, manager.id, await roleId(t, ten, 'POLICY_MANAGER'), root);
  await assign(t, ten, approver.id, await roleId(t, ten, 'COMPLIANCE_OFFICER'), root);
  const emp = await roleId(t, ten, 'EMPLOYEE');
  for (const u of [staffA, staffB, outsider]) await assign(t, ten, u.id, emp, root);
});
afterAll(() => t.close());

describe('policy library, versions and approval (POL-01, POL-02)', () => {
  let policyId: string;
  it('keeps drafts private until a version is approved by someone other than its author', async () => {
    const p = await t.http.post('/v1/policies').set(as(manager)).send({ title: 'Acceptable use', category: 'information_security', ownerId: manager.id, orgUnitId: ten.rootOrgUnitId, content: V1 }).expect(201);
    policyId = p.body.id;
    expect(p.body).toMatchObject({ status: 'draft', currentVersionId: null });
    await t.http.get(`/v1/policies/${policyId}`).set(as(staffA)).expect(404);
    expect((await t.http.get('/v1/policies').set(as(staffA)).expect(200)).body).toHaveLength(0);
    const v1 = p.body.versions[0];
    await t.http.post(`/v1/policy-versions/${v1.id}/submit`).set(as(manager)).expect(200);
    // The manager cannot approve (no permission), and the approver cannot approve their own.
    await t.http.post(`/v1/policy-versions/${v1.id}/decision`).set(as(manager)).send({ decision: 'approve' }).expect(403);
    const ok = await t.http.post(`/v1/policy-versions/${v1.id}/decision`).set(as(approver)).send({ decision: 'approve', note: 'Approved by the IT steering committee' }).expect(200);
    expect(ok.body.status).toBe('published');
    const seen = (await t.http.get(`/v1/policies/${policyId}`).set(as(staffA)).expect(200)).body;
    expect(seen.current.content).toBe(V1);
    expect(seen).not.toHaveProperty('versions');
    expect(seen.nextReviewOn).toBeTruthy();
  });

  it('versions changes, refuses no-op versions, and schedules future-dated publication', async () => {
    await t.http.post(`/v1/policies/${policyId}/versions`).set(as(manager)).send({ content: V1, changeSummary: 'Nothing really' }).expect(400);
    // The approver also drafts policies; they then cannot approve their own draft.
    await assign(t, ten, approver.id, await roleId(t, ten, 'POLICY_MANAGER'), ten.rootOrgUnitId);
    const v2 = (await t.http.post(`/v1/policies/${policyId}/versions`).set(as(approver)).send({ content: V2, changeSummary: 'Adds removable media rule' }).expect(201)).body;
    await t.http.post(`/v1/policies/${policyId}/versions`).set(as(manager)).send({ content: `${V2} x`, changeSummary: 'Another' }).expect(409);
    await t.http.post(`/v1/policy-versions/${v2.id}/submit`).set(as(manager)).expect(200);
    await t.http.post(`/v1/policy-versions/${v2.id}/decision`).set(as(approver)).send({ decision: 'approve' }).expect(403); // author
    // A second approver.
    const second = await newUser(t, ten, ten.rootOrgUnitId, 'SecondApprover');
    await assign(t, ten, second.id, await roleId(t, ten, 'COMPLIANCE_OFFICER'), ten.rootOrgUnitId);
    const tomorrow = new Date(Date.now() + 864e5).toISOString().slice(0, 10);
    const approved = await t.http.post(`/v1/policy-versions/${v2.id}/decision`).set(as(second)).send({ decision: 'approve', effectiveFrom: tomorrow }).expect(200);
    expect(approved.body.status).toBe('approved');
    expect((await t.http.get(`/v1/policies/${policyId}`).set(as(staffA)).expect(200)).body.current.versionNo).toBe(1);
    await t.owner.query("UPDATE policy_version SET effective_from = current_date WHERE id = $1", [v2.id]);
    const run = await t.app.get(PolicyJobs).runTenant(ten.tenantId);
    expect(run.published).toBe(1);
    const now = (await t.http.get(`/v1/policies/${policyId}`).set(as(manager)).expect(200)).body;
    expect(now.current.versionNo).toBe(2);
    expect(now.versions.map((v: { status: string }) => v.status)).toEqual(['published', 'superseded']);
  });

  it('records periodic reviews and reminds owners of reviews due', async () => {
    await t.owner.query('UPDATE policy SET next_review_on = current_date + 10 WHERE id = $1', [policyId]);
    const run = await t.app.get(PolicyJobs).runTenant(ten.tenantId);
    expect(run.reviewsDue).toBe(1);
    expect((await t.app.get(PolicyJobs).runTenant(ten.tenantId)).reviewsDue).toBe(0); // not again within 14 days
    await t.http.post(`/v1/policies/${policyId}/reviews`).set(as(staffA)).send({ outcome: 'no_change', note: 'Looks fine to me.' }).expect(403);
    const r = await t.http.post(`/v1/policies/${policyId}/reviews`).set(as(manager)).send({ outcome: 'no_change', note: 'Reviewed with IT security; still current.' }).expect(201);
    expect(r.body.reviews).toHaveLength(1);
    expect(r.body.nextReviewOn > new Date(Date.now() + 300 * 864e5).toISOString().slice(0, 10)).toBe(true);
  });

  it('maps policies to requirements and controls and shows requirement coverage', async () => {
    const fw = (await t.http.get('/v1/frameworks').set(ten.auth()).expect(200)).body.find((f: { code: string }) => f.code === 'IN_CERT_IN_2022') ?? (await t.http.get('/v1/frameworks').set(ten.auth()).expect(200)).body[0];
    const reqs = (await t.http.get(`/v1/frameworks/${fw.id}/requirements`).set(ten.auth()).expect(200)).body.filter((r: { parentId: string | null }) => r.parentId !== undefined);
    const leaf = reqs.filter((r: { id: string }) => !reqs.some((c: { parentId: string }) => c.parentId === r.id));
    const [r1, r2, r3] = leaf;
    for (const r of [r1, r2, r3]) await t.http.put('/v1/applicability').set(ten.auth()).send({ requirementId: r.id, orgUnitId: ten.rootOrgUnitId, applicable: true, rationale: 'Adopted by board resolution 2026/14' }).expect(200);
    const ctl = (await t.http.post('/v1/controls').set(ten.auth()).send({ title: 'Phishing reporting button', type: 'detective', nature: 'automated', frequency: 'event', ownerId: manager.id, orgUnitId: ten.rootOrgUnitId }).expect(201)).body;
    await t.http.put(`/v1/controls/${ctl.id}/requirements/${r2.id}`).set(ten.auth()).send({}).expect(200);
    const ctl3 = (await t.http.post('/v1/controls').set(ten.auth()).send({ title: 'Log retention', type: 'preventive', nature: 'automated', frequency: 'daily', ownerId: manager.id, orgUnitId: ten.rootOrgUnitId }).expect(201)).body;
    await t.http.put(`/v1/controls/${ctl3.id}/requirements/${r3.id}`).set(ten.auth()).send({}).expect(200);
    await t.http.put(`/v1/policies/${policyId}/mappings`).set(as(manager)).send({ objectType: 'REQUIREMENT', objectId: r1.id }).expect(200);
    await t.http.put(`/v1/policies/${policyId}/mappings`).set(as(manager)).send({ objectType: 'CONTROL', objectId: ctl.id }).expect(200);
    await t.http.put(`/v1/policies/${policyId}/mappings`).set(as(manager)).send({ objectType: 'RISK', objectId: '01900000-0000-7000-8000-00000000dead' }).expect(400);
    const cov = (await t.http.get(`/v1/policies/coverage?frameworkId=${fw.id}&orgUnitId=${ten.rootOrgUnitId}`).set(as(approver)).expect(200)).body;
    const by = (id: string) => cov.items.find((i: { requirementId: string }) => i.requirementId === id);
    expect(by(r1.id)).toMatchObject({ policyStatus: 'covered' });
    expect(by(r1.id).policies[0].via).toBe('direct');
    expect(by(r2.id).policies[0].via).toBe('control');
    expect(by(r3.id).policyStatus).toBe('control_only');
    expect(cov.summary.covered).toBe(2);
  });
});

describe('attestation campaigns (POL-03)', () => {
  let campaignId: string;
  let policyId: string;
  it('resolves the audience at launch and lets each person confirm the exact text', async () => {
    policyId = (await t.http.get('/v1/policies').set(as(manager)).expect(200)).body[0].id;
    const due = new Date(Date.now() + 14 * 864e5).toISOString().slice(0, 10);
    const c = await t.http.post('/v1/attestation-campaigns').set(as(manager)).send({ title: 'Annual acceptable use attestation', policyIds: [policyId], audience: { orgUnits: [{ orgUnitId: branch }] }, dueDate: due }).expect(201);
    campaignId = c.body.id;
    await t.http.post('/v1/attestation-campaigns').set(as(staffA)).send({ title: 'x', policyIds: [policyId], audience: { orgUnits: [{ orgUnitId: branch }] }, dueDate: due }).expect(403);
    const l = await t.http.post(`/v1/attestation-campaigns/${campaignId}/launch`).set(as(manager)).expect(200);
    expect(l.body.stats).toMatchObject({ total: 2, pending: 2 });
    expect((await t.http.get('/v1/me/attestations').set(as(outsider)).expect(200)).body).toHaveLength(0);
    const mine = (await t.http.get('/v1/me/attestations').set(as(staffA)).expect(200)).body;
    expect(mine[0].policies[0].content).toBe(V2);
    // Confirming text that is not the campaign's is refused.
    await t.http.post(`/v1/me/attestations/${campaignId}`).set(as(staffA)).send({ decision: 'attest', contentHashes: [sha(V1)] }).expect(409);
    await t.http.post(`/v1/me/attestations/${campaignId}`).set(as(staffA)).send({ decision: 'attest', contentHashes: [mine[0].policies[0].contentSha256] }).expect(200);
    await t.http.post(`/v1/me/attestations/${campaignId}`).set(as(staffA)).send({ decision: 'attest', contentHashes: [sha(V2)] }).expect(409);
    await t.http.post(`/v1/me/attestations/${campaignId}`).set(as(outsider)).send({ decision: 'attest', contentHashes: [sha(V2)] }).expect(404);
    await t.http.post(`/v1/me/attestations/${campaignId}`).set(as(staffB)).send({ decision: 'decline', contentHashes: [] }).expect(400);
  });

  it('adds joiners, excuses people on leave, and closes with the unanswered marked overdue', async () => {
    const joiner = await newUser(t, ten, branch, 'Joiner');
    const r = await t.http.post(`/v1/attestation-campaigns/${campaignId}/refresh-audience`).set(as(manager)).expect(200);
    expect(r.body.stats.total).toBe(3);
    await t.http.post(`/v1/attestation-campaigns/${campaignId}/excuse`).set(as(manager)).send({ userId: joiner.id, reason: 'On maternity leave until March' }).expect(200);
    const closed = await t.http.post(`/v1/attestation-campaigns/${campaignId}/close`).set(as(manager)).expect(200);
    expect(closed.body.stats).toMatchObject({ total: 3, attested: 1, overdue: 1, excused: 1, completionPct: 50 });
    const overdue = (await t.http.get(`/v1/attestation-campaigns/${campaignId}/responses?status=overdue`).set(as(manager)).expect(200)).body;
    expect(overdue.map((x: { userId: string }) => x.userId)).toEqual([staffB.id]);
    await t.http.post(`/v1/me/attestations/${campaignId}`).set(as(staffB)).send({ decision: 'attest', contentHashes: [sha(V2)] }).expect(409);
    const stored = await asApp(ten.tenantId, (q) => q.query('SELECT attested_hashes FROM policy_attestation WHERE campaign_id = $1 AND user_id = $2', [campaignId, staffA.id]));
    expect(stored.rows[0].attested_hashes).toEqual([sha(V2)]);
  });
});
