import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { activeRisk, approvedAssessment, assign, controlWorld, newControl, newUser, roleId, startApp, type ControlWorld, type TestApp } from './helpers.js';

let t: TestApp;
let w: ControlWorld;
let cro: { id: string; token: string };
const as = (u: { token: string }) => w.ten.auth(u.token);
let fraud: { id: string; riskNo: string };
let outage: { id: string; riskNo: string };
let breach: { id: string; riskNo: string };

beforeAll(async () => {
  t = await startApp();
  w = await controlWorld(t, 'b8');
  cro = await newUser(t, w.ten, w.ten.rootOrgUnitId, 'Cro');
  await assign(t, w.ten, cro.id, await roleId(t, w.ten, 'CRO'), w.ten.rootOrgUnitId);
  fraud = await activeRisk(t, w, 'Payment fraud through altered bank details');
  outage = await activeRisk(t, w, 'Core banking outage');
  breach = await activeRisk(t, w, 'Customer data breach');
});
afterAll(() => t.close());

const scen = (riskId: string, o: Record<string, unknown> = {}) => ({
  riskId, name: 'Annual fraud losses', currency: 'INR', frequency: { min: 1, mostLikely: 3, max: 6 },
  magnitude: { distribution: 'lognormal', p05: 200_000, p95: 8_000_000 }, rationale: 'Five years of loss data and two workshops with the payments team.', ownerId: w.owner.id, ...o,
});

describe('quantification (QNT-01..04)', () => {
  let sid: string;
  it('validates ranges, runs reproducibly and needs a different approver', async () => {
    await t.http.post('/v1/quant/scenarios').set(as(w.manager)).send(scen(fraud.id, { frequency: { min: 5, mostLikely: 3, max: 6 } })).expect(400);
    await t.http.post('/v1/quant/scenarios').set(as(w.owner)).send(scen(fraud.id)).expect(403);
    const s = await t.http.post('/v1/quant/scenarios').set(as(w.manager)).send(scen(fraud.id)).expect(201);
    sid = s.body.id;
    await t.http.post(`/v1/quant/scenarios/${sid}/approve`).set(as(cro)).expect(409); // never run
    const r1 = (await t.http.post(`/v1/quant/scenarios/${sid}/runs`).set(as(w.manager)).send({ iterations: 20_000, seed: 12345 }).expect(201)).body;
    const r2 = (await t.http.post(`/v1/quant/scenarios/${sid}/runs`).set(as(w.manager)).send({ iterations: 20_000, seed: 12345 }).expect(201)).body;
    expect(r1.summary).toEqual(r2.summary);
    expect(r1.inputsSha256).toBe(r2.inputsSha256);
    expect(r1.summary.percentiles.p99).toBeGreaterThan(r1.summary.percentiles.p50);
    expect(r1.summary.exceedance.length).toBeGreaterThan(10);
    expect((await t.http.post(`/v1/quant/runs/${r1.runId}/reproduce`).set(as(w.manager)).expect(200)).body.matches).toBe(true);
    await t.http.post(`/v1/quant/scenarios/${sid}/approve`).set(as(w.manager)).expect(403); // no approve right
    expect((await t.http.post(`/v1/quant/scenarios/${sid}/approve`).set(as(cro)).expect(200)).body.status).toBe('approved');
    // Changing the numbers needs approval again.
    const got = await t.http.get(`/v1/quant/scenarios/${sid}`).set(as(w.manager)).expect(200);
    const changed = await t.http.patch(`/v1/quant/scenarios/${sid}`).set(as(w.manager)).set('if-match', got.headers.etag!).send({ frequency: { min: 1, mostLikely: 2, max: 5 } }).expect(200);
    expect(changed.body.status).toBe('draft');
    expect((await t.http.get('/v1/quant/model').set(as(w.manager)).expect(200)).body.engineVersion).toMatch(/^qnt-/);
  });

  it('aggregates a portfolio with stated correlations and reports diversification', async () => {
    const s2 = (await t.http.post('/v1/quant/scenarios').set(as(w.manager)).send(scen(outage.id, { name: 'Outage losses', frequency: { min: 0.2, mostLikely: 0.5, max: 1 }, magnitude: { distribution: 'pert', min: 1_000_000, mostLikely: 5_000_000, max: 40_000_000 } })).expect(201)).body;
    const s3 = (await t.http.post('/v1/quant/scenarios').set(as(w.manager)).send(scen(breach.id, { name: 'Breach losses', frequency: { min: 0.1, mostLikely: 0.3, max: 0.8 } })).expect(201)).body;
    await t.http.post('/v1/quant/portfolios').set(as(w.manager)).send({ name: 'Bad', scenarioIds: [sid, s2.id, s3.id], correlations: [
      { a: sid, b: s2.id, rho: 0.95, rationale: 'x x x x' }, { a: s2.id, b: s3.id, rho: 0.95, rationale: 'x x x x' }, { a: sid, b: s3.id, rho: -0.95, rationale: 'x x x x' }] }).expect(400);
    await t.http.post('/v1/quant/portfolios').set(as(w.manager)).send({ name: 'Mixed', scenarioIds: [sid, (await t.http.post('/v1/quant/scenarios').set(as(w.manager)).send(scen(breach.id, { currency: 'USD' })).expect(201)).body.id] }).expect(400);
    const p = (await t.http.post('/v1/quant/portfolios').set(as(w.manager)).send({ name: 'Operational risk portfolio', scenarioIds: [sid, s2.id, s3.id], correlations: [{ a: s2.id, b: s3.id, rho: 0.5, rationale: 'Outages and breaches share causes in the same IT estate.' }] }).expect(201)).body;
    const run = (await t.http.post(`/v1/quant/portfolios/${p.id}/runs`).set(as(w.manager)).send({ iterations: 20_000, seed: 7 }).expect(201)).body;
    expect(run.standalone).toHaveLength(3);
    const sumMean = run.standalone.reduce((a: number, s: { mean: number }) => a + s.mean, 0);
    expect(Math.abs(run.summary.mean - sumMean) / sumMean).toBeLessThan(0.1);
    expect(run.diversification.p99).toBeGreaterThan(0);
    expect(run.assumptions.unlistedPairs).toBe('independent');
  });

  it('back-tests against booked losses with Kupiec, and says when data are thin', async () => {
    // Losses linked to the fraud risk: modest in most years, one extreme year.
    const yearsLoss: Record<number, number> = { 2021: 900_000, 2022: 1_500_000, 2023: 0, 2024: 2_000_000, 2025: 400_000_000 };
    let n = 0;
    for (const [year, amount] of Object.entries(yearsLoss)) {
      if (!amount) continue;
      const iid = randomUUID();
      await t.owner.query(
        `INSERT INTO incident (tenant_id, id, incident_no, title, detected_at, aware_at, occurred_at, reported_by, org_unit_id) VALUES ($1, $2, $3, 'Fraud case', $4, $4, $4, $5, $6)`,
        [w.ten.tenantId, iid, `INC-T${n++}`, `${year}-06-15T00:00:00Z`, w.owner.id, w.fin],
      );
      await t.owner.query("INSERT INTO incident_link (tenant_id, incident_id, linked_type, linked_id, link_role) VALUES ($1, $2, 'risk', $3, 'realised')", [w.ten.tenantId, iid, fraud.id]);
      await t.owner.query("INSERT INTO loss_entry (tenant_id, id, incident_id, entry_type, amount, currency, booked_on, created_by) VALUES ($1, $2, $3, 'gross_loss', $4, 'INR', $5, $6)", [w.ten.tenantId, randomUUID(), iid, amount, `${year}-07-01`, w.owner.id]);
    }
    const bt = (await t.http.post(`/v1/quant/scenarios/${sid}/backtest`).set(as(w.manager)).send({ fromYear: 2021, toYear: 2025, confidence: 0.95 }).expect(200)).body;
    expect(bt.years).toHaveLength(5);
    expect(bt.years.find((y: { year: number }) => y.year === 2025).exceeds).toBe(true);
    expect(bt.exceedances).toBe(1);
    expect(bt.caveat).toMatch(/Fewer than 10 years/);
    expect(bt.observedEventsPerYear).toBe(0.8);
    expect(bt.frequencyCheck).toBe('below_range');
    expect(['consistent', 'underestimates']).toContain(bt.verdict);
  });
});

describe('risk graph, bow-tie and concentration (COR-01..03)', () => {
  it('records relations, refuses causal loops and normalises correlation', async () => {
    await t.http.put('/v1/risk-relations').set(as(w.manager)).send({ fromRiskId: outage.id, toRiskId: fraud.id, kind: 'causes', strength: 'strong' }).expect(200);
    await t.http.put('/v1/risk-relations').set(as(w.manager)).send({ fromRiskId: fraud.id, toRiskId: breach.id, kind: 'causes' }).expect(200);
    const loop = await t.http.put('/v1/risk-relations').set(as(w.manager)).send({ fromRiskId: breach.id, toRiskId: outage.id, kind: 'causes' }).expect(409);
    expect(loop.body.code).toBe('causal_loop');
    await t.http.put('/v1/risk-relations').set(as(w.manager)).send({ fromRiskId: breach.id, toRiskId: outage.id, kind: 'amplifies' }).expect(200);
    await t.http.put('/v1/risk-relations').set(as(w.manager)).send({ fromRiskId: breach.id, toRiskId: fraud.id, kind: 'correlates' }).expect(200);
    await t.http.put('/v1/risk-relations').set(as(w.manager)).send({ fromRiskId: fraud.id, toRiskId: fraud.id, kind: 'causes' }).expect(400);
    const g = (await t.http.get(`/v1/risks/${fraud.id}/graph?depth=1`).set(as(w.manager)).expect(200)).body;
    expect(g.nodes).toHaveLength(3);
    expect(g.edges.filter((e: { kind: string }) => e.kind === 'correlates')).toHaveLength(1);
    expect(g.nodes.find((n: { id: string }) => n.id === outage.id).influence).toBe(3);
    // The HR risk owner sees none of these Finance risks.
    await t.http.get(`/v1/risks/${fraud.id}/graph`).set(as(w.hrOwner)).expect(404);
    const corr = (await t.http.get('/v1/risk-graph/correlations').set(as(w.manager)).expect(200)).body;
    expect(corr).toHaveLength(1);
  });

  it('builds a bow-tie with barriers, upstream and downstream risks, and gaps', async () => {
    await approvedAssessment(t, w, fraud.id, 'residual', 4, 4);
    const c1 = await newControl(t, w, 'Call-back on bank detail changes');
    const c2 = await newControl(t, w, 'Daily payment reconciliation');
    for (const c of [c1, c2]) await t.http.put(`/v1/risks/${fraud.id}/controls/${c.id}`).set(as(w.manager)).send({ designRating: 'effective', rationale: 'Designed well' }).expect(200);
    const unlinked = await newControl(t, w, 'Unrelated control');
    await t.http.post(`/v1/risks/${fraud.id}/bowtie/items`).set(as(w.manager)).send({ side: 'cause', title: 'Spoofed supplier email', controlIds: [unlinked.id] }).expect(400);
    await t.http.post(`/v1/risks/${fraud.id}/bowtie/items`).set(as(w.manager)).send({ side: 'cause', title: 'Spoofed supplier email', controlIds: [c1.id] }).expect(201);
    await t.http.post(`/v1/risks/${fraud.id}/bowtie/items`).set(as(w.manager)).send({ side: 'cause', title: 'Insider changes details' }).expect(201);
    const b = (await t.http.post(`/v1/risks/${fraud.id}/bowtie/items`).set(as(w.manager)).send({ side: 'consequence', title: 'Funds lost to fraudster', controlIds: [c2.id] }).expect(201)).body;
    expect(b.causes).toHaveLength(2);
    expect(b.causes.find((c: { title: string }) => c.title === 'Spoofed supplier email').barriers[0].controlNo).toBe(c1.controlNo);
    expect(b.gaps).toEqual([expect.objectContaining({ title: 'Insider changes details', gap: 'no_barrier' })]);
    expect(b.upstreamRisks.map((r: { id: string }) => r.id)).toEqual([outage.id]);
    expect(b.downstreamRisks.map((r: { id: string }) => r.id)).toEqual([breach.id]);
    expect(b.unplacedControls).toHaveLength(0);
  });

  it('finds controls, vendors and assets that many risks depend on', async () => {
    const shared = await newControl(t, w, 'Privileged access review');
    for (const r of [fraud, outage, breach]) await t.http.put(`/v1/risks/${r.id}/controls/${shared.id}`).set(as(w.manager)).send({ designRating: 'partially_effective', rationale: 'Quarterly only' }).expect(200);
    const c = (await t.http.get('/v1/risk-graph/concentration').set(as(w.manager)).expect(200)).body;
    expect(c.controls.items[0]).toMatchObject({ id: shared.id, risks: 3 });
    expect(c.controls.hhi).toBeGreaterThan(0);
    expect(c.controls.items[0].share).toBeCloseTo(60, 0); // 3 of 5 risk-control links
  });
});
