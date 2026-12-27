import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Call, seedSandbox } from '../src/sandbox/sandbox.js';
import { env } from './env.js';
import { startApp, token, type TestApp } from './helpers.js';

let t: TestApp;
beforeAll(async () => {
  t = await startApp();
});
afterAll(() => t.close());

const call: Call = async (method, path, o = {}) => {
  let r = t.http[method.toLowerCase() as 'get'](path);
  if (o.token) r = r.set('authorization', `Bearer ${o.token}`);
  if (o.platformKey) r = r.set('x-platform-key', o.platformKey);
  if (o.ifMatch) r = r.set('if-match', o.ifMatch);
  const res = o.body === undefined ? await r : await r.send(o.body as object);
  return { status: res.status, body: res.body, etag: res.headers.etag };
};

describe('sandbox tenant for the frontend team', () => {
  it('seeds every role with realistic data reachable through the API', async () => {
    const s = await seedSandbox(call, { platformKey: env.platformKey, devSecret: env.devSecret });
    expect(Object.keys(s.users)).toHaveLength(18);
    expect(s.vendorInvite).toMatch(/^[\w-]{40,}$/);
    const as = async (k: string) => ({ authorization: `Bearer ${await token(s.tenantId, s.users[k]!.idpSubject)}` });
    const cro = await t.http.get('/v1/dashboards/cro').set(await as('cro')).expect(200);
    expect(cro.body.topRisks).toHaveLength(6);
    expect(cro.body.pendingRegulatoryClocks.length).toBeGreaterThanOrEqual(1);
    const heat = await t.http.get('/v1/reports/heatmap').set(await as('riskManager')).expect(200);
    expect(heat.body.total).toBe(6);
    const packs = await t.http.get('/v1/board-packs').set(await as('board')).expect(200);
    expect(packs.body).toEqual([expect.objectContaining({ status: 'released' })]);
    const issues = await t.http.get('/v1/issues').set(await as('finOwner')).expect(200);
    expect(issues.body).toEqual(expect.arrayContaining([expect.objectContaining({ title: 'Call-back check skipped for urgent requests', status: 'open' })]));
    // Third-party, continuity and cyber samples (F6).
    expect((await t.http.get('/v1/vendors/outsourcing-register').set(await as('tprm')).expect(200)).body).toHaveLength(2);
    expect((await t.http.get('/v1/vendor-assessments?status=sent').set(await as('tprm')).expect(200)).body).toEqual([expect.objectContaining({ vendorName: 'Paytrail Payments' })]);
    expect((await t.http.get('/v1/bcm/metrics').set(await as('bcm')).expect(200)).body).toMatchObject({ keyProcesses: 1, keyWithPlan: 1, keyMissedRtoLastExercise: 1 });
    const cyber = (await t.http.get('/v1/cyber/summary').set(await as('security')).expect(200)).body;
    expect(cyber.bySeverity[0]).toMatchObject({ severity: 'critical', open: 1, knownExploited: 1 });
    // Internal audit and policy samples (F7).
    const universe = (await t.http.get('/v1/audit-universe').set(await as('cae')).expect(200)).body as { name: string; priority: { due: boolean } }[];
    expect(universe).toHaveLength(5);
    expect(universe[0]).toMatchObject({ name: 'Vendor payments', priority: { due: true } });
    expect((await t.http.get('/v1/audit-plans').set(await as('cae')).expect(200)).body).toEqual([expect.objectContaining({ status: 'approved', version: 1 })]);
    expect((await t.http.get('/v1/audit-findings/awaiting-my-response').set(await as('finOwner')).expect(200)).body).toEqual([expect.objectContaining({ rating: 'high', engagementNo: 'AE-000001' })]);
    expect((await t.http.get('/v1/audit-access-grants').set(await as('cae')).expect(200)).body).toEqual([expect.objectContaining({ active: true, requests: expect.any(Number) })]);
    const policies = (await t.http.get('/v1/policies').set(await as('policyMgr')).expect(200)).body as { status: string }[];
    expect(policies.map((p) => p.status).sort()).toEqual(['active', 'active', 'active', 'draft']);
    expect((await t.http.get('/v1/policies').set(await as('employee')).expect(200)).body).toHaveLength(3);
    expect((await t.http.get('/v1/me/attestations').set(await as('employee')).expect(200)).body).toEqual([expect.objectContaining({ title: 'Annual policy confirmation' })]);
    // F8: loss scenarios (two approved by the CRO, one left in draft), a correlated portfolio,
    // a causal network with no loops, a bow-tie with gaps, saved reports and month-end snapshots
    const scenarios = (await t.http.get('/v1/quant/scenarios').set(await as('riskManager')).expect(200)).body as { status: string; lastMean: number | null }[];
    expect(scenarios.map((x) => x.status).sort()).toEqual(['approved', 'approved', 'draft']);
    expect(scenarios.every((x) => (x.lastMean ?? 0) > 0)).toBe(true);
    const [portfolio] = (await t.http.get('/v1/quant/portfolios').set(await as('riskManager')).expect(200)).body as { id: string }[];
    const pf = (await t.http.get(`/v1/quant/portfolios/${portfolio!.id}`).set(await as('auditor')).expect(200)).body;
    expect(pf.correlations).toHaveLength(2);
    expect(pf.lastRun.results.diversification.p99).toBeGreaterThan(0);
    const graph = (await t.http.get('/v1/risk-graph').set(await as('riskManager')).expect(200)).body;
    expect(graph.edges).toHaveLength(4);
    const fraud = (await t.http.get('/v1/risks?q=fraud&limit=1').set(await as('riskManager')).expect(200)).body.items[0];
    expect((await t.http.get(`/v1/risks/${fraud.id}/bowtie`).set(await as('riskManager')).expect(200)).body.gaps).toHaveLength(2);
    const fraudScenario = (await t.http.get(`/v1/quant/scenarios?riskId=${fraud.id}`).set(await as('riskManager')).expect(200)).body[0];
    const year = new Date().getFullYear();
    const back = (await t.http.post(`/v1/quant/scenarios/${fraudScenario.id}/backtest`).set(await as('riskManager')).send({ fromYear: year - 2, toYear: year }).expect(200)).body;
    expect(back.verdict).toBe('consistent');
    expect((await t.http.get('/v1/analytics/reports').set(await as('cro')).expect(200)).body).toHaveLength(2);
    expect((await t.http.get('/v1/analytics/reports').set(await as('riskManager')).expect(200)).body).toHaveLength(3);
    expect((await t.http.get('/v1/analytics/status').set(await as('riskManager')).expect(200)).body.snapshots).toHaveLength(3);
  });
});
