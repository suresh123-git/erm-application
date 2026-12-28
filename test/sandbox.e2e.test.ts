import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Call, seedSandbox } from '../src/sandbox/sandbox.js';
import { env } from './env.js';
import { startApp, token, type TestApp } from './helpers.js';

let t: TestApp;
beforeAll(async () => {
  // The local stub model, so the sandbox seeds AI suggestions as it does for the UI suite.
  t = await startApp({ AI_PROVIDER: 'stub', KMS_DRIVER: 'stub' });
});
afterAll(() => t.close());

const call: Call = async (method, path, o = {}) => {
  let r = t.http[method.toLowerCase() as 'get'](path);
  if (o.token) r = r.set('authorization', `Bearer ${o.token}`);
  if (o.platformKey) r = r.set('x-platform-key', o.platformKey);
  if (o.ifMatch) r = r.set('if-match', o.ifMatch);
  if (o.file) {
    for (const [k, v] of Object.entries(o.file.fields)) r = r.field(k, v);
    r = r.attach('file', Buffer.from(o.file.content), { filename: o.file.name, contentType: o.file.type });
  }
  const res = o.body === undefined ? await r : await r.send(o.body as object);
  return { status: res.status, body: res.body, etag: res.headers.etag };
};

describe('sandbox tenant for the frontend team', () => {
  it('seeds every role with realistic data reachable through the API', async () => {
    const s = await seedSandbox(call, { platformKey: env.platformKey, devSecret: env.devSecret });
    expect(Object.keys(s.users)).toHaveLength(21);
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
    // F9: AI on with suggestions waiting, a regulatory change decided with an issue for the control
    // owner, emerging risks with AI-tagged signals, and a credit model assessment waiting for the CRO.
    expect((await t.http.get('/v1/ai/settings').set(await as('riskManager')).expect(200)).body).toMatchObject({ enabled: true, platform: { provider: 'stub' } });
    const pending = (await t.http.get('/v1/ai/suggestions?status=pending').set(await as('riskManager')).expect(200)).body as { kind: string }[];
    expect(new Set(pending.map((x) => x.kind))).toEqual(new Set(['risk_category', 'duplicate_risks', 'control_requirements', 'narrative', 'evidence_extraction', 'reg_summary', 'reg_impact', 'signal_tags']));
    const changes = (await t.http.get('/v1/reg-changes').set(await as('compliance')).expect(200)).body as { id: string; status: string }[];
    expect(changes.map((x) => x.status).sort()).toEqual(['impact', 'in_review', 'new']);
    const decided = (await t.http.get(`/v1/reg-changes/${changes.find((x) => x.status === 'impact')!.id}`).set(await as('compliance')).expect(200)).body;
    expect(decided.issues).toHaveLength(1);
    expect(((await t.http.get('/v1/emerging-risks').set(await as('riskManager')).expect(200)).body as unknown[]).length).toBe(3);
    const systems = (await t.http.get('/v1/ai-systems').set(await as('cro')).expect(200)).body as { name: string; latestAssessment: string | null }[];
    expect(systems.find((x) => x.name === 'Retail credit scoring model')!.latestAssessment).toBe('submitted');
    expect(systems).toHaveLength(3);
    // F10a: a program with a pending threshold escalation and a systemic vendor pattern; ESG with a
    // locked year and a current one in review; a verified customer key; a sandbox promotion waiting.
    const program = (await t.http.get('/v1/programs').set(await as('projectMgr')).expect(200)).body[0];
    const summary = (await t.http.get(`/v1/programs/${program.id}/risk-summary`).set(await as('projectMgr')).expect(200)).body;
    expect(summary.categories.filter((c: { systemic: boolean }) => c.systemic)).toHaveLength(1);
    const escalations = (await t.http.get('/v1/project-escalations').set(await as('riskManager')).expect(200)).body as { status: string; triggerKind: string }[];
    expect(escalations.map((e) => `${e.triggerKind}:${e.status}`).sort()).toEqual(['manual:accepted', 'threshold:pending']);
    const periods = (await t.http.get('/v1/esg/periods').set(await as('esgMgr')).expect(200)).body as { id: string; code: string; status: string }[];
    expect(periods.map((p) => `${p.code}:${p.status}`).sort()).toEqual(['FY2025-26:locked', 'FY2026-27:open']);
    const fy27 = periods.find((p) => p.code === 'FY2026-27')!.id;
    const values = (await t.http.get(`/v1/esg/values?periodId=${fy27}`).set(await as('esgMgr')).expect(200)).body as { status: string }[];
    expect(values.map((v) => v.status).sort()).toEqual(['approved', 'approved', 'approved', 'approved', 'approved', 'approved', 'approved', 'rejected', 'requested', 'submitted']);
    expect((await t.http.get('/v1/esg/reports/climate-risks').set(await as('riskManager')).expect(200)).body.risks).toHaveLength(2);
    expect((await t.http.get('/v1/encryption/keys').set(await as('admin2')).expect(200)).body.keys).toEqual([expect.objectContaining({ status: 'verified' })]);
    expect((await t.http.get('/v1/config/promotions?status=pending').set(await as('admin2')).expect(200)).body).toHaveLength(1);
    expect(s.sandboxCode).toBe(`${s.code}-sbx`);
  });
});
