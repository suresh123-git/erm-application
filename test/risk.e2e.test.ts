import { SYSTEM_ROLES } from '../src/iam/permissions.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { activeRisk, approve, riskWorld, startApp, type RiskWorld, type TestApp } from './helpers.js';
import { env } from './env.js';

let t: TestApp;
let w: RiskWorld;

beforeAll(async () => {
  t = await startApp();
  w = await riskWorld(t, 'risk');
});
afterAll(() => t.close());

describe('tenant seed', () => {
  it('gives every tenant a taxonomy, a default profile, number ranges and risk roles', async () => {
    expect(w.cat.OPERATIONAL).toBeTruthy();
    expect(w.cat.OP_EXTERNAL_FRAUD).toBeTruthy();
    const profile = await t.http.get('/v1/scoring-profiles/active').set(w.ten.auth()).expect(200);
    expect(profile.body).toMatchObject({ code: 'DEFAULT', version: 1, status: 'active' });
    const ranges = await t.http.get('/v1/config/number-ranges').set(w.ten.auth()).expect(200);
    expect(ranges.body.map((r: { objectType: string }) => r.objectType)).toEqual(expect.arrayContaining(['RISK', 'ACTION']));
  });

  it('can be re-run safely after an upgrade', async () => {
    const before = await t.http.get('/v1/risk-categories').set(w.ten.auth()).expect(200);
    const res = await t.http.post(`/v1/platform/tenants/${w.ten.tenantId}/seed`).set('x-platform-key', env.platformKey).expect(200);
    expect(res.body.rolesSynced).toBe(SYSTEM_ROLES.length);
    const after = await t.http.get('/v1/risk-categories').set(w.ten.auth()).expect(200);
    expect(after.body).toHaveLength(before.body.length);
  });
});

describe('risk register', () => {
  let riskId: string;

  it('numbers new risks, starts them as drafts and warns about likely duplicates', async () => {
    const a = await t.http.post('/v1/risks').set(w.ten.auth(w.owner.token)).send({
      title: 'Vendor payment fraud through altered bank details',
      orgUnitId: w.fin, categoryId: w.cat.OP_EXTERNAL_FRAUD, ownerId: w.owner.id,
      drivers: [{ description: 'Manual change of supplier bank details' }], impacts: [{ description: 'Funds lost' }],
    }).expect(201);
    expect(a.body).toMatchObject({ riskNo: 'R-000001', status: 'draft', possibleDuplicates: [] });
    riskId = a.body.id;
    const b = await t.http.post('/v1/risks').set(w.ten.auth(w.owner.token)).send({
      title: 'Vendor payment fraud via altered bank details', orgUnitId: w.fin, categoryId: w.cat.OP_EXTERNAL_FRAUD, ownerId: w.owner.id,
    }).expect(201);
    expect(b.body.possibleDuplicates.map((d: { id: string }) => d.id)).toContain(riskId);
  });

  it('hides risks outside the user’s org scope', async () => {
    await t.http.get(`/v1/risks/${riskId}`).set(w.ten.auth(w.hrOwner.token)).expect(404);
    const hrList = await t.http.get('/v1/risks').set(w.ten.auth(w.hrOwner.token)).expect(200);
    expect(hrList.body.items).toHaveLength(0);
    const mgrList = await t.http.get('/v1/risks').set(w.ten.auth(w.manager.token)).expect(200);
    expect(mgrList.body.items.length).toBeGreaterThanOrEqual(2);
    await t.http.post('/v1/risks').set(w.ten.auth(w.owner.token)).send({ title: 'Payroll error', orgUnitId: w.hr, categoryId: w.cat.OP_EXECUTION, ownerId: w.owner.id }).expect(403);
  });

  it('filters by taxonomy branch, org subtree and text', async () => {
    const op = await t.http.get(`/v1/risks?categoryId=${w.cat.OPERATIONAL}`).set(w.ten.auth(w.manager.token)).expect(200);
    expect(op.body.items.length).toBeGreaterThanOrEqual(2);
    const strat = await t.http.get(`/v1/risks?categoryId=${w.cat.STRATEGIC}`).set(w.ten.auth(w.manager.token)).expect(200);
    expect(strat.body.items).toHaveLength(0);
    const text = await t.http.get('/v1/risks?q=bank%20details&sort=title&order=desc').set(w.ten.auth(w.manager.token)).expect(200);
    expect(text.body.items.length).toBe(2);
    const sub = await t.http.get(`/v1/risks?orgUnitId=${w.ten.rootOrgUnitId}&limit=1`).set(w.ten.auth(w.manager.token)).expect(200);
    expect(sub.body.items).toHaveLength(1);
    expect(sub.body.nextCursor).toBe('1');
  });

  it('updates with optimistic locking and records field-level history', async () => {
    const cur = await t.http.get(`/v1/risks/${riskId}`).set(w.ten.auth(w.owner.token)).expect(200);
    await t.http.patch(`/v1/risks/${riskId}`).set(w.ten.auth(w.owner.token)).set('if-match', String(cur.headers.etag)).send({ title: 'Supplier bank detail fraud' }).expect(200);
    await t.http.patch(`/v1/risks/${riskId}`).set(w.ten.auth(w.owner.token)).set('if-match', String(cur.headers.etag)).send({ title: 'x x x' }).expect(412);
    const agg = await t.http.get(`/v1/risks/${riskId}/aggregate`).set(w.ten.auth(w.owner.token)).expect(200);
    expect(agg.body.history.at(-1).items).toContainEqual({ fieldName: 'title', oldValue: 'Vendor payment fraud through altered bank details', newValue: 'Supplier bank detail fraud' });
    expect(agg.body.drivers).toHaveLength(1);
  });

  it('goes live only after a risk manager approves it, and never by the owner', async () => {
    await t.http.post(`/v1/risks/${riskId}/submit`).set(w.ten.auth(w.owner.token)).expect(200);
    expect((await t.http.get(`/v1/risks/${riskId}`).set(w.ten.auth(w.owner.token))).body.status).toBe('in_review');
    const own = await t.http.get('/v1/inbox').set(w.ten.auth(w.owner.token)).expect(200);
    expect(own.body.approvals).toHaveLength(0);
    const mine = (await t.http.get('/v1/inbox').set(w.ten.auth(w.manager.token)).expect(200)).body.approvals.find((a: { objectId: string }) => a.objectId === riskId);
    const title = (await t.http.get(`/v1/risks/${riskId}`).set(w.ten.auth(w.owner.token))).body.title;
    expect(mine).toMatchObject({ subjectRiskId: riskId, objectTitle: title });
    await approve(t, w, w.manager.token, riskId);
    expect((await t.http.get(`/v1/risks/${riskId}`).set(w.ten.auth(w.owner.token))).body.status).toBe('active');
  });

  it('validates custom fields on risks', async () => {
    await t.http.post('/v1/config/custom-fields').set(w.ten.auth()).send({ objectType: 'RISK', key: 'regulatory_ref', label: 'Regulatory reference', dataType: 'text', required: true }).expect(201);
    const bad = await t.http.post('/v1/risks').set(w.ten.auth(w.owner.token)).send({ title: 'Missing field risk', orgUnitId: w.fin, categoryId: w.cat.COMPLIANCE, ownerId: w.owner.id }).expect(400);
    expect(bad.body.errors[0].path).toBe('ext.regulatory_ref');
    await t.http.post('/v1/risks').set(w.ten.auth(w.owner.token)).send({ title: 'With field risk', orgUnitId: w.fin, categoryId: w.cat.COMPLIANCE, ownerId: w.owner.id, ext: { regulatory_ref: 'SEBI LODR Reg 21' } }).expect(201);
    const meta = await t.http.get('/v1/metadata/RISK').set(w.ten.auth()).expect(200);
    expect(meta.body.customFields[0].key).toBe('regulatory_ref');
    // Deactivate it again so the rest of the suite can create risks without it.
    const [field] = (await t.http.get('/v1/config/custom-fields').set(w.ten.auth())).body;
    await t.http.patch(`/v1/config/custom-fields/${field.id}`).set(w.ten.auth()).set('if-match', '"1"').send({ active: false }).expect(200);
  });

  it('bulk-updates what the user may change and reports the rest', async () => {
    const mine = await t.http.get('/v1/risks').set(w.ten.auth(w.owner.token)).expect(200);
    const ids = mine.body.items.map((r: { id: string }) => r.id);
    const hrRisk = await t.http.post('/v1/risks').set(w.ten.auth(w.hrOwner.token)).send({ title: 'Payroll processing error', orgUnitId: w.hr, categoryId: w.cat.OP_EXECUTION, ownerId: w.hrOwner.id }).expect(201);
    const res = await t.http.post('/v1/risks/bulk-update').set(w.ten.auth(w.owner.token)).send({ ids: [...ids, hrRisk.body.id], changes: { categoryId: w.cat.OP_EXECUTION } }).expect(200);
    expect(res.body.updated).toHaveLength(ids.length);
    expect(res.body.failed).toEqual([{ id: hrRisk.body.id, reason: 'not_found' }]);
  });

  it('retires an active risk only with the retire permission', async () => {
    const r = await activeRisk(t, w, 'Obsolete legacy system outage');
    await t.http.post(`/v1/risks/${r.id}/retire`).set(w.ten.auth(w.owner.token)).send({ reason: 'System decommissioned in 2026' }).expect(403);
    const res = await t.http.post(`/v1/risks/${r.id}/retire`).set(w.ten.auth(w.manager.token)).send({ reason: 'System decommissioned in 2026' }).expect(200);
    expect(res.body.status).toBe('retired');
  });
});

describe('taxonomy maintenance', () => {
  it('adds categories, driver and impact categories with units', async () => {
    const c = await t.http.post('/v1/risk-categories').set(w.ten.auth()).send({ code: 'OP_MODEL', name: 'Model risk', parentId: w.cat.OPERATIONAL }).expect(201);
    const tree = await t.http.get('/v1/risk-categories').set(w.ten.auth()).expect(200);
    expect(tree.body.find((x: { id: string }) => x.id === c.body.id)).toMatchObject({ depth: 1, path: ['OPERATIONAL', 'OP_MODEL'] });
    await t.http.post('/v1/impact-categories').set(w.ten.auth()).send({ code: 'CAPITAL', name: 'Capital impact', unit: 'currency' }).expect(201);
    await t.http.post('/v1/driver-categories').set(w.ten.auth()).send({ code: 'GEOPOLITICAL', name: 'Geopolitical' }).expect(201);
    await t.http.post('/v1/driver-categories').set(w.ten.auth(w.owner.token)).send({ code: 'NOPE', name: 'Nope' }).expect(403);
    const impacts = await t.http.get('/v1/impact-categories').set(w.ten.auth()).expect(200);
    expect(impacts.body).toContainEqual(expect.objectContaining({ code: 'CAPITAL', unit: 'currency' }));
  });
});

describe('templates and saved views', () => {
  it('distributes a central risk to several org units as drafts', async () => {
    const tpl = await t.http.post('/v1/risk-templates').set(w.ten.auth()).send({
      code: 'DATA_BREACH', title: 'Personal data breach', categoryId: w.cat.TECHNOLOGY, defaultDrivers: ['Phishing', 'Misconfigured storage'], defaultImpacts: ['DPDP penalty'],
    }).expect(201);
    const res = await t.http.post(`/v1/risk-templates/${tpl.body.id}/distribute`).set(w.ten.auth(w.manager.token)).send({
      targets: [{ orgUnitId: w.fin, ownerId: w.owner.id }, { orgUnitId: w.hr, ownerId: w.hrOwner.id }],
    }).expect(200);
    expect(res.body.created).toHaveLength(2);
    const agg = await t.http.get(`/v1/risks/${res.body.created[1].id}/aggregate`).set(w.ten.auth(w.hrOwner.token)).expect(200);
    expect(agg.body.risk).toMatchObject({ templateId: tpl.body.id, status: 'draft', ownerId: w.hrOwner.id });
    expect(agg.body.drivers).toHaveLength(2);
  });

  it('keeps private views private and shares shared ones', async () => {
    await t.http.post('/v1/saved-views').set(w.ten.auth(w.owner.token)).send({ name: 'My fraud risks', query: { categoryId: w.cat.OP_EXTERNAL_FRAUD } }).expect(201);
    await t.http.post('/v1/saved-views').set(w.ten.auth(w.owner.token)).send({ name: 'Team view', query: { status: 'active' }, shared: true }).expect(201);
    const other = await t.http.get('/v1/saved-views').set(w.ten.auth(w.hrOwner.token)).expect(200);
    expect(other.body.map((v: { name: string }) => v.name)).toEqual(['Team view']);
    await t.http.delete(`/v1/saved-views/${other.body[0].id}`).set(w.ten.auth(w.hrOwner.token)).expect(404);
  });
});
