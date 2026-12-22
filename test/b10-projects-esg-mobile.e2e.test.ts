import { createHash, randomBytes } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PUSH_SENDER, type StubPushSender } from '../src/mobile/push.js';
import { NotificationDispatcher } from '../src/notifications/notifications.js';
import { assign, newTenant, newUser, roleId, startApp, type TestApp, type TestTenant } from './helpers.js';

let t: TestApp;
type U = { id: string; token: string };
const as = (u: { token: string }) => ({ authorization: `Bearer ${u.token}` });

beforeAll(async () => {
  t = await startApp({ PUSH_PROVIDER: 'stub', MOBILE_SIGNING_SECRET: randomBytes(32).toString('base64url') });
});
afterAll(() => t.close());

describe('project and program risk (PRJ-01, PRJ-02)', () => {
  let ten: TestTenant;
  let pm: U, member: U, outsider: U, riskTeam: U;
  let cats: Record<string, string>;
  let programId: string;
  const projects: string[] = [];
  let unit: string;

  beforeAll(async () => {
    ten = await newTenant(t, 'prj');
    unit = (await t.http.post('/v1/org-units').set(ten.auth()).send({ parentId: ten.rootOrgUnitId, code: 'OPS', name: 'Operations', type: 'business_unit' }).expect(201)).body.id;
    pm = await newUser(t, ten, unit, 'ProjectManager');
    member = await newUser(t, ten, unit, 'Member');
    outsider = await newUser(t, ten, unit, 'Outsider');
    riskTeam = await newUser(t, ten, ten.rootOrgUnitId, 'RiskTeam');
    await assign(t, ten, pm.id, await roleId(t, ten, 'PROJECT_MANAGER'), unit);
    await assign(t, ten, riskTeam.id, await roleId(t, ten, 'RISK_MANAGER'), ten.rootOrgUnitId);
    await assign(t, ten, outsider.id, await roleId(t, ten, 'EMPLOYEE'), ten.rootOrgUnitId);
    cats = Object.fromEntries(((await t.http.get('/v1/risk-categories').set(ten.auth()).expect(200)).body as { code: string; id: string }[]).map((c) => [c.code, c.id]));
  });

  it('runs a program of projects whose managers and members keep the risk register', async () => {
    await t.http.post('/v1/programs').set(as(outsider)).send({ name: 'Core banking migration', orgUnitId: unit, managerId: pm.id }).expect(403);
    programId = (await t.http.post('/v1/programs').set(as(pm)).send({ name: 'Core banking migration', orgUnitId: unit, managerId: pm.id }).expect(201)).body.id;
    for (const name of ['Data migration', 'Branch rollout', 'Mobile app rewrite']) {
      projects.push((await t.http.post('/v1/projects').set(as(pm)).send({ name, programId, orgUnitId: unit, managerId: pm.id, memberIds: [member.id], budget: 25_000_000, startDate: '2027-01-01', endDate: '2027-12-31' }).expect(201)).body.id);
    }
    await t.http.post('/v1/projects').set(as(pm)).send({ name: 'Backwards', orgUnitId: unit, managerId: pm.id, startDate: '2027-02-01', endDate: '2027-01-01' }).expect(400);
    // Members add risks without any role; outsiders cannot see the project.
    const r = await t.http.post(`/v1/projects/${projects[0]}/risks`).set(as(member)).send({ title: 'Legacy data fails reconciliation', ownerId: member.id, likelihood: 3, impact: 4, categoryId: cats.TECHNOLOGY }).expect(201);
    expect(r.body).toMatchObject({ score: 12, escalatedNow: null });
    await t.http.get(`/v1/projects/${projects[0]}`).set(as(outsider)).expect(403);
    expect((await t.http.get('/v1/projects').set(as(outsider)).expect(200)).body).toHaveLength(0);
    expect((await t.http.get('/v1/projects').set(as(member)).expect(200)).body).toHaveLength(3);
  });

  it('escalates a risk that reaches the threshold, and the risk team creates an enterprise risk from it', async () => {
    const p = (await t.http.get(`/v1/projects/${projects[0]}`).set(as(pm)).expect(200));
    expect(p.body.escalationThreshold).toBe(15);
    const risk = p.body.risks[0];
    const up = await t.http.patch(`/v1/project-risks/${risk.id}`).set(as(member)).set('if-match', `"${risk.version}"`).send({ likelihood: 4 }).expect(200);
    expect(up.body.score).toBe(16);
    expect(up.body.escalatedNow).toEqual(expect.any(String));
    const esc = (await t.http.get(`/v1/project-escalations/${up.body.escalatedNow}`).set(as(riskTeam)).expect(200)).body;
    expect(esc).toMatchObject({ triggerKind: 'threshold', status: 'pending', items: [expect.objectContaining({ scoreAtEscalation: 16 })] });
    // Raising it again while one waits opens nothing new.
    const again = await t.http.patch(`/v1/project-risks/${risk.id}`).set(as(member)).set('if-match', `"${up.body.version}"`).send({ impact: 5 }).expect(200);
    expect(again.body.escalatedNow).toBeNull();
    // Only the risk team decides.
    await t.http.post(`/v1/project-escalations/${esc.id}/decision`).set(as(pm)).send({ decision: 'create', ownerId: riskTeam.id }).expect(403);
    const d = (await t.http.post(`/v1/project-escalations/${esc.id}/decision`).set(as(riskTeam)).send({ decision: 'create', ownerId: riskTeam.id, comment: 'Data quality is an enterprise exposure' }).expect(200)).body;
    expect(d).toMatchObject({ status: 'accepted', decision: 'create', enterpriseRiskId: expect.any(String) });
    const er = (await t.http.get(`/v1/risks/${d.enterpriseRiskId}`).set(as(riskTeam)).expect(200)).body;
    expect(er.title).toBe('Legacy data fails reconciliation');
    expect(er.description).toContain('Escalated from projects');
    const linked = (await t.http.get(`/v1/project-risks?enterpriseRiskId=${d.enterpriseRiskId}`).set(as(riskTeam)).expect(200)).body;
    expect(linked).toEqual([expect.objectContaining({ id: risk.id, score: 20 })]);
    // The project manager hears about the decision.
    expect(JSON.stringify((await t.http.get('/v1/notifications').set(as(pm)).expect(200)).body)).toContain('project.escalation_decided');
  });

  it('flags a pattern across projects, escalates it once, and suppresses re-escalation after a rejection', async () => {
    const ids: string[] = [];
    for (const pid of projects.slice(1)) {
      ids.push((await t.http.post(`/v1/projects/${pid}/risks`).set(as(pm)).send({ title: 'Key vendor staff leave mid-project', ownerId: pm.id, likelihood: 3, impact: 4, categoryId: cats.THIRD_PARTY }).expect(201)).body.id);
    }
    ids.push((await t.http.post(`/v1/projects/${projects[0]}/risks`).set(as(pm)).send({ title: 'Vendor team turnover', ownerId: pm.id, likelihood: 4, impact: 3, categoryId: cats.THIRD_PARTY }).expect(201)).body.id);
    const sum = (await t.http.get(`/v1/programs/${programId}/risk-summary`).set(as(pm)).expect(200)).body;
    expect(sum.categories.find((c: { categoryId: string }) => c.categoryId === cats.THIRD_PARTY)).toMatchObject({ projects: 3, risks: 3, systemic: true });
    const esc = (await t.http.post('/v1/project-escalations').set(as(pm)).send({ projectRiskIds: ids, reason: 'Same vendor exposure across all three projects' }).expect(201)).body;
    expect(esc.items).toHaveLength(3);
    await t.http.post('/v1/project-escalations').set(as(pm)).send({ projectRiskIds: [ids[0]], reason: 'Trying again while it waits' }).expect(409);
    await t.http.post(`/v1/project-escalations/${esc.id}/decision`).set(as(riskTeam)).send({ decision: 'reject', comment: 'x' }).expect(400);
    await t.http.post(`/v1/project-escalations/${esc.id}/decision`).set(as(riskTeam)).send({ decision: 'reject', comment: 'Covered by the existing vendor concentration risk' }).expect(200);
    // 12 was rejected; 15 is above the threshold and above the rejected score, so it escalates again.
    const r = (await t.http.get(`/v1/project-risks/${ids[0]}`).set(as(pm)).expect(200)).body;
    expect(r.escalationSuppressedBelow).toBe(12);
    const up = await t.http.patch(`/v1/project-risks/${ids[0]}`).set(as(pm)).set('if-match', `"${r.version}"`).send({ impact: 5 }).expect(200);
    expect(up.body.escalatedNow).toEqual(expect.any(String));
  });

  it('closes a project only with a note, closing open risks on request', async () => {
    const p = (await t.http.get(`/v1/projects/${projects[2]}`).set(as(pm)).expect(200)).body;
    await t.http.patch(`/v1/projects/${projects[2]}`).set(as(pm)).set('if-match', `"${p.version}"`).send({ status: 'closed' }).expect(400);
    expect((await t.http.patch(`/v1/projects/${projects[2]}`).set(as(pm)).set('if-match', `"${p.version}"`).send({ status: 'closed', closedNote: 'Delivered in November' }).expect(409)).body.code).toBe('open_risks');
    const closed = (await t.http.patch(`/v1/projects/${projects[2]}`).set(as(pm)).set('if-match', `"${p.version}"`).send({ status: 'closed', closedNote: 'Delivered in November', closeOpenRisks: true }).expect(200)).body;
    expect(closed.risks.every((r: { status: string }) => r.status === 'closed')).toBe(true);
    await t.http.post(`/v1/projects/${projects[2]}/risks`).set(as(pm)).send({ title: 'Too late now', ownerId: pm.id, likelihood: 1, impact: 1 }).expect(409);
  });
});

describe('ESG metrics, collection and reporting (ESG-01, ESG-02)', () => {
  let ten: TestTenant;
  let esg: U, plantA: U, plantB: U;
  let a: string, b: string;
  let fy26: string, fy27: string;

  beforeAll(async () => {
    ten = await newTenant(t, 'esg');
    const ou = async (code: string) => (await t.http.post('/v1/org-units').set(ten.auth()).send({ parentId: ten.rootOrgUnitId, code, name: `Plant ${code}`, type: 'business_unit' }).expect(201)).body.id as string;
    a = await ou('PA');
    b = await ou('PB');
    esg = await newUser(t, ten, ten.rootOrgUnitId, 'EsgLead');
    plantA = await newUser(t, ten, a, 'PlantA');
    plantB = await newUser(t, ten, b, 'PlantB');
    await assign(t, ten, esg.id, await roleId(t, ten, 'ESG_MANAGER'), ten.rootOrgUnitId);
  });

  it('starts with the BRSR Core metrics and ESG climate categories', async () => {
    const m = (await t.http.get('/v1/esg/metrics').set(as(esg)).expect(200)).body as { code: string; kind: string; brsrAttribute: number | null }[];
    expect(m.find((x) => x.code === 'SCOPE1_EMISSIONS')).toMatchObject({ kind: 'input', brsrAttribute: 1 });
    expect(m.find((x) => x.code === 'GHG_INTENSITY')).toMatchObject({ kind: 'derived' });
    expect(new Set(m.map((x) => x.brsrAttribute).filter(Boolean)).size).toBe(9);
    const cats = (await t.http.get('/v1/risk-categories').set(ten.auth()).expect(200)).body as { code: string }[];
    expect(cats.map((c) => c.code)).toEqual(expect.arrayContaining(['ESG_CLIMATE_PHYSICAL_ACUTE', 'ESG_CLIMATE_TRANSITION_POLICY']));
    await t.http.post('/v1/esg/metrics').set(as(esg)).send({ code: 'BAD_RATIO', name: 'Bad ratio', pillar: 'E', topic: 'x', unit: 'x', formula: { num: ['NOPE'] } }).expect(400);
    await t.http.post('/v1/esg/metrics').set(as(esg)).send({ code: 'TREES_PLANTED', name: 'Trees planted', pillar: 'E', topic: 'Biodiversity', unit: 'trees', aggregation: 'sum', decimals: 0, higherIsBetter: true }).expect(201);
  });

  it('collects values from named people, reviewed by someone else, with restatements kept', async () => {
    fy26 = (await t.http.post('/v1/esg/periods').set(as(esg)).send({ code: 'FY2025-26', startsOn: '2025-04-01', endsOn: '2026-03-31', dueOn: '2026-05-15' }).expect(201)).body.id;
    fy27 = (await t.http.post('/v1/esg/periods').set(as(esg)).send({ code: 'FY2026-27', startsOn: '2026-04-01', endsOn: '2027-03-31', dueOn: '2027-05-15' }).expect(201)).body.id;
    await t.http.post('/v1/esg/periods').set(as(esg)).send({ code: 'OVERLAP', startsOn: '2026-10-01', endsOn: '2027-09-30', dueOn: '2027-10-15' }).expect(409);
    const codes = ['SCOPE1_EMISSIONS', 'SCOPE2_EMISSIONS', 'TURNOVER_CR', 'EMPLOYEES_TOTAL', 'EMPLOYEES_WOMEN'];
    for (const [period] of [[fy26], [fy27]]) {
      await t.http.post('/v1/esg/requests').set(as(esg)).send({ periodId: period, metricCodes: codes, orgUnitIds: [a], ownerId: plantA.id }).expect(201);
      await t.http.post('/v1/esg/requests').set(as(esg)).send({ periodId: period, metricCodes: codes, orgUnitIds: [b], ownerId: plantB.id }).expect(201);
    }
    await t.http.post('/v1/esg/requests').set(as(esg)).send({ periodId: fy27, metricCodes: ['GHG_INTENSITY'], orgUnitIds: [a], ownerId: plantA.id }).expect(400);
    const data: Record<string, [number, number, number, number, number]> = { [fy26]: [1200, 800, 500, 400, 100], [fy27]: [1000, 700, 520, 410, 123] };
    for (const [owner, idx] of [[plantA, 0], [plantB, 1]] as const) {
      const mine = (await t.http.get('/v1/me/esg-values').set(as(owner)).expect(200)).body as { id: string; metricCode: string; periodId: string; version: number }[];
      expect(mine).toHaveLength(10);
      for (const v of mine) {
        const val = data[v.periodId]![codes.indexOf(v.metricCode)]! / (idx + 1);
        await t.http.post(`/v1/esg/values/${v.id}/submit`).set(as(owner)).set('if-match', `"${v.version}"`).send({ value: val, method: 'Meter readings and invoices' }).expect(200);
      }
    }
    // Plant A's lead cannot approve; the ESG lead approves everything.
    const pending = (await t.http.get(`/v1/esg/values?periodId=${fy27}&status=submitted`).set(as(esg)).expect(200)).body as { id: string; version: number }[];
    expect(pending).toHaveLength(10);
    await t.http.post(`/v1/esg/values/${pending[0]!.id}/review`).set(as(plantA)).set('if-match', `"${pending[0]!.version}"`).send({ decision: 'approve' }).expect(403);
    for (const p of [fy26, fy27]) {
      for (const v of (await t.http.get(`/v1/esg/values?periodId=${p}&status=submitted`).set(as(esg)).expect(200)).body as { id: string; version: number }[]) {
        await t.http.post(`/v1/esg/values/${v.id}/review`).set(as(esg)).set('if-match', `"${v.version}"`).send({ decision: 'approve' }).expect(200);
      }
    }
    // Restating an approved value needs a reason and a fresh review.
    const s1 = (await t.http.get('/v1/me/esg-values').set(as(plantA)).expect(200)).body.find((v: { metricCode: string; periodId: string }) => v.metricCode === 'SCOPE1_EMISSIONS' && v.periodId === fy27);
    await t.http.post(`/v1/esg/values/${s1.id}/submit`).set(as(plantA)).set('if-match', `"${s1.version}"`).send({ value: 1100 }).expect(400);
    const re = (await t.http.post(`/v1/esg/values/${s1.id}/submit`).set(as(plantA)).set('if-match', `"${s1.version}"`).send({ value: 1100, restatementReason: 'Diesel generator invoices for March arrived late' }).expect(200)).body;
    expect(re).toMatchObject({ status: 'submitted', restatements: 1 });
    expect(re.history.map((h: { event: string }) => h.event)).toEqual(['submitted', 'approved', 'restated']);
    await t.http.post(`/v1/esg/values/${s1.id}/review`).set(as(esg)).set('if-match', `"${re.version}"`).send({ decision: 'approve' }).expect(200);
  });

  it('reports totals, intensities and shares against the prior period and targets, and lays out BRSR Core', async () => {
    await t.http.put('/v1/esg/targets').set(as(esg)).send({ metricCode: 'WOMEN_SHARE', periodId: fy27, value: 33 }).expect(200);
    const s = (await t.http.get(`/v1/esg/reports/summary?periodId=${fy27}`).set(as(esg)).expect(200)).body;
    const m = (c: string) => s.metrics.find((x: { code: string }) => x.code === c);
    // Plant A reports the figures, plant B half of them: 1100 + 500 scope 1, 700 + 350 scope 2.
    expect(m('SCOPE1_EMISSIONS')).toMatchObject({ value: 1600, coverage: { approved: 2, requested: 2 } });
    expect(m('SCOPE2_EMISSIONS').value).toBe(1050);
    expect(m('TURNOVER_CR').value).toBe(780);
    expect(m('GHG_INTENSITY').value).toBeCloseTo(2650 / 780, 4);
    expect(m('WOMEN_SHARE')).toMatchObject({ value: 30, target: 33, onTrack: false });
    expect(s.priorPeriod).toBe('FY2025-26');
    expect(m('SCOPE1_EMISSIONS').previous).toBe(1800);
    expect(m('SCOPE1_EMISSIONS').changePct).toBeCloseTo(-11.1, 1);
    // Metrics nobody was asked for have no value.
    expect(m('WATER_CONSUMPTION')).toMatchObject({ value: null, coverage: { requested: 0 } });
    const plant = (await t.http.get(`/v1/esg/reports/summary?periodId=${fy27}&orgUnitId=${b}`).set(as(esg)).expect(200)).body;
    expect(plant.metrics.find((x: { code: string }) => x.code === 'SCOPE1_EMISSIONS').value).toBe(500);
    const brsr = (await t.http.get(`/v1/esg/reports/brsr-core?periodId=${fy27}`).set(as(esg)).expect(200)).body;
    expect(brsr.attributes).toHaveLength(9);
    // Approved, but without evidence attached: not ready for assurance.
    expect(brsr.attributes[0]).toMatchObject({ attribute: 1, readyForAssurance: false });
    expect(brsr.attributes[0].withoutEvidence).toEqual(expect.arrayContaining(['SCOPE1_EMISSIONS', 'SCOPE2_EMISSIONS']));
    const csv = await t.http.get(`/v1/esg/reports/summary?periodId=${fy27}&format=csv`).set(as(esg)).expect(200);
    expect(csv.headers['content-type']).toMatch(/text\/csv/);
    expect(csv.text).toContain('SCOPE1_EMISSIONS');
    await t.http.get(`/v1/esg/reports/summary?periodId=${fy27}`).set(as(plantA)).expect(403);
  });

  it('locks a period so values can no longer change', async () => {
    await t.http.post(`/v1/esg/periods/${fy26}/lock`).set(as(esg)).expect(200);
    const v = (await t.http.get(`/v1/esg/values?periodId=${fy26}`).set(as(esg)).expect(200)).body.find((x: { ownerId: string }) => x.ownerId === plantA.id);
    await t.http.post(`/v1/esg/values/${v.id}/submit`).set(as(plantA)).set('if-match', `"${v.version}"`).send({ value: 1, restatementReason: 'Trying to change a locked year' }).expect(409);
  });

  it('tags register risks with climate attributes and reports them by type and horizon', async () => {
    const cats = Object.fromEntries(((await t.http.get('/v1/risk-categories').set(ten.auth()).expect(200)).body as { code: string; id: string }[]).map((c) => [c.code, c.id]));
    const risk = (await t.http.post('/v1/risks').set(ten.auth()).send({ title: 'Coastal plant flooding in monsoon', orgUnitId: a, categoryId: cats.ESG_CLIMATE_PHYSICAL_ACUTE, ownerId: plantA.id }).expect(201)).body;
    await t.http.put(`/v1/risks/${risk.id}/climate`).set(as(plantA)).send({ climateType: 'physical_acute', timeHorizon: 'medium' }).expect(403);
    await t.http.put(`/v1/risks/${risk.id}/climate`).set(ten.auth()).send({ climateType: 'physical_acute', timeHorizon: 'medium', scenario: 'NGFS current policies', financialImpact: 120_000_000 }).expect(200);
    const rep = (await t.http.get('/v1/esg/reports/climate-risks').set(ten.auth()).expect(200)).body;
    expect(rep.matrix).toEqual([expect.objectContaining({ climateType: 'physical_acute', timeHorizon: 'medium', risks: 1, impact: 120_000_000 })]);
  });
});

describe('mobile backend (MOB-01, MOB-02)', () => {
  let ten: TestTenant;
  let staff: U, author: U;
  let device: string;
  let campaign: string;
  const sha = (s: string) => createHash('sha256').update(s.normalize('NFC')).digest('hex');
  const TEXT = 'Report every suspected phishing email to the security desk at once, and never forward it to colleagues.';

  beforeAll(async () => {
    ten = await newTenant(t, 'mob');
    staff = await newUser(t, ten, ten.rootOrgUnitId, 'Field');
    author = await newUser(t, ten, ten.rootOrgUnitId, 'Author');
    await assign(t, ten, staff.id, await roleId(t, ten, 'EMPLOYEE'), ten.rootOrgUnitId);
    await assign(t, ten, author.id, await roleId(t, ten, 'POLICY_MANAGER'), ten.rootOrgUnitId);
  });

  const newCampaign = async (title: string) => {
    const p = (await t.http.post('/v1/policies').set(as(author)).send({ title, category: 'information_security', ownerId: author.id, orgUnitId: ten.rootOrgUnitId, content: `${TEXT} (${title})` }).expect(201)).body;
    await t.http.post(`/v1/policy-versions/${p.versions[0].id}/submit`).set(as(author)).expect(200);
    await t.http.post(`/v1/policy-versions/${p.versions[0].id}/decision`).set(ten.auth()).send({ decision: 'approve' }).expect(200);
    const due = new Date(Date.now() + 7 * 864e5).toISOString().slice(0, 10);
    const c = (await t.http.post('/v1/attestation-campaigns').set(as(author)).send({ title, policyIds: [p.id], audience: { orgUnits: [{ orgUnitId: ten.rootOrgUnitId }] }, dueDate: due }).expect(201)).body;
    await t.http.post(`/v1/attestation-campaigns/${c.id}/launch`).set(as(author)).expect(200);
    return c.id as string;
  };

  it('registers devices, sends urgent notifications as minimal push messages, and retires dead tokens', async () => {
    device = (await t.http.post('/v1/devices').set(as(staff)).send({ platform: 'android', pushToken: `fcm-${randomBytes(16).toString('hex')}`, appVersion: '1.0.0' }).expect(201)).body.id;
    const dead = (await t.http.post('/v1/devices').set(as(staff)).send({ platform: 'ios', pushToken: `invalid-${randomBytes(16).toString('hex')}`, appVersion: '1.0.0' }).expect(201)).body.id;
    expect((await t.http.get('/v1/me/devices').set(as(staff)).expect(200)).body).toHaveLength(2);
    // An urgent notification for the person: delegation.started is urgent.
    const svc = t.app.get((await import('../src/notifications/notifications.js')).NotificationService);
    const { Db } = await import('../src/database/db.service.js');
    await t.app.get(Db).txAs(ten.tenantId, null, (q) => svc.notify(q, [staff.id], 'delegation.started', { delegatorName: 'Asha', validTo: '2027-01-31' }));
    const stub = t.app.get<StubPushSender>(PUSH_SENDER);
    const before = stub.sent.length;
    await t.app.get(NotificationDispatcher).deliver(ten.tenantId);
    const sent = stub.sent.slice(before);
    expect(sent).toHaveLength(1);
    // Nothing from the notification reaches the lock screen by default.
    expect(sent[0]).toMatchObject({ platform: 'android', title: 'ERM', body: 'You have a new update.' });
    expect(JSON.stringify(sent[0])).not.toContain('Asha');
    const devices = (await t.http.get('/v1/admin/devices').set(ten.auth()).expect(200)).body;
    expect(devices.find((d: { id: string }) => d.id === dead).status).toBe('token_invalid');
    await t.http.get('/v1/admin/devices').set(as(staff)).expect(403);
  });

  it('syncs everything first, then only changes and removals; a missed response gets a reset', async () => {
    campaign = await newCampaign('Phishing reporting');
    const full = (await t.http.get(`/v1/mobile/sync?deviceId=${device}`).set(as(staff)).expect(200)).body;
    expect(full.reset).toBe(true);
    const att = full.upserts.find((u: { type: string }) => u.type === 'attestation');
    expect(att.data.policies[0].content).toContain('phishing');
    expect(att.data.offlineToken).toMatch(/^\d{13}\./);
    const again = (await t.http.get(`/v1/mobile/sync?deviceId=${device}&since=${full.generation}`).set(as(staff)).expect(200)).body;
    expect(again).toMatchObject({ reset: false, upserts: [], deletes: [] });
    // The person reads a notification elsewhere: it is removed on the device.
    const n = full.upserts.find((u: { type: string }) => u.type === 'notification');
    await t.http.post(`/v1/notifications/${n.id}/read`).set(as(staff));
    const diff = (await t.http.get(`/v1/mobile/sync?deviceId=${device}&since=${again.generation}`).set(as(staff)).expect(200)).body;
    expect(diff.deletes).toContain(`notification:${n.id}`);
    // A device that missed the last response sends an old generation and gets everything again.
    const reset = (await t.http.get(`/v1/mobile/sync?deviceId=${device}&since=${again.generation}`).set(as(staff)).expect(200)).body;
    expect(reset.reset).toBe(true);
    // Someone else's device is not found.
    await t.http.get(`/v1/mobile/sync?deviceId=${device}`).set(as(author)).expect(404);
  });

  it('accepts offline answers once, corrects the device clock, and reports conflicts', async () => {
    const s = (await t.http.get(`/v1/mobile/sync?deviceId=${device}`).set(as(staff)).expect(200)).body;
    const att = s.upserts.find((u: { type: string; id: string }) => u.type === 'attestation' && u.id === campaign);
    const hashes = att.data.policies.map((p: { contentSha256: string }) => p.contentSha256);
    // The device clock runs two hours slow.
    const skew = -2 * 3600_000;
    const deviceNow = new Date(Date.now() + skew).toISOString();
    const answer = { clientId: `c-${randomBytes(6).toString('hex')}`, kind: 'attestation', campaignId: campaign, decision: 'attest', contentHashes: hashes, answeredAt: new Date(Date.now() + skew - 60_000).toISOString(), offlineToken: att.data.offlineToken };
    const r = (await t.http.post('/v1/mobile/offline-actions').set(as(staff)).send({ deviceId: device, deviceNow, actions: [answer, { ...answer, clientId: 'forged-token-1', offlineToken: `${Date.now()}.forged` }] }).expect(200)).body;
    expect(r.results[0].outcome).toBe('accepted');
    expect(Math.abs(Date.parse(r.results[0].answeredAt) - (Date.now() - 60_000))).toBeLessThan(10_000);
    expect(r.results[1].outcome).toBe('rejected_token');
    // The same upload again: same answer, nothing recorded twice.
    const replay = (await t.http.post('/v1/mobile/offline-actions').set(as(staff)).send({ deviceId: device, deviceNow, actions: [answer] }).expect(200)).body;
    expect(replay.results[0]).toMatchObject({ outcome: 'accepted', replay: true });
    // A second device answered differently: the first answer stands.
    const d2 = (await t.http.post('/v1/devices').set(as(staff)).send({ platform: 'ios', appVersion: '1.0.0' }).expect(201)).body.id;
    const s2 = (await t.http.get(`/v1/mobile/sync?deviceId=${d2}`).set(as(staff)).expect(200)).body;
    expect(s2.upserts.find((u: { id: string }) => u.id === campaign)).toBeUndefined();
    const responses = (await t.http.get(`/v1/attestation-campaigns/${campaign}/responses`).set(as(author)).expect(200)).body;
    expect(responses.find((x: { userId: string }) => x.userId === staff.id).status).toBe('attested');
  });

  it('counts an answer made before a campaign closed, within the grace period, as late', async () => {
    const c2 = await newCampaign('Clean desk');
    const s = (await t.http.get(`/v1/mobile/sync?deviceId=${device}`).set(as(staff)).expect(200)).body;
    const att = s.upserts.find((u: { id: string }) => u.id === c2);
    const answeredAt = new Date().toISOString();
    await new Promise((r) => setTimeout(r, 50));
    await t.http.post(`/v1/attestation-campaigns/${c2}/close`).set(as(author)).expect(200);
    const base = { kind: 'attestation', campaignId: c2, decision: 'decline', comment: 'I work from a shared desk without a drawer', contentHashes: [], offlineToken: att.data.offlineToken };
    const r = (await t.http.post('/v1/mobile/offline-actions').set(as(staff)).send({ deviceId: device, deviceNow: new Date().toISOString(), actions: [{ ...base, clientId: 'late-answer-1', answeredAt }] }).expect(200)).body;
    expect(r.results[0].outcome).toBe('accepted_late');
    const resp = (await t.http.get(`/v1/attestation-campaigns/${c2}/responses`).set(as(author)).expect(200)).body;
    expect(resp.find((x: { userId: string }) => x.userId === staff.id).status).toBe('declined');
    // An answer dated after the close does not count.
    const c3 = await newCampaign('Visitor policy');
    const s3 = (await t.http.get(`/v1/mobile/sync?deviceId=${device}`).set(as(staff)).expect(200)).body;
    const tok = s3.upserts.find((u: { id: string }) => u.id === c3).data.offlineToken;
    await t.http.post(`/v1/attestation-campaigns/${c3}/close`).set(as(author)).expect(200);
    const late = (await t.http.post('/v1/mobile/offline-actions').set(as(staff)).send({ deviceId: device, deviceNow: new Date().toISOString(), actions: [{ ...base, campaignId: c3, offlineToken: tok, clientId: 'too-late-1', answeredAt: new Date().toISOString() }] }).expect(200)).body;
    expect(late.results[0].outcome).toBe('conflict_campaign_closed');
  });

  it('signs a device out', async () => {
    await t.http.delete(`/v1/devices/${device}`).set(as(staff)).expect(200);
    expect((await t.http.get(`/v1/mobile/sync?deviceId=${device}`).set(as(staff)).expect(410)).body.code).toBe('device_revoked');
  });
});
