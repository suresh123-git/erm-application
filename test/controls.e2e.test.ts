import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { activeRisk, controlWorld, newControl, startApp, type ControlWorld, type TestApp } from './helpers.js';

let t: TestApp;
let w: ControlWorld;
let risk: { id: string };
let ctl: { id: string; controlNo: string };

beforeAll(async () => {
  t = await startApp();
  w = await controlWorld(t, 'ctl');
  risk = await activeRisk(t, w, 'Unauthorised vendor master changes');
  ctl = await newControl(t, w, 'Dual approval of vendor bank detail changes');
});
afterAll(() => t.close());

const eff = async () => (await t.http.get(`/v1/risks/${risk.id}/control-effectiveness`).set(w.ten.auth(w.owner.token)).expect(200)).body;

describe('controls library', () => {
  it('numbers controls and scopes who can create and see them', async () => {
    expect(ctl.controlNo).toBe('C-000001');
    await t.http.post('/v1/controls').set(w.ten.auth(w.owner.token)).send({ title: 'Not allowed', type: 'detective', nature: 'manual', frequency: 'daily', ownerId: w.owner.id, orgUnitId: w.fin }).expect(403);
    await t.http.get(`/v1/controls/${ctl.id}`).set(w.ten.auth(w.hrOwner.token)).expect(404);
    const mine = await t.http.get('/v1/controls?key=true').set(w.ten.auth(w.owner.token)).expect(200);
    expect(mine.body.map((c: { id: string }) => c.id)).toContain(ctl.id);
  });

  it('maps controls to risks and rolls up effectiveness from design and operation', async () => {
    await t.http.put(`/v1/risks/${risk.id}/controls/${ctl.id}`).set(w.ten.auth(w.manager.token)).send({ designRating: 'effective', rationale: 'Second approver required in ERP' }).expect(200);
    let e = await eff();
    expect(e).toMatchObject({ overall: 'partially_effective', controls: [{ controlNo: 'C-000001', operating: 'not_tested', effectiveness: 'partially_effective' }] });
    await t.http.post(`/v1/controls/${ctl.id}/attestations`).set(w.ten.auth(w.owner.token)).send({ period: '2026-Q4', result: 'operating' }).expect(201);
    await t.http.post(`/v1/controls/${ctl.id}/attestations`).set(w.ten.auth(w.owner.token)).send({ period: '2026-Q4', result: 'operating' }).expect(409);
    e = await eff();
    expect(e.overall).toBe('effective');
    const agg = await t.http.get(`/v1/risks/${risk.id}/aggregate`).set(w.ten.auth(w.owner.token)).expect(200);
    expect(agg.body.controls[0]).toMatchObject({ controlNo: 'C-000001', designRating: 'effective' });
    const matrix = await t.http.get(`/v1/control-matrix?orgUnitId=${w.fin}`).set(w.ten.auth(w.manager.token)).expect(200);
    expect(matrix.body).toContainEqual(expect.objectContaining({ riskId: risk.id, controlId: ctl.id, operating: 'effective' }));
    const links = await t.http.get(`/v1/controls/${ctl.id}/links`).set(w.ten.auth(w.owner.token)).expect(200);
    expect(links.body.risks).toEqual([expect.objectContaining({ riskId: risk.id, designRating: 'effective', rationale: 'Second approver required in ERP' })]);
    expect(links.body.attestations).toEqual([expect.objectContaining({ period: '2026-Q4', result: 'operating' })]);
    expect(links.body.requirements).toEqual([]);
  });

  it('raises an issue when an owner attests a control did not operate', async () => {
    const other = await newControl(t, w, 'Monthly vendor master review', false);
    const res = await t.http.post(`/v1/controls/${other.id}/attestations`).set(w.ten.auth(w.owner.token)).send({ period: '2026-M11', result: 'not_operating', comment: 'Reviewer on leave in November' }).expect(201);
    expect(res.body.issue).toMatchObject({ created: true });
    const issue = await t.http.get(`/v1/issues/${res.body.issue.id}`).set(w.ten.auth(w.owner.token)).expect(200);
    expect(issue.body.issue).toMatchObject({ sourceType: 'attestation', severity: 'medium', status: 'open' });
  });
});

describe('control testing', () => {
  let testId: string;

  it('plans tests for key controls with frequency-based sample sizes and keeps testers independent', async () => {
    const plan = await t.http.post('/v1/control-test-plans').set(w.ten.auth(w.officer.token)).send({ period: '2026-Q4', scopeOrgId: w.ten.rootOrgUnitId, testerId: w.tester.id, dueDate: '2027-01-31' }).expect(200);
    expect(plan.body).toEqual({ planned: 1, skippedOwnControls: 0 });
    const tests = await t.http.get('/v1/control-tests?period=2026-Q4').set(w.ten.auth(w.tester.token)).expect(200);
    expect(tests.body[0]).toMatchObject({ testNo: 'CT-000001', sampleSize: 2, status: 'planned' });
    testId = tests.body[0].id;
    await t.http.post('/v1/control-tests').set(w.ten.auth(w.officer.token)).send({ controlId: ctl.id, period: '2026-Q4', testerId: w.tester.id, dueDate: '2027-01-31' }).expect(409);
    const own = await t.http.post('/v1/control-tests').set(w.ten.auth(w.officer.token)).send({ controlId: ctl.id, period: '2027-Q1', testerId: w.owner.id, dueDate: '2027-04-30' }).expect(403);
    expect(own.body.detail).toMatch(/cannot test their own control/);
  });

  it('needs every sample and a conclusion before submission', async () => {
    await t.http.patch(`/v1/control-tests/${testId}`).set(w.ten.auth(w.tester.token)).send({ samples: [{ reference: 'VCR-1001', result: 'pass' }] }).expect(200);
    await t.http.post(`/v1/control-tests/${testId}/submit`).set(w.ten.auth(w.tester.token)).expect(400);
    // The control owner cannot even see the test (no CONTROL_TEST/DISPLAY), so it is not found.
    await t.http.patch(`/v1/control-tests/${testId}`).set(w.ten.auth(w.owner.token)).send({ conclusion: 'x' }).expect(404);
    const work = await t.http.patch(`/v1/control-tests/${testId}`).set(w.ten.auth(w.tester.token)).send({
      steps: [{ description: 'Select changes from ERP change log', result: 'pass' }, { description: 'Check second approver differs from requester', result: 'fail' }],
      samples: [{ reference: 'VCR-1001', result: 'pass' }, { reference: 'VCR-1044', result: 'exception', notes: 'Same user requested and approved' }],
      conclusion: 'One of two sampled changes was self-approved.',
    }).expect(200);
    expect(work.body).toMatchObject({ exceptions: 1, status: 'in_progress' });
    const sub = await t.http.post(`/v1/control-tests/${testId}/submit`).set(w.ten.auth(w.tester.token)).expect(200);
    expect(sub.body).toMatchObject({ status: 'in_review', result: 'ineffective' });
  });

  it('is signed off by someone else; a failed key control raises a high issue and alerts risk owners', async () => {
    const self = await t.http.post(`/v1/control-tests/${testId}/review`).set(w.ten.auth(w.tester.token)).send({ decision: 'sign_off' }).expect(403);
    expect(self.body.detail).toMatch(/Segregation of duties/);
    await t.http.post(`/v1/control-tests/${testId}/review`).set(w.ten.auth(w.officer.token)).send({ decision: 'return', comment: 'Attach the change log extract' }).expect(200);
    await t.http.post(`/v1/control-tests/${testId}/submit`).set(w.ten.auth(w.tester.token)).expect(200);
    const res = await t.http.post(`/v1/control-tests/${testId}/review`).set(w.ten.auth(w.officer.token)).send({ decision: 'sign_off' }).expect(200);
    expect(res.body.test).toMatchObject({ status: 'signed_off', reviewerId: w.officer.id });
    expect(res.body.issue).toMatchObject({ created: true });
    const issue = await t.http.get(`/v1/issues/${res.body.issue.id}`).set(w.ten.auth(w.owner.token)).expect(200);
    expect(issue.body.issue).toMatchObject({ sourceType: 'control_test', severity: 'high', ownerId: w.owner.id });
    const notes = await t.http.get('/v1/notifications').set(w.ten.auth(w.owner.token)).expect(200);
    expect(notes.body.items.some((n: { templateCode: string }) => n.templateCode === 'control.ineffective')).toBe(true);
    // A signed-off test outranks the earlier attestation.
    expect((await eff()).overall).toBe('ineffective');
  });
});
