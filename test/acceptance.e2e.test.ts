/**
 * Backend acceptance: the 15 core workflows, run in order through the public API as one tenant would
 * live them. Each test is one workflow (W01..W15), and later workflows build on earlier ones, the way
 * a design partner would use the platform. docs/acceptance.md maps each workflow to deeper suites.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { approve, assign, newTenant, newUser, roleId, startApp, type TestApp, type TestTenant } from './helpers.js';

type U = { id: string; token: string };
let t: TestApp;
let ten: TestTenant;
let fin: string;
const u: Record<string, U> = {};
const ids: Record<string, string> = {};
const as = (k: string) => ten.auth(u[k]!.token);

beforeAll(async () => {
  t = await startApp();
});
afterAll(() => t.close());

describe('core workflows', () => {
  it('W01 onboards a tenant with its defaults', async () => {
    ten = await newTenant(t, 'acc');
    const perms = await t.http.get('/v1/me/permissions').set(ten.auth()).expect(200);
    expect(perms.body.length).toBeGreaterThan(50);
    const roles = (await t.http.get('/v1/roles').set(ten.auth()).expect(200)).body.map((r: { code: string }) => r.code);
    expect(roles).toEqual(expect.arrayContaining(['TENANT_ADMIN', 'CRO', 'RISK_MANAGER', 'RISK_OWNER', 'CONTROL_TESTER', 'COMPLIANCE_OFFICER', 'AUDITOR', 'BOARD_MEMBER', 'EMPLOYEE']));
    expect((await t.http.get('/v1/regulator-rules').set(ten.auth()).expect(200)).body).toHaveLength(6);
  });

  it('W02 builds the org structure, users and scoped roles', async () => {
    fin = (await t.http.post('/v1/org-units').set(ten.auth()).send({ parentId: ten.rootOrgUnitId, code: 'FIN', name: 'Finance', type: 'business_unit' }).expect(201)).body.id;
    const cur = await t.http.get(`/v1/org-units/${ten.rootOrgUnitId}`).set(ten.auth()).expect(200);
    await t.http.patch(`/v1/org-units/${ten.rootOrgUnitId}`).set(ten.auth()).set('if-match', String(cur.headers.etag)).send({ entityTypes: ['company', 'listed_entity', 'india_body_corporate'] }).expect(200);
    const people: [string, string, string][] = [['cro', 'CRO', ten.rootOrgUnitId], ['manager', 'RISK_MANAGER', ten.rootOrgUnitId], ['owner', 'RISK_OWNER', fin], ['tester', 'CONTROL_TESTER', fin], ['officer', 'COMPLIANCE_OFFICER', ten.rootOrgUnitId], ['board', 'BOARD_MEMBER', ten.rootOrgUnitId], ['clerk', 'EMPLOYEE', fin]];
    for (const [k, role, scope] of people) {
      u[k] = await newUser(t, ten, scope, k);
      await assign(t, ten, u[k]!.id, await roleId(t, ten, role), scope);
    }
    const perms = (await t.http.get('/v1/me/permissions').set(as('owner')).expect(200)).body as { object: string; activity: string; scopeOrgId: string }[];
    expect(perms).toContainEqual(expect.objectContaining({ object: 'RISK', activity: 'CREATE', scopeOrgId: fin }));
  });

  it('W03 identifies a risk and gets it approved', async () => {
    const cats = (await t.http.get('/v1/risk-categories').set(ten.auth()).expect(200)).body as { id: string; code: string }[];
    ids.cat = cats.find((c) => c.code === 'OP_EXTERNAL_FRAUD')!.id;
    const r = await t.http.post('/v1/risks').set(as('owner')).send({ title: 'Payment fraud through changed vendor bank details', orgUnitId: fin, categoryId: ids.cat, ownerId: u.owner!.id }).expect(201);
    const risk = (ids.risk = r.body.id as string);
    await t.http.post(`/v1/risks/${risk}/submit`).set(as('owner')).expect(200);
    await expect(approve(t, { ten }, u.owner!.token, risk)).rejects.toThrow();
    await approve(t, { ten }, u.manager!.token, risk);
    expect((await t.http.get(`/v1/risks/${ids.risk}`).set(as('owner')).expect(200)).body.status).toBe('active');
  });

  it('W04 assesses inherent and residual risk with approval', async () => {
    for (const [kind, l, i] of [['inherent', 5, 5], ['residual', 3, 4]] as const) {
      const a = await t.http.post(`/v1/risks/${ids.risk}/assessments`).set(as('owner')).send({ kind, ratings: { likelihood: { level: l, rationale: 'Two attempts last quarter' }, impact: { level: i } } }).expect(201);
      await t.http.post(`/v1/assessments/${a.body.id}/submit`).set(as('owner')).expect(200);
      await approve(t, { ten }, u.manager!.token, a.body.id);
    }
    const heat = await t.http.get('/v1/reports/heatmap?scoreType=residual').set(as('manager')).expect(200);
    expect(heat.body.cells).toEqual([expect.objectContaining({ likelihood: 3, impact: 4, band: 'HIGH' })]);
  });

  it('W05 sets risk appetite and flags a breach', async () => {
    const a = await t.http.post('/v1/appetite').set(as('manager')).send({ orgUnitId: fin, statement: 'Finance accepts at most medium residual fraud risk', toleranceScore: 9 }).expect(201);
    await t.http.post(`/v1/appetite/${a.body.id}/approve`).set(as('cro')).expect(200);
    const breaches = await t.http.get('/v1/appetite/breaches').set(as('manager')).expect(200);
    expect(breaches.body).toEqual([expect.objectContaining({ riskId: ids.risk })]);
  });

  it('W06 decides treatment with second-line approval', async () => {
    const tr = await t.http.post(`/v1/risks/${ids.risk}/treatment`).set(as('owner')).send({ decision: 'mitigate', rationale: 'Add a call-back check before any bank detail change' }).expect(201);
    await approve(t, { ten }, u.manager!.token, tr.body.id);
    expect((await t.http.get(`/v1/risks/${ids.risk}`).set(as('owner')).expect(200)).body.treatment).toBe('mitigate');
  });

  it('W07 tracks an action plan to completion with evidence', async () => {
    const a = await t.http.post(`/v1/risks/${ids.risk}/action-plans`).set(as('manager')).send({ title: 'Introduce call-back verification', ownerId: u.owner!.id, dueDate: '2027-03-31', evidenceRequired: true }).expect(201);
    await t.http.patch(`/v1/action-plans/${a.body.id}`).set(as('owner')).set('if-match', '"1"').send({ status: 'done' }).expect(400);
    await t.http.post('/v1/documents').set(as('owner')).field('objectType', 'ACTION_PLAN').field('objectId', a.body.id).field('title', 'Call-back procedure v1')
      .attach('file', Buffer.from('Call-back procedure approved by the CFO.'), { filename: 'procedure.txt', contentType: 'text/plain' }).expect(201);
    await t.http.patch(`/v1/action-plans/${a.body.id}`).set(as('owner')).set('if-match', '"1"').send({ status: 'done', completionNote: 'Live from 1 Jan' }).expect(200);
  });

  it('W08 monitors a KRI and raises an issue on a persistent breach', async () => {
    const k = await t.http.post('/v1/indicators').set(as('manager')).send({ code: 'VENDOR_CHG_UNVERIFIED', kind: 'KRI', name: 'Bank detail changes without call-back', riskId: ids.risk, orgUnitId: fin, unit: 'count', frequency: 'monthly', direction: 'higher_is_worse', amber: 1, red: 3, ownerId: u.owner!.id }).expect(201);
    for (const p of ['2026-09-30', '2026-10-31', '2026-11-30']) await t.http.post(`/v1/indicators/${k.body.id}/values`).set(as('owner')).send({ periodEnd: p, value: 5 }).expect(201);
    const issues = await t.http.get('/v1/issues?sourceType=kri').set(as('owner')).expect(200);
    expect(issues.body).toEqual([expect.objectContaining({ sourceId: k.body.id, status: 'open' })]);
  });

  it('W09 maps a control to the risk and attests that it operates', async () => {
    const c = await t.http.post('/v1/controls').set(as('manager')).send({ title: 'Call-back check before bank detail changes', type: 'preventive', nature: 'manual', frequency: 'event', keyControl: true, ownerId: u.owner!.id, orgUnitId: fin }).expect(201);
    ids.control = c.body.id;
    await t.http.put(`/v1/risks/${ids.risk}/controls/${ids.control}`).set(as('manager')).send({ designRating: 'effective', rationale: 'Second person confirms by phone' }).expect(200);
    await t.http.post(`/v1/controls/${ids.control}/attestations`).set(as('owner')).send({ period: '2026-Q4', result: 'operating' }).expect(201);
    expect((await t.http.get(`/v1/risks/${ids.risk}/control-effectiveness`).set(as('owner')).expect(200)).body.overall).toBe('effective');
  });

  it('W10 tests the control independently; a failure raises an issue', async () => {
    const ct = await t.http.post('/v1/control-tests').set(as('officer')).send({ controlId: ids.control, period: '2027-Q1', testerId: u.tester!.id, dueDate: '2027-04-30' }).expect(201);
    await t.http.patch(`/v1/control-tests/${ct.body.id}`).set(as('tester')).send({
      steps: [{ description: 'Sample bank detail changes', result: 'fail' }],
      samples: Array.from({ length: 25 }, (_, n) => (n === 7 ? { reference: 'VBC-8', result: 'exception', notes: 'No call-back logged' } : { reference: `VBC-${n + 1}`, result: 'pass' })),
      conclusion: 'One of 25 sampled changes had no call-back.',
    }).expect(200);
    await t.http.post(`/v1/control-tests/${ct.body.id}/submit`).set(as('tester')).expect(200);
    await t.http.post(`/v1/control-tests/${ct.body.id}/review`).set(as('tester')).send({ decision: 'sign_off' }).expect(403);
    const r = await t.http.post(`/v1/control-tests/${ct.body.id}/review`).set(as('officer')).send({ decision: 'sign_off' }).expect(200);
    expect(r.body.issue.created).toBe(true);
    ids.issue = r.body.issue.id;
  });

  it('W11 measures compliance coverage for an applicable framework', async () => {
    const fw = (await t.http.get('/v1/frameworks').set(as('officer')).expect(200)).body.find((f: { code: string }) => f.code === 'IN_SEBI_LODR_REG21');
    const reqs = (await t.http.get(`/v1/frameworks/${fw.id}/requirements`).set(as('officer')).expect(200)).body as { id: string; ref: string }[];
    await t.http.put(`/v1/controls/${ids.control}/requirements/${reqs[0]!.id}`).set(as('officer')).send({ coverage: 'partial', rationale: 'Supports the fraud-risk part of the policy' }).expect(200);
    const cov = await t.http.get(`/v1/compliance/coverage?frameworkId=${fw.id}&orgUnitId=${fin}`).set(as('officer')).expect(200);
    expect(cov.body.items.length).toBe(reqs.length);
    // The mapped control failed its test in W10, so the requirement is still a gap, with the reason visible.
    const item = cov.body.items.find((i: { ref: string }) => i.ref === reqs[0]!.ref);
    expect(item).toMatchObject({ applicable: true, status: 'gap', controls: [expect.objectContaining({ controlId: ids.control, coverage: 'partial', effectiveness: 'ineffective' })] });
  });

  it('W12 handles an incident within regulator deadlines', async () => {
    const i = await t.http.post('/v1/incidents/intake').set(as('clerk')).send({ title: 'Phishing call requested a bank detail change', cyber: true }).expect(201);
    expect(i.body.regulatoryClocks.map((c: { ruleCode: string }) => c.ruleCode)).toEqual(['CERTIN_6H']);
    const cur = await t.http.get(`/v1/incidents/${i.body.id}`).set(as('manager')).expect(200);
    await t.http.patch(`/v1/incidents/${i.body.id}`).set(as('manager')).set('if-match', String(cur.headers.etag)).send({ severity: 'medium', rootCause: 'Social engineering', rootCauseCategory: 'external' }).expect(200);
    await t.http.post(`/v1/incidents/${i.body.id}/links`).set(as('manager')).send({ linkedType: 'risk', linkedId: ids.risk, role: 'realised' }).expect(200);
    await t.http.post(`/v1/regulatory-clocks/${i.body.regulatoryClocks[0].id}/submission`).set(as('officer')).send({ submissionRef: 'CERTIN-ACK-1' }).expect(200);
    expect((await t.http.post(`/v1/incidents/${i.body.id}/close`).set(as('manager')).expect(200)).body.incident.status).toBe('closed');
  });

  it('W13 remediates the control failure and validates the fix independently', async () => {
    const r = await t.http.post(`/v1/issues/${ids.issue}/remediation`).set(as('owner')).send({ title: 'Make call-back a mandatory ERP field', ownerId: u.owner!.id, dueDate: '2027-02-28', evidenceRequired: false }).expect(201);
    await t.http.patch(`/v1/action-plans/${r.body.actions[0].id}`).set(as('owner')).set('if-match', '"1"').send({ status: 'done' }).expect(200);
    await t.http.post(`/v1/issues/${ids.issue}/validation-request`).set(as('owner')).send({ note: 'ERP now blocks saving without call-back' }).expect(200);
    await t.http.post(`/v1/issues/${ids.issue}/validation`).set(as('owner')).send({ decision: 'close', note: 'self' }).expect(403);
    const v = await t.http.post(`/v1/issues/${ids.issue}/validation`).set(as('officer')).send({ decision: 'close', note: 'Tested 10 changes; all blocked without call-back' }).expect(200);
    expect(v.body.issue.status).toBe('closed');
  });

  it('W14 prepares, approves and releases the board pack', async () => {
    const p = await t.http.post('/v1/board-packs').set(as('manager')).send({ period: '2026-Q4' }).expect(201);
    const cur = await t.http.get(`/v1/board-packs/${p.body.id}`).set(as('manager')).expect(200);
    const text = Object.fromEntries(['summary', 'risks', 'appetite', 'controls', 'incidents', 'issues', 'outlook'].map((k) => [k, `Q4 commentary on ${k}`]));
    await t.http.patch(`/v1/board-packs/${p.body.id}/commentary`).set(as('manager')).set('if-match', String(cur.headers.etag)).send(text).expect(200);
    await t.http.post(`/v1/board-packs/${p.body.id}/submit`).set(as('manager')).expect(200);
    await approve(t, { ten }, u.cro!.token, p.body.id);
    await t.http.post(`/v1/board-packs/${p.body.id}/release`).set(as('cro')).expect(200);
    const read = await t.http.get(`/v1/board-packs/${p.body.id}`).set(as('board')).expect(200);
    expect(read.body).toMatchObject({ status: 'released', integrity: 'verified' });
  });

  it('W15 proves the audit trail and hands out evidence of it', async () => {
    const v = await t.http.post('/v1/audit/verify').set(ten.auth()).expect(200);
    expect(v.body).toMatchObject({ ok: true });
    expect(v.body.checked).toBeGreaterThan(60);
    const hist = await t.http.get(`/v1/audit/history/RISK/${ids.risk}`).set(ten.auth()).expect(200);
    expect(hist.body[0].action).toBe('create');
    expect(hist.body.length).toBeGreaterThanOrEqual(4); // created, approved, treated, scored
    const events = await t.http.get('/v1/events?type=issue.status_changed').set(ten.auth()).expect(200);
    expect(events.body.some((e: { objectId: string; payload: { status: string } }) => e.objectId === ids.issue && e.payload.status === 'closed')).toBe(true);
    const x = await t.http.get('/v1/reports/exports/risk_register/xlsx').set(as('manager')).expect(200);
    expect(x.headers['content-type']).toMatch(/spreadsheetml/);
  });
});
