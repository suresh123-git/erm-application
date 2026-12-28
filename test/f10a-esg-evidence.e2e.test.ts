import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { assign, newTenant, newUser, roleId, startApp, type TestApp, type TestTenant } from './helpers.js';

let t: TestApp;
beforeAll(async () => {
  t = await startApp();
});
afterAll(() => t.close());

/** F10a additions: evidence on ESG figures, names on a single figure, and the tenant kind on /v1/me. */
describe('ESG evidence and value detail (F10a)', () => {
  let ten: TestTenant;
  let lead: { id: string; token: string };
  let plant: { id: string; token: string };
  let outsider: { id: string; token: string };
  let periodId: string;

  beforeAll(async () => {
    ten = await newTenant(t, 'f10a');
    const unit = (await t.http.post('/v1/org-units').set(ten.auth()).send({ parentId: ten.rootOrgUnitId, code: 'PL', name: 'Plant', type: 'business_unit' }).expect(201)).body.id;
    lead = await newUser(t, ten, ten.rootOrgUnitId, 'EsgLead');
    plant = await newUser(t, ten, unit, 'PlantLead');
    const other = (await t.http.post('/v1/org-units').set(ten.auth()).send({ parentId: ten.rootOrgUnitId, code: 'OT', name: 'Other plant', type: 'business_unit' }).expect(201)).body.id;
    outsider = await newUser(t, ten, other, 'Outsider');
    await assign(t, ten, lead.id, await roleId(t, ten, 'ESG_MANAGER'), ten.rootOrgUnitId);
    await assign(t, ten, plant.id, await roleId(t, ten, 'RISK_OWNER'), unit);
    await assign(t, ten, outsider.id, await roleId(t, ten, 'RISK_OWNER'), other);
    periodId = (await t.http.post('/v1/esg/periods').set(ten.auth(lead.token)).send({ code: 'FY2026-27', startsOn: '2026-04-01', endsOn: '2027-03-31', dueOn: '2027-05-15' }).expect(201)).body.id;
    await t.http
      .post('/v1/esg/requests')
      .set(ten.auth(lead.token))
      .send({ periodId, metricCodes: ['SCOPE1_EMISSIONS'], orgUnitIds: [unit], ownerId: plant.id })
      .expect(201);
  });

  it('lets the person asked for a figure attach evidence to it, and nobody else', async () => {
    const v = (await t.http.get('/v1/me/esg-values').set(ten.auth(plant.token)).expect(200)).body[0];
    const up = (s: string) =>
      t.http
        .post('/v1/documents')
        .set(ten.auth(s))
        .field('objectType', 'ESG_VALUE')
        .field('objectId', v.id)
        .field('title', 'Fuel invoices')
        .attach('file', Buffer.from('Diesel for generators: 12,000 litres.'), { filename: 'fuel.txt', contentType: 'text/plain' });
    await up(outsider.token).expect(403);
    const doc = (await up(plant.token).expect(201)).body;
    await t.http
      .post(`/v1/esg/values/${v.id}/submit`)
      .set(ten.auth(plant.token))
      .set('if-match', `"${v.version}"`)
      .send({ value: 32.4, evidenceIds: [doc.id] })
      .expect(200);
    const detail = (await t.http.get(`/v1/esg/values/${v.id}`).set(ten.auth(plant.token)).expect(200)).body;
    expect(detail).toMatchObject({
      metricCode: 'SCOPE1_EMISSIONS',
      metricName: expect.any(String),
      unit: 'tCO2e',
      orgUnit: 'Plant',
      period: 'FY2026-27',
      dueOn: '2027-05-15',
      periodStatus: 'open',
      evidenceIds: [doc.id],
    });
    // Approved with evidence: the Scope 1 metric is no longer listed as lacking it.
    await t.http.post(`/v1/esg/values/${v.id}/review`).set(ten.auth(lead.token)).set('if-match', `"${detail.version}"`).send({ decision: 'approve' }).expect(200);
    const brsr = (await t.http.get(`/v1/esg/reports/brsr-core?periodId=${periodId}`).set(ten.auth(lead.token)).expect(200)).body;
    expect(brsr.attributes[0].withoutEvidence).not.toContain('SCOPE1_EMISSIONS');
  });

  it('says on /v1/me whether the workspace is production or a sandbox', async () => {
    expect((await t.http.get('/v1/me').set(ten.auth()).expect(200)).body.tenant.kind).toBe('production');
  });
});
