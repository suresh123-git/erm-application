import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { asApp, assign, newTenant, newUser, roleId, startApp, type TestApp, type TestTenant } from './helpers.js';

let t: TestApp;
let ten: TestTenant;
let mgr: { id: string; token: string };
let approver: { id: string; token: string };
const as = (u: { token: string }) => ({ authorization: `Bearer ${u.token}` });

beforeAll(async () => {
  t = await startApp();
  ten = await newTenant(t, 'bcm');
  const role = await roleId(t, ten, 'BCM_MANAGER');
  mgr = await newUser(t, ten, ten.rootOrgUnitId, 'Continuity');
  approver = await newUser(t, ten, ten.rootOrgUnitId, 'Approver');
  await assign(t, ten, mgr.id, role, ten.rootOrgUnitId);
  await assign(t, ten, approver.id, role, ten.rootOrgUnitId);
});
afterAll(() => t.close());

const impacts = (r: number[]) => [4, 24, 72].map((h, i) => ({ afterHours: h, financial: r[i]!, regulatory: r[i]!, customer: r[i]!, reputation: Math.min(r[i]!, 3) }));
const bia = (o: Record<string, unknown> = {}) => ({ impacts: impacts([2, 4, 5]), proposedRtoHours: 4, proposedRpoHours: 1, mtpdHours: 24, rationale: 'Payments stop and customers are affected within a day.', ...o });

async function proc(name: string) {
  return (await t.http.post('/v1/processes').set(as(mgr)).send({ name, orgUnitId: ten.rootOrgUnitId, ownerId: mgr.id }).expect(201)).body;
}
async function approvedBia(pid: string, o: Record<string, unknown> = {}) {
  const b = await t.http.post(`/v1/processes/${pid}/bias`).set(as(mgr)).send(bia(o)).expect(201);
  await t.http.post(`/v1/bias/${b.body.id}/submit`).set(as(mgr)).expect(200);
  return (await t.http.post(`/v1/bias/${b.body.id}/decision`).set(as(approver)).send({ decision: 'approve' }).expect(200)).body;
}

const content = { scope: 'Payments operations at the head office.', activation: 'Declared by the head of operations when payments stop for 30 minutes.', roles: [{ role: 'Incident lead' }], steps: [{ order: 1, action: 'Fail over to the DR site', withinHours: 2 }] };

describe('processes and BIAs (BCM-01, BCM-02)', () => {
  it('rejects a BIA whose impact falls over time or whose targets do not fit', async () => {
    const p = await proc('Retail payments');
    const r1 = await t.http.post(`/v1/processes/${p.id}/bias`).set(as(mgr)).send(bia({ impacts: impacts([3, 2, 4]) })).expect(400);
    expect(JSON.stringify(r1.body)).toMatch(/cannot fall/);
    await t.http.post(`/v1/processes/${p.id}/bias`).set(as(mgr)).send(bia({ proposedRtoHours: 48 })).expect(400);
    // Severe impact at 24 h means the MTPD cannot be 72 h.
    const r3 = await t.http.post(`/v1/processes/${p.id}/bias`).set(as(mgr)).send(bia({ mtpdHours: 72 })).expect(400);
    expect(JSON.stringify(r3.body)).toMatch(/MTPD/);
  });

  it('sets targets and criticality only when someone other than the preparer approves', async () => {
    const p = await proc('Branch cash');
    const b = await t.http.post(`/v1/processes/${p.id}/bias`).set(as(mgr)).send(bia()).expect(201);
    await t.http.post(`/v1/processes/${p.id}/bias`).set(as(mgr)).send(bia()).expect(409);
    await t.http.post(`/v1/bias/${b.body.id}/decision`).set(as(approver)).send({ decision: 'approve' }).expect(409);
    await t.http.post(`/v1/bias/${b.body.id}/submit`).set(as(mgr)).expect(200);
    await t.http.post(`/v1/bias/${b.body.id}/decision`).set(as(mgr)).send({ decision: 'approve' }).expect(403);
    await t.http.post(`/v1/bias/${b.body.id}/decision`).set(as(approver)).send({ decision: 'approve' }).expect(200);
    const after = (await t.http.get(`/v1/processes/${p.id}`).set(as(mgr)).expect(200)).body;
    expect(after).toMatchObject({ rtoHours: 4, rpoHours: 1, mtpdHours: 24, criticality: 'high', currentBiaId: b.body.id });
    expect(after.gaps).toContain('No approved continuity plan covers this process');
    // A second approved BIA supersedes the first.
    const v2 = await approvedBia(p.id, { impacts: impacts([5, 5, 5]), mtpdHours: 4, proposedRtoHours: 2 });
    expect(v2.version).toBe(2);
    const list = (await t.http.get(`/v1/processes/${p.id}/bias`).set(as(mgr)).expect(200)).body;
    expect(list.map((x: { status: string }) => x.status)).toEqual(['approved', 'superseded']);
    expect((await t.http.get(`/v1/processes/${p.id}`).set(as(mgr)).expect(200)).body.criticality).toBe('critical');
  });

  it('refuses dependency loops and shows dependencies that recover too slowly', async () => {
    const a = await proc('Card authorisation');
    const b = await proc('Core banking ledger');
    await approvedBia(a.id, { proposedRtoHours: 2 });
    await approvedBia(b.id, { proposedRtoHours: 8 });
    const d = await t.http.post(`/v1/processes/${a.id}/dependencies`).set(as(mgr)).send({ dependsType: 'process', dependsId: b.id }).expect(201);
    expect(d.body.gaps.some((g: string) => g.includes('Core banking ledger recovers in 8 h'))).toBe(true);
    await t.http.post(`/v1/processes/${b.id}/dependencies`).set(as(mgr)).send({ dependsType: 'process', dependsId: a.id }).expect(409);
    await t.http.post(`/v1/processes/${a.id}/dependencies`).set(as(mgr)).send({ dependsType: 'process', dependsId: a.id }).expect(400);
    await t.http.post(`/v1/processes/${a.id}/dependencies`).set(as(mgr)).send({ dependsType: 'asset', dependsId: '01900000-0000-7000-8000-00000000dead' }).expect(400);
  });

  it('raises a vendor tier when a critical process depends on its service', async () => {
    const tpr = await newUser(t, ten, ten.rootOrgUnitId, 'Tprm');
    await assign(t, ten, tpr.id, await roleId(t, ten, 'TPRM_MANAGER'), ten.rootOrgUnitId);
    const v = await t.http.post('/v1/vendors').set(as(tpr)).send({ name: 'Proseware Switch', orgUnitId: ten.rootOrgUnitId, ownerId: tpr.id }).expect(201);
    const withSvc = await t.http.post(`/v1/vendors/${v.body.id}/services`).set(as(tpr)).send({ name: 'Card switch', itService: true, cloud: true }).expect(201);
    const sid = withSvc.body.serviceId;
    const before = (await t.http.get(`/v1/vendors/${v.body.id}`).set(as(tpr)).expect(200)).body;
    const p = await proc('ATM network');
    await approvedBia(p.id, { impacts: impacts([5, 5, 5]), mtpdHours: 4, proposedRtoHours: 2 });
    await t.http.post(`/v1/processes/${p.id}/dependencies`).set(as(mgr)).send({ dependsType: 'vendor_service', dependsId: sid }).expect(201);
    const after = (await t.http.get(`/v1/vendors/${v.body.id}`).set(as(tpr)).expect(200)).body;
    expect(after.tierBasis.points).toBe(before.tierBasis.points + 2);
    expect(after.tierBasis.basis.map((b: { factor: string }) => b.factor)).toContain('Supports a critical business process');
  });
});

describe('plans and exercises (BCM-03, BCM-04)', () => {
  let p: { id: string };
  let planId: string;

  beforeAll(async () => {
    p = await proc('Treasury dealing');
    await approvedBia(p.id, { proposedRtoHours: 4, proposedRpoHours: 1 });
  });

  it('versions plans and keeps one approved version in force', async () => {
    const v1 = await t.http.post('/v1/continuity-plans').set(as(mgr)).send({ kind: 'bcp', title: 'Treasury BCP', processIds: [p.id], content, ownerId: mgr.id, orgUnitId: ten.rootOrgUnitId }).expect(201);
    planId = v1.body.id;
    await t.http.post('/v1/bcm-exercises').set(as(mgr)).send({ planId, kind: 'tabletop', scheduledFor: '2027-01-15', leadId: mgr.id }).expect(409);
    await t.http.post(`/v1/continuity-plans/${planId}/submit`).set(as(mgr)).expect(200);
    await t.http.post(`/v1/continuity-plans/${planId}/decision`).set(as(mgr)).send({ decision: 'approve' }).expect(403);
    const ok = await t.http.post(`/v1/continuity-plans/${planId}/decision`).set(as(approver)).send({ decision: 'approve' }).expect(200);
    expect(ok.body.nextReviewOn).toBeTruthy();
    await t.http.patch(`/v1/continuity-plans/${planId}`).set(as(mgr)).send({ title: 'Changed' }).expect(409);

    const v2 = await t.http.post(`/v1/continuity-plans/${planId}/revisions`).set(as(approver)).send({ title: 'Treasury BCP 2027' }).expect(201);
    expect(v2.body).toMatchObject({ version: 2, status: 'draft', planNo: ok.body.planNo });
    await t.http.post(`/v1/continuity-plans/${planId}/revisions`).set(as(mgr)).send({}).expect(409);
    let list = (await t.http.get('/v1/continuity-plans').set(as(mgr)).expect(200)).body;
    expect(list.find((x: { planNo: string }) => x.planNo === ok.body.planNo)).toMatchObject({ version: 1, status: 'approved' });
    await t.http.post(`/v1/continuity-plans/${v2.body.id}/submit`).set(as(mgr)).expect(200);
    // v2 was written by the approver, so the manager approves it.
    await t.http.post(`/v1/continuity-plans/${v2.body.id}/decision`).set(as(mgr)).send({ decision: 'approve' }).expect(200);
    list = (await t.http.get('/v1/continuity-plans').set(as(mgr)).expect(200)).body;
    expect(list.find((x: { planNo: string }) => x.planNo === ok.body.planNo)).toMatchObject({ version: 2, status: 'approved' });
    const old = await asApp(ten.tenantId, (q) => q.query('SELECT status FROM continuity_plan WHERE id = $1', [planId]));
    expect(old.rows[0].status).toBe('superseded');
    planId = v2.body.id;
  });

  it('compares results with targets, raises one issue for misses and tells the process owner', async () => {
    const e = await t.http.post('/v1/bcm-exercises').set(as(mgr)).send({ planId, kind: 'dr_failover', scheduledFor: '2027-01-15', leadId: mgr.id }).expect(201);
    expect(e.body.exerciseNo).toMatch(/^EX-/);
    const got = await t.http.get(`/v1/bcm-exercises/${e.body.id}`).set(as(mgr)).expect(200);
    const other = await proc('Unrelated');
    await t.http.post(`/v1/bcm-exercises/${e.body.id}/complete`).set(as(mgr)).set('if-match', got.headers.etag!)
      .send({ conductedOn: '2027-01-15', participants: 12, results: [{ processId: other.id, achievedRtoHours: 1 }], lessons: 'Not applicable to this plan.' }).expect(400);
    const done = await t.http.post(`/v1/bcm-exercises/${e.body.id}/complete`).set(as(mgr)).set('if-match', got.headers.etag!)
      .send({ conductedOn: '2027-01-15', participants: 12, results: [{ processId: p.id, achievedRtoHours: 6, achievedRpoHours: 0.5 }], lessons: 'Failover took longer because DNS changes were manual.', gapsFound: ['DNS failover is manual'] })
      .expect(200);
    expect(done.body.outcome).toBe('passed_with_gaps');
    expect(done.body.results[0]).toMatchObject({ rtoMet: false, rpoMet: true, targetRtoHours: 4 });
    expect(done.body.issues).toHaveLength(1);
    const n = await asApp(ten.tenantId, (q) => q.query("SELECT payload FROM notification WHERE template_code = 'bcm.target_missed' AND user_id = $1", [mgr.id]));
    expect(n.rows[0].payload).toMatchObject({ achieved: 6, target: 4 });
    await t.http.post(`/v1/bcm-exercises/${e.body.id}/complete`).set(as(mgr)).set('if-match', `"${done.body.version}"`).send({ conductedOn: '2027-01-15', participants: 1, results: [], lessons: 'Trying again.' }).expect(409);

    const sum = (await t.http.get('/v1/processes/resilience-summary').set(as(mgr)).expect(200)).body;
    expect(sum.find((r: { name: string }) => r.name === 'Treasury dealing')).toMatchObject({ lastExercisedOn: '2027-01-15', lastOutcome: 'passed_with_gaps' });
  });

  it('calls an exercise failed when a target is missed by more than double', async () => {
    const e = await t.http.post('/v1/bcm-exercises').set(as(mgr)).send({ planId, kind: 'simulation', scheduledFor: '2027-02-01', leadId: mgr.id }).expect(201);
    const done = await t.http.post(`/v1/bcm-exercises/${e.body.id}/complete`).set(as(mgr)).set('if-match', `"${e.body.version}"`)
      .send({ conductedOn: '2027-02-01', participants: 5, results: [{ processId: p.id, achievedRtoHours: 9 }], lessons: 'Backups had to be restored from tape.' }).expect(200);
    expect(done.body.outcome).toBe('failed');
    const issue = await asApp(ten.tenantId, (q) => q.query('SELECT severity FROM issue WHERE id = $1', [done.body.issues[0].id]));
    expect(issue.rows[0].severity).toBe('high');
  });
});

describe('resilience metrics (BCM-05)', () => {
  it('reports plan, exercise and recovery-target coverage for key processes', async () => {
    const m = (await t.http.get('/v1/bcm/metrics').set(as(mgr)).expect(200)).body;
    expect(m.keyProcesses).toBeGreaterThanOrEqual(5);
    expect(m.keyWithPlan).toBe(1); // Treasury dealing
    expect(m.keyExercised12m).toBe(1);
    expect(m.keyMissedRtoLastExercise).toBe(1); // its last exercise missed the 4 h target
    expect(m.pctKeyWithPlan).toBeCloseTo((100 * 1) / m.keyProcesses, 1);
    expect(m.openExerciseIssues).toBe(2);
  });
});

