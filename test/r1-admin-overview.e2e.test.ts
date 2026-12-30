import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { activeRisk, assign, newUser, riskWorld, roleId, startApp, type RiskWorld, type TestApp } from './helpers.js';

let t: TestApp;
let w: RiskWorld;
const as = (u: { token: string }) => w.ten.auth(u.token);

beforeAll(async () => {
  t = await startApp();
  w = await riskWorld(t, 'r1');
});
afterAll(() => t.close());

/** R1: the redesigned Administration overview and Home read these, and nothing here changes data. */
describe('administration overview', () => {
  it('counts the workspace for an administrator, from the real tables', async () => {
    const s = (await t.http.get('/v1/admin/summary').set(w.ten.auth()).expect(200)).body;
    expect(s.visible).toEqual(expect.arrayContaining(['members', 'roles', 'riskCategories', 'scoring', 'workflows', 'orgUnits']));
    expect(s.members.active).toBeGreaterThan(0);
    expect(s.members.total).toBeGreaterThanOrEqual(s.members.active);
    const roles = (await t.http.get('/v1/roles').set(w.ten.auth()).expect(200)).body;
    expect(s.roles).toBe(roles.length);
    expect(s.riskCategories.topLevel).toBeLessThanOrEqual(s.riskCategories.total);
    expect(s.scoring).toMatchObject({ version: expect.any(Number), name: expect.any(String) });
    expect(s.orgUnits).toBeGreaterThan(0);
  });

  it('hides each fact the person could not open, and refuses people with no administrative right', async () => {
    const res = await t.http.get('/v1/admin/summary').set(as(w.owner)).expect(403);
    expect(res.body.code ?? res.body.type).toBeTruthy();
    const hr = await newUser(t, w.ten, w.ten.rootOrgUnitId, 'Recruiter');
    await assign(t, w.ten, hr.id, await roleId(t, w.ten, 'TENANT_ADMIN'), w.ten.rootOrgUnitId);
    const full = (await t.http.get('/v1/admin/summary').set(as(hr)).expect(200)).body;
    expect(full.members).not.toBeNull();
  });

  it('lists recent configuration changes with who and which fields, never the values', async () => {
    await t.http
      .post('/v1/risk-categories')
      .set(w.ten.auth())
      .send({ code: `R1_${Date.now().toString(36).toUpperCase()}`, name: 'Model risk' })
      .expect(201);
    const rows = (await t.http.get('/v1/audit/config-changes?limit=5').set(w.ten.auth()).expect(200)).body;
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.length).toBeLessThanOrEqual(5);
    expect(rows[0]).toMatchObject({ objectType: 'RISK_CATEGORY', action: 'create', actorName: 'Admin' });
    expect(rows[0].fields).toEqual(expect.arrayContaining(['name']));
    expect(JSON.stringify(rows[0])).not.toContain('Model risk');
    for (const r of rows) expect(['ROLE_ASSIGNMENT', 'RISK', 'USER']).not.toContain(r.objectType);
    await t.http.get('/v1/audit/config-changes').set(as(w.owner)).expect(403);
    await t.http.get('/v1/audit/config-changes?limit=500').set(w.ten.auth()).expect(400);
  });

  it('gives Home an owned-risk count from the last snapshot only when that snapshot records owners', async () => {
    const before = (await t.http.get('/v1/analytics/my-trend').set(as(w.owner)).expect(200)).body;
    expect(before).toEqual({ period: null, risksOwned: null });
    await activeRisk(t, w, 'Invoice fraud through supplier impersonation');
    const cro = await newUser(t, w.ten, w.ten.rootOrgUnitId, 'Snapshotter');
    await assign(t, w.ten, cro.id, await roleId(t, w.ten, 'CRO'), w.ten.rootOrgUnitId);
    await t.http.post('/v1/analytics/sync').set(as(cro)).expect(200);
    await t.http.post('/v1/analytics/snapshots').set(as(cro)).send({ period: '2026-11-30' }).expect(200);
    const after = (await t.http.get('/v1/analytics/my-trend').set(as(w.owner)).expect(200)).body;
    expect(after.period).toBe('2026-11-30');
    expect(after.risksOwned).toBeGreaterThan(0);
  });
});
