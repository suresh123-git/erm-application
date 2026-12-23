import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DEFAULT_PROFILE } from '../src/risk/scoring.js';
import { activeRisk, approve, approvedAssessment, riskWorld, startApp, type RiskWorld, type TestApp } from './helpers.js';

let t: TestApp;
let w: RiskWorld;
let risk: { id: string; riskNo: string };

beforeAll(async () => {
  t = await startApp();
  w = await riskWorld(t, 'asm');
  risk = await activeRisk(t, w, 'Core banking batch failure');
});
afterAll(() => t.close());

describe('assessments', () => {
  it('scores drafts as ratings arrive and refuses to submit an incomplete one', async () => {
    const a = await t.http.post(`/v1/risks/${risk.id}/assessments`).set(w.ten.auth(w.owner.token)).send({ kind: 'inherent', ratings: { likelihood: { level: 4 } } }).expect(201);
    expect(a.body.computedScore).toBeNull();
    await t.http.post(`/v1/assessments/${a.body.id}/submit`).set(w.ten.auth(w.owner.token)).expect(400);
    await t.http.post(`/v1/risks/${risk.id}/assessments`).set(w.ten.auth(w.owner.token)).send({ kind: 'inherent' }).expect(409);
    const u = await t.http.patch(`/v1/assessments/${a.body.id}`).set(w.ten.auth(w.owner.token)).set('if-match', '"1"').send({ ratings: { likelihood: { level: 4 }, impact: { level: 4 } } }).expect(200);
    expect(u.body).toMatchObject({ computedScore: '16', computedBand: 'HIGH', finalBand: 'HIGH' });
  });

  it('requires a reason for an override and keeps the computed result beside it', async () => {
    const [a] = (await t.http.get(`/v1/risks/${risk.id}/assessments`).set(w.ten.auth(w.owner.token))).body;
    const cur = await t.http.get(`/v1/assessments/${a.id}`).set(w.ten.auth(w.owner.token));
    await t.http.patch(`/v1/assessments/${a.id}`).set(w.ten.auth(w.owner.token)).set('if-match', String(cur.headers.etag)).send({ overrideBand: 'CRITICAL' }).expect(400);
    const ok = await t.http.patch(`/v1/assessments/${a.id}`).set(w.ten.auth(w.owner.token)).set('if-match', String(cur.headers.etag))
      .send({ overrideBand: 'CRITICAL', overrideReason: 'Regulator flagged this process in last inspection', exposure: 2500000, currency: 'INR' }).expect(200);
    expect(ok.body).toMatchObject({ computedBand: 'HIGH', overrideBand: 'CRITICAL', finalBand: 'CRITICAL', finalScore: '16' });
  });

  it('posts the score to the ledger only on approval, and escalates by band', async () => {
    const [a] = (await t.http.get(`/v1/risks/${risk.id}/assessments`).set(w.ten.auth(w.owner.token))).body;
    await t.http.post(`/v1/assessments/${a.id}/submit`).set(w.ten.auth(w.owner.token)).expect(200);
    let agg = await t.http.get(`/v1/risks/${risk.id}/aggregate`).set(w.ten.auth(w.owner.token)).expect(200);
    expect(agg.body.currentScores).toHaveLength(0);
    await approve(t, w, w.manager.token, a.id);
    agg = await t.http.get(`/v1/risks/${risk.id}/aggregate`).set(w.ten.auth(w.owner.token)).expect(200);
    expect(agg.body.currentScores).toEqual([expect.objectContaining({ scoreType: 'inherent', score: '16', bandCode: 'CRITICAL', exposure: '2500000', currency: 'INR' })]);
    const notes = await t.http.get('/v1/notifications').set(w.ten.auth(w.manager.token)).expect(200);
    expect(notes.body.items.some((n: { templateCode: string }) => n.templateCode === 'risk.band_escalation')).toBe(true);
  });

  it('shows current scores in the register and heatmap', async () => {
    await approvedAssessment(t, w, risk.id, 'residual', 2, 3);
    const list = await t.http.get('/v1/risks?band=MEDIUM').set(w.ten.auth(w.manager.token)).expect(200);
    expect(list.body.items[0]).toMatchObject({ id: risk.id, inherentBand: 'CRITICAL', residualBand: 'MEDIUM', residualScore: '6' });
    const heat = await t.http.get('/v1/reports/risk-heatmap').set(w.ten.auth(w.manager.token)).expect(200);
    expect(heat.body).toContainEqual(expect.objectContaining({ id: risk.id, scoreType: 'residual', likelihood: 2, impact: 3 }));
  });
});

describe('risk appetite', () => {
  let breachRisk: { id: string };

  it('needs a second person to approve a statement', async () => {
    const a = await t.http.post('/v1/appetite').set(w.ten.auth(w.manager.token)).send({ orgUnitId: w.fin, statement: 'Finance accepts at most medium residual operational risk', toleranceScore: 9 }).expect(201);
    const self = await t.http.post(`/v1/appetite/${a.body.id}/approve`).set(w.ten.auth(w.manager.token)).expect(403);
    expect(self.body.detail).toMatch(/Segregation of duties/);
    await t.http.post(`/v1/appetite/${a.body.id}/approve`).set(w.ten.auth()).expect(200);
  });

  it('opens a breach when an approved residual score exceeds tolerance and resolves it when it falls back', async () => {
    breachRisk = await activeRisk(t, w, 'Treasury limit breach');
    await approvedAssessment(t, w, breachRisk.id, 'residual', 4, 4);
    let open = await t.http.get('/v1/appetite/breaches').set(w.ten.auth(w.manager.token)).expect(200);
    expect(open.body).toContainEqual(expect.objectContaining({ riskId: breachRisk.id, score: '16', bandCode: 'HIGH' }));
    const notes = await t.http.get('/v1/notifications').set(w.ten.auth(w.owner.token)).expect(200);
    expect(notes.body.items.some((n: { templateCode: string }) => n.templateCode === 'appetite.breach')).toBe(true);
    const status = await t.http.get('/v1/appetite/status').set(w.ten.auth(w.manager.token)).expect(200);
    expect(status.body[0]).toMatchObject({ openBreaches: '1', worstResidual: '16' });

    await approvedAssessment(t, w, breachRisk.id, 'residual', 2, 2);
    open = await t.http.get('/v1/appetite/breaches').set(w.ten.auth(w.manager.token)).expect(200);
    expect(open.body.map((b: { riskId: string }) => b.riskId)).not.toContain(breachRisk.id);
  });

  it('prefers a category-specific statement for the same org unit', async () => {
    const a = await t.http.post('/v1/appetite').set(w.ten.auth(w.manager.token)).send({ orgUnitId: w.fin, categoryId: w.cat.OPERATIONAL, statement: 'Operational risk in Finance must stay low', toleranceScore: 4 }).expect(201);
    await t.http.post(`/v1/appetite/${a.body.id}/approve`).set(w.ten.auth()).expect(200);
    await approvedAssessment(t, w, breachRisk.id, 'residual', 2, 3);
    const open = await t.http.get('/v1/appetite/breaches').set(w.ten.auth(w.manager.token)).expect(200);
    expect(open.body).toContainEqual(expect.objectContaining({ riskId: breachRisk.id, appetiteId: a.body.id, score: '6' }));
  });
});

describe('scoring profiles', () => {
  it('validates, previews, versions and activates profiles while old assessments keep their version', async () => {
    const bad = await t.http.post('/v1/scoring-profiles').set(w.ten.auth()).send({ code: 'DEFAULT', name: 'Broken', definition: { ...DEFAULT_PROFILE, bands: DEFAULT_PROFILE.bands.slice(0, 2) } }).expect(400);
    expect(bad.body.code).toBe('invalid_profile');
    const matrix = {
      ...DEFAULT_PROFILE,
      method: 'matrix',
      matrix: [[1, 2, 3, 4, 5], [2, 4, 6, 8, 10], [3, 6, 9, 12, 15], [4, 8, 12, 16, 20], [6, 10, 15, 20, 25]],
    };
    const pv = await t.http.post('/v1/scoring-profiles/preview').set(w.ten.auth()).send({ definition: matrix, ratings: { likelihood: 5, impact: 1 } }).expect(200);
    expect(pv.body).toMatchObject({ score: 6, band: { code: 'MEDIUM' } });
    const draft = await t.http.post('/v1/scoring-profiles').set(w.ten.auth()).send({ code: 'DEFAULT', name: 'Matrix v2', definition: matrix }).expect(201);
    expect(draft.body).toMatchObject({ version: 2, status: 'draft' });
    const oldActive = (await t.http.get('/v1/scoring-profiles/active').set(w.ten.auth())).body.id;
    await t.http.post(`/v1/scoring-profiles/${draft.body.id}/activate`).set(w.ten.auth()).expect(200);
    await t.http.patch(`/v1/scoring-profiles/${draft.body.id}`).set(w.ten.auth()).send({ name: 'x' }).expect(409);

    const r = await activeRisk(t, w, 'Matrix scored risk');
    const a = await approvedAssessment(t, w, r.id, 'inherent', 5, 1);
    expect(a).toMatchObject({ finalScore: '6', finalBand: 'MEDIUM' });
    const old = (await t.http.get(`/v1/risks/${risk.id}/assessments`).set(w.ten.auth(w.owner.token))).body;
    expect(old.every((x: { profileId: string }) => x.profileId === oldActive)).toBe(true);
  });
});

describe('assessment campaigns', () => {
  it('creates a draft assessment for every active risk in scope and tracks progress', async () => {
    const c = await t.http.post('/v1/assessment-campaigns').set(w.ten.auth(w.manager.token)).send({ name: 'Q4 2026 RCSA', kind: 'target', scopeOrgId: w.ten.rootOrgUnitId, dueDate: '2027-01-15' }).expect(201);
    const res = await t.http.post(`/v1/assessment-campaigns/${c.body.id}/launch`).set(w.ten.auth(w.manager.token)).expect(200);
    expect(res.body.launched).toBeGreaterThanOrEqual(3);
    await t.http.post(`/v1/assessment-campaigns/${c.body.id}/launch`).set(w.ten.auth(w.manager.token)).expect(409);
    const mine = await t.http.get('/v1/assessments/mine').set(w.ten.auth(w.owner.token)).expect(200);
    expect(mine.body.filter((x: { campaignId: string }) => x.campaignId === c.body.id)).toHaveLength(res.body.launched);
    const prog = await t.http.get(`/v1/assessment-campaigns/${c.body.id}`).set(w.ten.auth(w.manager.token)).expect(200);
    const list = await t.http.get('/v1/assessment-campaigns').set(w.ten.auth(w.manager.token)).expect(200);
    const row = list.body.find((x: { id: string }) => x.id === c.body.id);
    expect(row.status).toBe('launched');
    expect(row.total).toBeGreaterThan(0);
    expect(row.done).toBe(0);
    expect(prog.body.progress).toEqual([{ status: 'draft', count: res.body.launched, overdue: 0 }]);
    await t.http.post('/v1/assessment-campaigns').set(w.ten.auth(w.owner.token)).send({ name: 'Not allowed', scopeOrgId: w.fin, dueDate: '2027-01-15' }).expect(403);
  });
});
