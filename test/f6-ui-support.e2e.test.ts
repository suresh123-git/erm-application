import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { assign, newTenant, newUser, roleId, startApp, type TestApp, type TestTenant } from './helpers.js';

// API additions for the F6 screens: the reviewer's assessment queue and editable questionnaire drafts.
let t: TestApp;
let ten: TestTenant;
let tprm: { id: string; token: string };
let outsider: { id: string; token: string };
const as = (u: { token: string }) => ({ authorization: `Bearer ${u.token}` });

beforeAll(async () => {
  t = await startApp();
  ten = await newTenant(t, 'f6ui');
  tprm = await newUser(t, ten, ten.rootOrgUnitId, 'Priya');
  outsider = await newUser(t, ten, ten.rootOrgUnitId, 'Ravi');
  await assign(t, ten, tprm.id, await roleId(t, ten, 'TPRM_MANAGER'), ten.rootOrgUnitId);
  await assign(t, ten, outsider.id, await roleId(t, ten, 'EMPLOYEE'), ten.rootOrgUnitId);
});
afterAll(() => t.close());

describe('vendor assessment queue', () => {
  it('lists assessments across vendors with the vendor and questionnaire, filtered by status or lateness', async () => {
    const v = (await t.http.post('/v1/vendors').set(as(tprm)).send({ name: 'Northwind Couriers', orgUnitId: ten.rootOrgUnitId, ownerId: tprm.id }).expect(201)).body;
    const a = (await t.http.post(`/v1/vendors/${v.id}/assessments`).set(as(tprm)).send({ questionnaireCode: 'VENDOR_SECURITY_BASELINE', dueDate: '2026-01-10' }).expect(201)).body;
    const all = (await t.http.get('/v1/vendor-assessments').set(as(tprm)).expect(200)).body;
    expect(all).toEqual([expect.objectContaining({ id: a.id, vendorName: 'Northwind Couriers', vendorOwnerId: tprm.id, status: 'draft', questionnaire: 'Vendor security and resilience baseline' })]);
    expect((await t.http.get('/v1/vendor-assessments?status=sent').set(as(tprm)).expect(200)).body).toEqual([]);
    expect((await t.http.get('/v1/vendor-assessments?overdue=true').set(as(tprm)).expect(200)).body).toHaveLength(1);
    await t.http.get('/v1/vendor-assessments?status=nonsense').set(as(tprm)).expect(400);
    await t.http.get('/v1/vendor-assessments').set(as(outsider)).expect(403);
  });
});

describe('questionnaire drafts', () => {
  it('changes a draft in place and refuses to change a published version', async () => {
    const def = { sections: [{ id: 'a', title: 'Access', questions: [{ id: 'mfa', text: 'Is MFA required?', type: 'yes_no' }] }] };
    const d = (await t.http.post('/v1/questionnaires').set(as(tprm)).send({ code: 'COURIERS', name: 'Couriers', definition: def }).expect(201)).body;
    const changed = { sections: [{ ...def.sections[0], questions: [...def.sections[0]!.questions, { id: 'dpo', text: 'Who is your data protection officer?', type: 'text', weight: 0 }] }] };
    const r = (await t.http.put(`/v1/questionnaires/${d.id}`).set(as(tprm)).send({ name: 'Courier due diligence', definition: changed }).expect(200)).body;
    expect(r).toMatchObject({ id: d.id, version: 1, name: 'Courier due diligence', status: 'draft' });
    expect(r.definition.sections[0].questions).toHaveLength(2);
    const bad = await t.http.put(`/v1/questionnaires/${d.id}`).set(as(tprm)).send({ definition: { sections: [{ id: 'a', title: 'A', questions: [{ id: 'x', text: 'Pick one', type: 'choice' }] }] } }).expect(400);
    expect(JSON.stringify(bad.body)).toContain('choice questions need options');
    await t.http.post(`/v1/questionnaires/${d.id}/publish`).set(as(tprm)).expect(200);
    const frozen = await t.http.put(`/v1/questionnaires/${d.id}`).set(as(tprm)).send({ name: 'Changed after publishing' }).expect(409);
    expect(frozen.body.detail).toContain('start a new version');
    await t.http.put(`/v1/questionnaires/${d.id}`).set(as(outsider)).send({ name: 'x' }).expect(403);
  });
});
