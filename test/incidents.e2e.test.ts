import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Db } from '../src/database/db.service.js';
import { IncidentService } from '../src/incidents/incidents.service.js';
import { activeRisk, asApp, assign, controlWorld, newUser, roleId, startApp, type ControlWorld, type TestApp } from './helpers.js';

let t: TestApp;
let w: ControlWorld;
let emp: { id: string; token: string };
let risk: { id: string; riskNo: string };
let inc: { id: string; incidentNo: string };

beforeAll(async () => {
  t = await startApp();
  w = await controlWorld(t, 'inc');
  emp = await newUser(t, w.ten, w.fin, 'Clerk');
  await assign(t, w.ten, emp.id, await roleId(t, w.ten, 'EMPLOYEE'), w.fin);
  const cur = await t.http.get(`/v1/org-units/${w.ten.rootOrgUnitId}`).set(w.ten.auth()).expect(200);
  await t.http.patch(`/v1/org-units/${w.ten.rootOrgUnitId}`).set(w.ten.auth()).set('if-match', String(cur.headers.etag)).send({ entityTypes: ['india_body_corporate', 'data_fiduciary'] }).expect(200);
  risk = await activeRisk(t, w, 'Payment fraud through compromised vendor accounts');
});
afterAll(() => t.close());

const get = (id: string, tk = w.manager.token) => t.http.get(`/v1/incidents/${id}`).set(w.ten.auth(tk));

describe('incident intake', () => {
  it('lets any employee report and starts regulator clocks from awareness', async () => {
    const res = await t.http.post('/v1/incidents/intake').set(w.ten.auth(emp.token))
      .send({ title: 'Phishing email led to vendor bank detail change', cyber: true, personalDataInvolved: true }).expect(201);
    inc = res.body;
    expect(res.body.incidentNo).toBe('INC-000001');
    const codes = res.body.regulatoryClocks.map((c: { ruleCode: string }) => c.ruleCode).sort();
    expect(codes).toEqual(['CERTIN_6H', 'DPDP_72H']);
    const certin = res.body.regulatoryClocks.find((c: { ruleCode: string }) => c.ruleCode === 'CERTIN_6H');
    expect(new Date(certin.dueAt).getTime() - new Date(res.body.awareAt).getTime()).toBe(6 * 3600 * 1000);
    // The reporter sees their own report, not the case file.
    await get(inc.id, emp.token).expect(404);
    const mine = await t.http.get('/v1/incidents/mine').set(w.ten.auth(emp.token)).expect(200);
    expect(mine.body).toEqual([expect.objectContaining({ incidentNo: 'INC-000001', status: 'reported' })]);
    const notes = await t.http.get('/v1/notifications').set(w.ten.auth(w.manager.token)).expect(200);
    expect(notes.body.items.some((n: { templateCode: string }) => n.templateCode === 'incident.reported')).toBe(true);
  });

  it('rejects impossible timelines', async () => {
    await t.http.post('/v1/incidents/intake').set(w.ten.auth(emp.token)).send({ title: 'Future incident', awareAt: '2099-01-01T00:00:00Z' }).expect(400);
    await t.http.post('/v1/incidents/intake').set(w.ten.auth(emp.token))
      .send({ title: 'Backwards', detectedAt: '2026-12-02T00:00:00Z', awareAt: '2026-12-01T00:00:00Z' }).expect(400);
  });
});

describe('investigation', () => {
  it('triages with If-Match, links a realised risk and books losses to an append-only ledger', async () => {
    const cur = await get(inc.id).expect(200);
    await t.http.patch(`/v1/incidents/${inc.id}`).set(w.ten.auth(w.manager.token)).send({ severity: 'high' }).expect(428);
    await t.http.patch(`/v1/incidents/${inc.id}`).set(w.ten.auth(w.owner.token)).set('if-match', String(cur.headers.etag)).send({ severity: 'high' }).expect(403);
    const tri = await t.http.patch(`/v1/incidents/${inc.id}`).set(w.ten.auth(w.manager.token)).set('if-match', String(cur.headers.etag))
      .send({ severity: 'high', handlerId: w.manager.id, rootCause: 'No call-back check on bank detail changes', rootCauseCategory: 'process' }).expect(200);
    expect(tri.body.incident).toMatchObject({ status: 'triaged', severity: 'high' });
    expect(tri.body.newClocks).toEqual([]);

    const linked = await t.http.post(`/v1/incidents/${inc.id}/links`).set(w.ten.auth(w.manager.token)).send({ linkedType: 'risk', linkedId: risk.id, role: 'realised' }).expect(200);
    expect(linked.body.links).toEqual([expect.objectContaining({ linkedType: 'risk', linkedId: risk.id, linkRole: 'realised' })]);

    await t.http.post(`/v1/incidents/${inc.id}/losses`).set(w.ten.auth(w.manager.token)).send({ entryType: 'gross_loss', amount: 100000, currency: 'INR', bookedOn: '2026-12-10' }).expect(201);
    const l = await t.http.post(`/v1/incidents/${inc.id}/losses`).set(w.ten.auth(w.manager.token)).send({ entryType: 'insurance_recovery', amount: 25000.5, currency: 'INR', bookedOn: '2026-12-15' }).expect(201);
    expect(l.body.totals).toEqual([expect.objectContaining({ currency: 'INR', gross: '100000.00', recovered: '25000.50', net: '74999.50' })]);
    await t.http.post(`/v1/incidents/${inc.id}/losses`).set(w.ten.auth(w.manager.token)).send({ entryType: 'gross_loss', amount: -5, currency: 'INR', bookedOn: '2026-12-10' }).expect(400);
    await expect(asApp(w.ten.tenantId, (c) => c.query('UPDATE loss_entry SET amount = 1'))).rejects.toThrow();
    const reg = await t.http.get('/v1/loss-register').set(w.ten.auth(w.manager.token)).expect(200);
    expect(reg.body).toContainEqual(expect.objectContaining({ id: inc.id, currency: 'INR', gross: '100000.00', recovered: '25000.50', net: '74999.50', lastBookedOn: '2026-12-15' }));
    const empty = await t.http.get('/v1/loss-register?to=2000-01-01').set(w.ten.auth(w.manager.token)).expect(200);
    expect(empty.body).toEqual([]);
    await t.http.get('/v1/loss-register').set(w.ten.auth(emp.token)).expect(403);
  });

  it('starts new clocks when triage reveals new facts', async () => {
    const r = await t.http.post('/v1/incidents/intake').set(w.ten.auth(emp.token)).send({ title: 'Laptop left in taxi' }).expect(201);
    expect(r.body.regulatoryClocks).toEqual([]);
    const cur = await get(r.body.id).expect(200);
    const tri = await t.http.patch(`/v1/incidents/${r.body.id}`).set(w.ten.auth(w.manager.token)).set('if-match', String(cur.headers.etag)).send({ personalDataInvolved: true }).expect(200);
    expect(tri.body.newClocks.map((c: { ruleCode: string }) => c.ruleCode)).toEqual(['DPDP_72H']);
  });

  it('will not close until every regulator clock is resolved by someone who may report', async () => {
    let res = await t.http.post(`/v1/incidents/${inc.id}/close`).set(w.ten.auth(w.manager.token)).expect(409);
    expect(res.body.detail).toMatch(/CERTIN_6H/);
    const clocks = (await get(inc.id).expect(200)).body.clocks as { id: string; ruleCode: string }[];
    const certin = clocks.find((c) => c.ruleCode === 'CERTIN_6H')!;
    const dpdp = clocks.find((c) => c.ruleCode === 'DPDP_72H')!;
    await t.http.post(`/v1/regulatory-clocks/${certin.id}/submission`).set(w.ten.auth(w.owner.token)).send({ submissionRef: 'CERTIN-2026-1' }).expect(403);
    res = await t.http.post(`/v1/regulatory-clocks/${certin.id}/submission`).set(w.ten.auth(w.officer.token)).send({ submissionRef: 'CERTIN-2026-1' }).expect(200);
    expect(res.body).toMatchObject({ status: 'submitted', late: false });
    await t.http.post(`/v1/regulatory-clocks/${certin.id}/submission`).set(w.ten.auth(w.officer.token)).send({ submissionRef: 'again' }).expect(409);
    await t.http.post(`/v1/regulatory-clocks/${dpdp.id}/not-required`).set(w.ten.auth(w.officer.token)).send({ reason: 'short' }).expect(400);
    await t.http.post(`/v1/regulatory-clocks/${dpdp.id}/not-required`).set(w.ten.auth(w.officer.token)).send({ reason: 'Only business contact data of the vendor was exposed; legal confirmed' }).expect(200);
    res = await t.http.post(`/v1/incidents/${inc.id}/close`).set(w.ten.auth(w.manager.token)).expect(200);
    expect(res.body.incident.status).toBe('closed');
    const hist = await t.http.get(`/v1/audit/history/INCIDENT/${inc.id}`).set(w.ten.auth()).expect(200);
    expect(hist.body.length).toBeGreaterThanOrEqual(6);
  });

  it('raises an issue from an incident, once', async () => {
    const a = await t.http.post(`/v1/incidents/${inc.id}/issues`).set(w.ten.auth(w.manager.token)).send({ title: 'Add call-back checks for bank detail changes', severity: 'high', ownerId: w.owner.id }).expect(201);
    const b = await t.http.post(`/v1/incidents/${inc.id}/issues`).set(w.ten.auth(w.manager.token)).send({ title: 'Duplicate', severity: 'high', ownerId: w.owner.id }).expect(201);
    expect(a.body.created).toBe(true);
    expect(b.body).toMatchObject({ id: a.body.id, created: false });
  });
});

describe('deadline sweep', () => {
  it('flags missed deadlines, notifies responders and records a security event', async () => {
    const aware = new Date(Date.now() - 7 * 3600 * 1000).toISOString();
    const r = await t.http.post('/v1/incidents/intake').set(w.ten.auth(emp.token)).send({ title: 'Ransomware on file server', cyber: true, awareAt: aware }).expect(201);
    const svc = t.app.get(IncidentService);
    const first = await svc.sweepClocks();
    expect(first.overdue).toBeGreaterThanOrEqual(1);
    const again = await svc.sweepClocks();
    expect(again.overdue).toBe(0);
    const d = await get(r.body.id).expect(200);
    expect(d.body.clocks[0]).toMatchObject({ ruleCode: 'CERTIN_6H', status: 'overdue' });
    const events = await t.app.get(Db).txAs(w.ten.tenantId, null, (q) => q.query<{ n: number }>("SELECT count(*)::int AS n FROM security_event WHERE event_type = 'regulatory.clock_overdue'"));
    expect(events[0]!.n).toBeGreaterThanOrEqual(1);
    const late = await t.http.post(`/v1/regulatory-clocks/${d.body.clocks[0].id}/submission`).set(w.ten.auth(w.officer.token)).send({ submissionRef: 'CERTIN-2026-2' }).expect(200);
    expect(late.body.late).toBe(true);
  });
});

describe('regulator rules', () => {
  it('are seeded per tenant and editable by configuration admins only', async () => {
    const rules = await t.http.get('/v1/regulator-rules').set(w.ten.auth(w.manager.token)).expect(200);
    expect(rules.body.map((r: { code: string }) => r.code)).toEqual(['CERTIN_6H', 'DPDP_72H', 'GDPR_72H', 'IRDAI_CYBER_6H', 'RBI_CYBER_6H', 'SEBI_CYBER_6H']);
    const gdpr = rules.body.find((r: { code: string }) => r.code === 'GDPR_72H');
    await t.http.patch(`/v1/regulator-rules/${gdpr.id}`).set(w.ten.auth(w.manager.token)).send({ active: false }).expect(403);
    const upd = await t.http.patch(`/v1/regulator-rules/${gdpr.id}`).set(w.ten.auth()).send({ active: false }).expect(200);
    expect(upd.body.active).toBe(false);
  });
});
