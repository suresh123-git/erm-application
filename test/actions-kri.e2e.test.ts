import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ActionService } from '../src/risk/actions.service.js';
import { activeRisk, approve, riskWorld, startApp, type RiskWorld, type TestApp } from './helpers.js';

let t: TestApp;
let w: RiskWorld;
let risk: { id: string };

beforeAll(async () => {
  t = await startApp();
  w = await riskWorld(t, 'act');
  risk = await activeRisk(t, w, 'Customer onboarding KYC gaps');
});
afterAll(() => t.close());

const notes = async (token: string) => (await t.http.get('/v1/notifications?limit=200').set(w.ten.auth(token)).expect(200)).body.items as { templateCode: string; payload: Record<string, unknown> }[];

describe('treatment', () => {
  it('applies a treatment decision only after a risk manager approves it', async () => {
    const p = await t.http.post(`/v1/risks/${risk.id}/treatment`).set(w.ten.auth(w.owner.token)).send({ decision: 'mitigate', rationale: 'Automate KYC checks before account opening' }).expect(201);
    await t.http.post(`/v1/risks/${risk.id}/treatment`).set(w.ten.auth(w.owner.token)).send({ decision: 'accept', rationale: 'Second proposal while one is pending' }).expect(409);
    expect((await t.http.get(`/v1/risks/${risk.id}`).set(w.ten.auth(w.owner.token))).body.treatment).toBeNull();
    await approve(t, w, w.manager.token, p.body.id);
    const agg = await t.http.get(`/v1/risks/${risk.id}/aggregate`).set(w.ten.auth(w.owner.token)).expect(200);
    expect(agg.body.risk.treatment).toBe('mitigate');
    expect(agg.body.treatment.status).toBe('approved');
  });
});

describe('action plans', () => {
  let actionId: string;

  it('numbers actions, notifies the owner and groups them for a board', async () => {
    const a = await t.http.post(`/v1/risks/${risk.id}/action-plans`).set(w.ten.auth(w.manager.token))
      .send({ title: 'Automate PAN and Aadhaar checks', ownerId: w.owner.id, dueDate: '2027-03-31', evidenceRequired: true }).expect(201);
    expect(a.body.actionNo).toBe('A-000001');
    actionId = a.body.id;
    expect((await notes(w.owner.token)).some((n) => n.templateCode === 'action.assigned')).toBe(true);
    const board = await t.http.get(`/v1/action-plans?riskId=${risk.id}&groupBy=status`).set(w.ten.auth(w.owner.token)).expect(200);
    expect(board.body.find((c: { status: string }) => c.status === 'open').count).toBe(1);
  });

  it('needs uploaded evidence to close an action that requires it', async () => {
    const res = await t.http.patch(`/v1/action-plans/${actionId}`).set(w.ten.auth(w.owner.token)).set('if-match', '"1"').send({ status: 'done', completionNote: 'Done' }).expect(400);
    expect(res.body.code).toBe('evidence_required');
    await t.http.post('/v1/documents').set(w.ten.auth(w.owner.token)).field('objectType', 'ACTION_PLAN').field('objectId', actionId).field('title', 'KYC automation test report')
      .attach('file', Buffer.from('Automated KYC checks: 50 of 50 test cases passed.'), { filename: 'kyc-test-report.txt', contentType: 'text/plain' }).expect(201);
    const done = await t.http.patch(`/v1/action-plans/${actionId}`).set(w.ten.auth(w.owner.token)).set('if-match', '"1"')
      .send({ status: 'done', completionNote: 'Automated checks live since 12 Dec; test report attached in DMS ref 4411' }).expect(200);
    expect(done.body).toMatchObject({ status: 'done', pctDone: 100 });
    await t.http.patch(`/v1/action-plans/${actionId}`).set(w.ten.auth(w.owner.token)).set('if-match', '"2"').send({ title: 'Reopen' }).expect(409);
  });

  it('reminds owners of overdue actions once a day', async () => {
    await t.http.post(`/v1/risks/${risk.id}/action-plans`).set(w.ten.auth(w.owner.token)).send({ title: 'Late action item', ownerId: w.owner.id, dueDate: '2026-01-01' }).expect(201);
    const svc = t.app.get(ActionService);
    expect(await svc.remindOverdue()).toBeGreaterThanOrEqual(1);
    expect(await svc.remindOverdue()).toBe(0);
    const overdue = await t.http.get('/v1/action-plans?overdue=true').set(w.ten.auth(w.owner.token)).expect(200);
    expect(overdue.body).toHaveLength(1);
  });
});

describe('key risk indicators', () => {
  let kri: string;

  it('derives RAG on capture and alerts by severity', async () => {
    const k = await t.http.post('/v1/indicators').set(w.ten.auth(w.manager.token)).send({
      code: 'KRI-KYC-PEND', kind: 'KRI', name: 'KYC files pending over 30 days', riskId: risk.id, orgUnitId: w.fin,
      unit: 'files', frequency: 'monthly', direction: 'higher_is_worse', amber: 5, red: 10, ownerId: w.owner.id,
    }).expect(201);
    kri = k.body.id;
    await t.http.post('/v1/indicators').set(w.ten.auth(w.manager.token)).send({ code: 'KRI-BAD', kind: 'KRI', name: 'Bad thresholds', orgUnitId: w.fin, unit: 'x', frequency: 'monthly', direction: 'higher_is_worse', amber: 10, red: 5, ownerId: w.owner.id }).expect(400);

    const g = await t.http.post(`/v1/indicators/${kri}/values`).set(w.ten.auth(w.owner.token)).send({ periodEnd: '2026-08-31', value: 3 }).expect(201);
    expect(g.body.status).toBe('green');
    const r = await t.http.post(`/v1/indicators/${kri}/values`).set(w.ten.auth(w.owner.token)).send({ periodEnd: '2026-09-30', value: 12 }).expect(201);
    expect(r.body).toMatchObject({ status: 'red', consecutiveBreaches: 1 });
    expect((await notes(w.manager.token)).some((n) => n.templateCode === 'kri.red')).toBe(true);
  });

  it('records corrections in the audit trail', async () => {
    const c = await t.http.post(`/v1/indicators/${kri}/values`).set(w.ten.auth(w.owner.token)).send({ periodEnd: '2026-09-30', value: 7 }).expect(201);
    expect(c.body).toMatchObject({ status: 'amber', corrected: true });
    const hist = await t.http.get(`/v1/audit/history/INDICATOR/${kri}`).set(w.ten.auth()).expect(200);
    expect(hist.body.at(-1).items).toContainEqual({ fieldName: 'value:2026-09-30', oldValue: '12', newValue: '7' });
  });

  it('accepts API and CSV feeds row by row and escalates persistent breaches', async () => {
    const bulk = await t.http.post('/v1/indicator-values/bulk').set(w.ten.auth(w.owner.token)).send({
      values: [{ code: 'KRI-KYC-PEND', periodEnd: '2026-10-31', value: 11 }, { code: 'NOPE', periodEnd: '2026-10-31', value: 1 }],
    }).expect(200);
    expect(bulk.body).toMatchObject({ accepted: 1, rejected: 1, errors: [{ row: 2, code: 'NOPE', error: 'unknown indicator' }] });
    const csv = await t.http.post('/v1/indicator-values/csv').set(w.ten.auth(w.owner.token)).set('content-type', 'text/csv')
      .send('code,period_end,value\nKRI-KYC-PEND,2026-11-30,14\n').expect(200);
    expect(csv.body.results[0]).toMatchObject({ status: 'red', consecutiveBreaches: 3 });
    expect((await notes(w.manager.token)).some((n) => n.templateCode === 'kri.persistent_breach')).toBe(true);
    expect(csv.body.results[0].issue).toMatchObject({ created: true, issueNo: 'I-000001' });
    const issues = await t.http.get('/v1/issues?sourceType=kri').set(w.ten.auth(w.owner.token)).expect(200);
    expect(issues.body[0]).toMatchObject({ sourceId: kri, severity: 'high', status: 'open' });
    await t.http.post('/v1/indicator-values/csv').set(w.ten.auth(w.owner.token)).set('content-type', 'text/csv').send('wrong,header\nx').expect(400);
    const series = await t.http.get(`/v1/indicators/${kri}/values?from=2026-09-01`).set(w.ten.auth(w.owner.token)).expect(200);
    expect(series.body.map((v: { status: string }) => v.status)).toEqual(['amber', 'red', 'red']);
  });

  it('stops users outside the org scope from capturing or reading', async () => {
    await t.http.post(`/v1/indicators/${kri}/values`).set(w.ten.auth(w.hrOwner.token)).send({ periodEnd: '2026-12-31', value: 1 }).expect(404);
    const bulk = await t.http.post('/v1/indicator-values/bulk').set(w.ten.auth(w.hrOwner.token)).send({ values: [{ code: 'KRI-KYC-PEND', periodEnd: '2026-12-31', value: 1 }] }).expect(200);
    expect(bulk.body.rejected).toBe(1);
  });
});
