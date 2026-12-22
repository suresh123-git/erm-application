import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { compile } from '../src/analytics/analytics.service.js';
import { DATASETS } from '../src/analytics/datasets.js';
import { activeRisk, approvedAssessment, assign, newUser, riskWorld, roleId, startApp, type RiskWorld, type TestApp } from './helpers.js';

let t: TestApp;
let w: RiskWorld;
let designer: { id: string; token: string };
const as = (u: { token: string }) => w.ten.auth(u.token);
const q = (body: Record<string, unknown>, u = w.manager) => t.http.post('/v1/analytics/query').set(as(u)).send(body);

beforeAll(async () => {
  t = await startApp();
  w = await riskWorld(t, 'dwh');
  designer = await newUser(t, w.ten, w.ten.rootOrgUnitId, 'Designer');
  await assign(t, w.ten, designer.id, await roleId(t, w.ten, 'CRO'), w.ten.rootOrgUnitId);
  const r1 = await activeRisk(t, w, 'Vendor payment fraud');
  await approvedAssessment(t, w, r1.id, 'residual', 4, 5);
  await activeRisk(t, w, 'Late regulatory filings');
  // An HR risk the Finance owner must not see in reports.
  const hr = await t.http.post('/v1/risks').set(as(w.hrOwner)).send({ title: 'Key person dependency in payroll', orgUnitId: w.hr, categoryId: w.cat.OP_EXECUTION, ownerId: w.hrOwner.id }).expect(201);
  expect(hr.body.id).toBeTruthy();
});
afterAll(() => t.close());

describe('analytics store fed from the change log (DWH-01)', () => {
  it('catches up from the cursor and reports its lag', async () => {
    const before = (await t.http.get('/v1/analytics/status').set(as(w.manager)).expect(200)).body;
    expect(before.lag).toBeGreaterThan(0);
    const s = (await t.http.post('/v1/analytics/sync').set(as(designer)).expect(200)).body;
    expect(s.refreshed.risks).toBe(3);
    const after = (await t.http.get('/v1/analytics/status').set(as(w.manager)).expect(200)).body;
    expect(after.lag).toBe(0);
    expect(after.datasets.find((d: { dataset: string }) => d.dataset === 'risks').rows).toBe(3);
    // Nothing new: a second sync does nothing.
    expect((await t.http.post('/v1/analytics/sync').set(as(designer)).expect(200)).body.changes).toBe(0);
  });

  it('refreshes only what changed', async () => {
    await t.http.post('/v1/risks').set(as(w.owner)).send({ title: 'Duplicate invoice payments', orgUnitId: w.fin, categoryId: w.cat.OP_EXECUTION, ownerId: w.owner.id }).expect(201);
    const s = (await t.http.post('/v1/analytics/sync').set(as(designer)).expect(200)).body;
    expect(s.refreshed).toEqual({ risks: 1 });
  });
});

describe('report query engine (DWH-02)', () => {
  it('groups, measures and filters, limited to what the caller may see', async () => {
    const all = (await q({ dataset: 'risks', groupBy: ['org_unit', 'status'], measures: [{ fn: 'count' }] }).expect(200)).body;
    expect(all.rows).toEqual(expect.arrayContaining([{ orgUnit: 'FIN', status: 'active', count: 2 }, { orgUnit: 'HR', status: 'draft', count: 1 }]));
    const finOnly = (await q({ dataset: 'risks', groupBy: ['org_unit'] }, w.owner).expect(200)).body;
    expect(finOnly.rows).toEqual([{ orgUnit: 'FIN', count: 3 }]);
    const scored = (await q({ dataset: 'risks', columns: ['risk_no', 'title', 'residual_score'], filters: [{ field: 'residual_score', op: 'gte', value: 1 }], orderBy: [{ field: 'residual_score', dir: 'desc' }] }).expect(200)).body;
    expect(scored.rows).toHaveLength(1);
    expect(scored.rows[0].title).toBe('Vendor payment fraud');
    const text = (await q({ dataset: 'risks', columns: ['title'], filters: [{ field: 'title', op: 'contains', value: 'PAY' }, { field: 'status', op: 'in', value: ['active', 'draft'] }] }).expect(200)).body;
    expect(text.rows.map((r: { title: string }) => r.title).sort()).toEqual(['Duplicate invoice payments', 'Key person dependency in payroll', 'Vendor payment fraud']);
  });

  it('refuses unknown fields, bad measures and sorts on missing columns, and cannot be injected', async () => {
    expect((await q({ dataset: 'risks', columns: ['title; drop table risk'] }).expect(400)).body.status).toBe(400);
    await q({ dataset: 'risks', columns: ['password'] }).expect(400);
    await q({ dataset: 'risks', measures: [{ fn: 'sum', field: 'title' }] }).expect(400);
    await q({ dataset: 'risks', columns: ['title'], orderBy: [{ field: 'status' }] }).expect(400);
    const evil = (await q({ dataset: 'risks', columns: ['title'], filters: [{ field: 'title', op: 'eq', value: "x' OR '1'='1" }] }).expect(200)).body;
    expect(evil.rows).toHaveLength(0);
    const c = compile(DATASETS.risks!, { columns: ['title'], filters: [{ field: 'title', op: 'eq', value: "'; DROP" }], groupBy: [], measures: [], orderBy: [], limit: 10 }, 'an_object', 3);
    expect(c.where).not.toContain('DROP');
    expect(c.params).toEqual(["'; DROP"]);
    await q({ dataset: 'vendors', columns: ['name'] }, w.owner).expect(403); // no vendor rights
  });

  it('saves definitions, checks them at save time, and runs them as the viewer', async () => {
    await t.http.post('/v1/analytics/reports').set(as(designer)).send({ name: 'Broken', definition: { dataset: 'risks', columns: ['nope'] } }).expect(400);
    await t.http.post('/v1/analytics/reports').set(as(w.owner)).send({ name: 'Mine', definition: { dataset: 'risks' } }).expect(403);
    const r = (await t.http.post('/v1/analytics/reports').set(as(designer)).send({ name: 'Risks by unit', shared: true, definition: { dataset: 'risks', groupBy: ['org_unit'] } }).expect(201)).body;
    const asDesigner = (await t.http.post(`/v1/analytics/reports/${r.id}/run`).set(as(designer)).expect(200)).body;
    const asOwner = (await t.http.post(`/v1/analytics/reports/${r.id}/run`).set(as(w.owner)).expect(200)).body;
    expect(asDesigner.rows).toHaveLength(2);
    expect(asOwner.rows).toEqual([{ orgUnit: 'FIN', count: 3 }]);
    const got = await t.http.get(`/v1/analytics/reports/${r.id}`).set(as(w.owner)).expect(200);
    await t.http.patch(`/v1/analytics/reports/${r.id}`).set(as(w.owner)).set('if-match', got.headers.etag!).send({ name: 'Hijacked' }).expect(403);
    const priv = (await t.http.post('/v1/analytics/reports').set(as(designer)).send({ name: 'Private', definition: { dataset: 'issues' } }).expect(201)).body;
    await t.http.get(`/v1/analytics/reports/${priv.id}`).set(as(w.owner)).expect(404);
  });
});

describe('cross-period trends (DWH-03)', () => {
  it('compares snapshots period by period', async () => {
    await t.http.post('/v1/analytics/snapshots').set(as(designer)).send({ period: '2026-10-31' }).expect(200);
    await t.http.post('/v1/risks').set(as(w.owner)).send({ title: 'Cash shortage at branches', orgUnitId: w.fin, categoryId: w.cat.OP_EXECUTION, ownerId: w.owner.id }).expect(201);
    await t.http.post('/v1/analytics/snapshots').set(as(designer)).send({ period: '2026-11-30' }).expect(200);
    const tr = (await t.http.post('/v1/analytics/trends').set(as(w.manager)).send({ dataset: 'risks', groupBy: 'org_unit', from: '2026-10-01', to: '2026-12-31' }).expect(200)).body;
    expect(tr.periods).toEqual(['2026-10-31', '2026-11-30']);
    const fin = tr.series.find((s: { key: string }) => s.key === 'FIN');
    expect(fin.points).toEqual([{ period: '2026-10-31', value: 3, change: null, changePct: null }, { period: '2026-11-30', value: 4, change: 1, changePct: 33.3 }]);
    const own = (await t.http.post('/v1/analytics/trends').set(as(w.owner)).send({ dataset: 'risks', from: '2026-10-01', to: '2026-12-31' }).expect(200)).body;
    expect(own.series[0].points.map((p: { value: number }) => p.value)).toEqual([3, 4]);
    await t.http.post('/v1/analytics/snapshots').set(as(w.owner)).send({}).expect(403);
  });
});
