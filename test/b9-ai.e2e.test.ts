import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AI_PROVIDER, type StubProvider } from '../src/ai/provider.js';
import { AiJobs } from '../src/ai/ai.module.js';
import { activeRisk, asApp, assign, controlWorld, newControl, newUser, roleId, startApp, type ControlWorld, type TestApp } from './helpers.js';

let t: TestApp;
let w: ControlWorld;
let stub: StubProvider;
let cro: { id: string; token: string };
const as = (u: { token: string }) => w.ten.auth(u.token);

beforeAll(async () => {
  t = await startApp({ AI_PROVIDER: 'stub' });
  stub = t.app.get(AI_PROVIDER) as StubProvider;
  w = await controlWorld(t, 'ai');
  cro = await newUser(t, w.ten, w.ten.rootOrgUnitId, 'Cro');
  await assign(t, w.ten, cro.id, await roleId(t, w.ten, 'CRO'), w.ten.rootOrgUnitId);
});
afterAll(() => t.close());

describe('gateway, switch and logs (AIA-01, AIA-05)', () => {
  it('is off until the tenant turns it on, and registers the assistant in the AI inventory', async () => {
    const r = await activeRisk(t, w, 'Fraudsters impersonate suppliers to divert payments');
    const off = await t.http.post('/v1/ai/suggest/risk-category').set(as(w.manager)).send({ riskId: r.id }).expect(409);
    expect(off.body.code).toBe('ai_disabled');
    await t.http.put('/v1/ai/settings').set(as(w.manager)).send({ enabled: true }).expect(403);
    const s = (await t.http.put('/v1/ai/settings').set(w.ten.auth()).send({ enabled: true, monthlyTokenLimit: 500_000 }).expect(200)).body;
    expect(s).toMatchObject({ enabled: true, platform: { provider: 'stub', region: 'ap-south-1' } });
    const inv = (await t.http.get('/v1/ai-systems').set(w.ten.auth()).expect(200)).body;
    expect(inv.find((x: { managedByPlatform: boolean }) => x.managedByPlatform)).toMatchObject({ name: 'ERM platform AI assistant', effectiveTier: 'low' });
  });

  it('redacts personal data before the model sees it, restores it after, and logs the call', async () => {
    const r = (await t.http.post('/v1/risks').set(as(w.owner)).send({ title: 'Payment fraud reported by ravi.k@vendor.test', description: 'Call +91 98765 43210 about PAN ABCDE1234F', orgUnitId: w.fin, categoryId: w.cat.OP_EXECUTION, ownerId: w.owner.id }).expect(201)).body;
    const before = stub.seen.length;
    const s = (await t.http.post('/v1/ai/suggest/risk-category').set(as(w.manager)).send({ riskId: r.id }).expect(201)).body;
    const sent = stub.seen.at(-1)!;
    expect(stub.seen.length).toBe(before + 1);
    for (const secret of ['ravi.k@vendor.test', '98765 43210', 'ABCDE1234F']) expect(sent.prompt).not.toContain(secret);
    expect(sent.prompt).toContain('[EMAIL_1]');
    expect(s).toMatchObject({ kind: 'risk_category', status: 'pending', targetId: r.id });
    const calls = (await t.http.get(`/v1/ai/calls?purposeId=${r.id}`).set(w.ten.auth()).expect(200)).body;
    expect(calls[0]).toMatchObject({ task: 'risk_category', status: 'ok', provider: 'stub', region: 'ap-south-1' });
    expect(calls[0].redactions).toBeGreaterThanOrEqual(3);
    const full = (await t.http.get(`/v1/ai/calls/${calls[0].id}`).set(w.ten.auth()).expect(200)).body;
    expect(full.promptRedacted).not.toContain('ABCDE1234F');
  });

  it('rejects made-up answers, retries once, and logs both attempts', async () => {
    const r = await activeRisk(t, w, 'Core banking outage at month end');
    stub.queue.push('{"categoryId": "00000000-0000-0000-0000-000000000000", "confidence": 0.9, "rationale": "invented"}', 'not json at all');
    const res = await t.http.post('/v1/ai/suggest/risk-category').set(as(w.manager)).send({ riskId: r.id }).expect(422);
    expect(res.body.code).toBe('ai_unusable_answer');
    const calls = (await t.http.get(`/v1/ai/calls?purposeId=${r.id}`).set(w.ten.auth()).expect(200)).body;
    expect(calls.map((c: { status: string }) => c.status)).toEqual(['invalid_output', 'invalid_output']);
    expect((await t.http.get('/v1/ai/suggestions?targetId=' + r.id).set(as(w.manager)).expect(200)).body).toHaveLength(0);
    // A good second attempt is used.
    stub.queue.push('{"oops": true}');
    await t.http.post('/v1/ai/suggest/risk-category').set(as(w.manager)).send({ riskId: r.id }).expect(201);
  });

  it('stops at the monthly budget and when a task is switched off', async () => {
    await t.http.put('/v1/ai/settings').set(w.ten.auth()).send({ disabledTasks: ['duplicate_risks'] }).expect(200);
    const r = await activeRisk(t, w, 'Another risk');
    expect((await t.http.post('/v1/ai/suggest/duplicate-risks').set(as(w.manager)).send({ riskId: r.id }).expect(409)).body.code).toBe('ai_task_disabled');
    await t.http.put('/v1/ai/settings').set(w.ten.auth()).send({ disabledTasks: [], monthlyTokenLimit: 1 }).expect(200);
    expect((await t.http.post('/v1/ai/suggest/risk-category').set(as(w.manager)).send({ riskId: r.id }).expect(429)).body.code).toBe('ai_budget_exhausted');
    await t.http.put('/v1/ai/settings').set(w.ten.auth()).send({ monthlyTokenLimit: 5_000_000 }).expect(200);
  });
});

describe('suggestions and decisions (AIA-02..05)', () => {
  it('applies an accepted category change through the normal rights, and records a rejection', async () => {
    const r = await activeRisk(t, w, 'Fraudsters forge supplier bank change letters');
    const s = (await t.http.post('/v1/ai/suggest/risk-category').set(as(w.manager)).send({ riskId: r.id }).expect(201)).body;
    // The HR owner cannot see the Finance risk's suggestion at all.
    await t.http.get(`/v1/ai/suggestions/${s.id}`).set(as(w.hrOwner)).expect(404);
    // Someone with display but not change rights cannot accept.
    const auditor = await newUser(t, w.ten, w.ten.rootOrgUnitId, 'Auditor');
    await assign(t, w.ten, auditor.id, await roleId(t, w.ten, 'AUDITOR'), w.ten.rootOrgUnitId);
    await t.http.post(`/v1/ai/suggestions/${s.id}/decision`).set(as(auditor)).send({ decision: 'accept' }).expect(403);
    const ok = (await t.http.post(`/v1/ai/suggestions/${s.id}/decision`).set(as(w.manager)).send({ decision: 'accept', note: 'Agreed' }).expect(200)).body;
    expect(ok.status).toBe('accepted');
    const risk = (await t.http.get(`/v1/risks/${r.id}`).set(as(w.manager)).expect(200)).body;
    expect(risk.categoryId).toBe(s.payload.categoryId);
    await t.http.post(`/v1/ai/suggestions/${s.id}/decision`).set(as(w.manager)).send({ decision: 'reject' }).expect(409);
  });

  it('maps a control only to real requirements the person selects', async () => {
    const c = await newControl(t, w, 'Least privilege and MFA review for privileged access to critical systems');
    // ISO 27001 carries clause numbers only (licensed text), so use a framework written in our own words.
    const fw = (await t.http.get('/v1/frameworks').set(w.ten.auth()).expect(200)).body.find((f: { code: string }) => f.code === 'IN_RBI_CYBER_2026');
    const s = (await t.http.post('/v1/ai/suggest/control-requirements').set(as(w.officer)).send({ controlId: c.id, frameworkId: fw.id }).expect(201)).body;
    expect(s.payload.matches.length).toBeGreaterThan(0);
    const pick = s.payload.matches[0].requirementId;
    await t.http.post(`/v1/ai/suggestions/${s.id}/decision`).set(as(w.officer)).send({ decision: 'accept', selected: [pick] }).expect(200);
    const mapped = await asApp(w.ten.tenantId, (q) => q.query('SELECT requirement_id FROM control_requirement_map WHERE control_id = $1', [c.id]));
    expect(mapped.rows.map((x) => x.requirement_id)).toEqual([pick]);
  });

  it('extracts facts from a document with quotes that point at the exact text', async () => {
    const risk = await activeRisk(t, w, 'Access review evidence');
    const body = 'Access review report.\nPeriod covered: 1 April 2026 to 30 June 2026.\nReviewed by the Head of IT Security.\nAccounts removed: 37.';
    const doc = (await t.http.post('/v1/documents').set(as(w.owner)).field('objectType', 'RISK').field('objectId', risk.id).field('title', 'Q1 access review')
      .attach('file', Buffer.from(body), { filename: 'review.txt', contentType: 'text/plain' }).expect(201)).body;
    stub.queue.push(JSON.stringify({ fields: [
      { name: 'accounts_removed', value: '37', quote: 'Accounts removed: 37.' },
      { name: 'period', value: 'Q1', quote: 'Period covered: 1 January 2026' }, // not in the document
    ] }));
    const s = (await t.http.post('/v1/ai/suggest/evidence-extraction').set(as(w.owner)).send({ documentId: doc.id, fields: [{ name: 'accounts_removed', description: 'accounts removed' }, { name: 'period', description: 'period covered' }] }).expect(201)).body;
    expect(s.payload.fields).toHaveLength(1);
    expect(s.payload.missing).toEqual(['period']);
    const f = s.payload.fields[0];
    expect(body.slice(f.start, f.end)).toBe('Accounts removed: 37.');
    await t.http.post(`/v1/ai/suggestions/${s.id}/decision`).set(as(w.owner)).send({ decision: 'accept' }).expect(200);
    const facts = (await t.http.get(`/v1/ai/documents/${doc.id}/facts`).set(as(w.owner)).expect(200)).body;
    expect(facts[0]).toMatchObject({ name: 'accounts_removed', value: '37', version: 1 });
  });

  it('drafts narratives only from computed facts, and keeps a person\'s edits', async () => {
    stub.queue.push(JSON.stringify({ text: 'We now hold 999 active risks, a record high for the bank.' }));
    stub.queue.push(JSON.stringify({ text: 'We now hold 998 active risks, still a record high.' }));
    const bad = await t.http.post('/v1/ai/suggest/narrative').set(as(cro)).send({ kind: 'risk_profile_summary' }).expect(422);
    expect(bad.body.detail).toMatch(/numbers not in the facts/);
    const s = (await t.http.post('/v1/ai/suggest/narrative').set(as(cro)).send({ kind: 'risk_profile_summary' }).expect(201)).body;
    expect(s.payload.facts.activeRisks ?? s.payload.facts.active_risks).toBeGreaterThan(0);
    const d = (await t.http.post(`/v1/ai/suggestions/${s.id}/decision`).set(as(cro)).send({ decision: 'accept', editedText: 'Our risk profile is stable this quarter and nothing needs escalation.' }).expect(200)).body;
    expect(d.applied).toMatchObject({ editedByPerson: true, numbersNotInFacts: [] });
  });

  it('evaluates the configured model and reports drift signals', async () => {
    const e = (await t.http.post('/v1/ai/evaluations').set(w.ten.auth()).expect(201)).body;
    expect(e.metrics.byTask.risk_category.cases).toBe(3);
    expect(e.metrics.groundingViolations).toBe(0);
    expect(typeof e.passed).toBe('boolean');
    const m = (await t.http.get('/v1/ai/monitoring').set(w.ten.auth()).expect(200)).body;
    expect(m.acceptance.find((a: { kind: string }) => a.kind === 'risk_category')).toBeTruthy();
    expect(m.calls.calls7d).toBeGreaterThan(5);
  });
});

describe('regulatory change monitoring (RCM-01..03)', () => {
  let server: Server;
  let feedUrl: string;
  beforeAll(async () => {
    server = createServer((req, res) => {
      res.setHeader('content-type', 'application/rss+xml');
      res.end(`<?xml version="1.0"?><rss version="2.0"><channel><title>RBI</title>
        <item><title>Reporting of cyber security incidents</title><link>https://rbi.example/n/1</link><guid>n-1</guid><pubDate>Mon, 14 Dec 2026 10:00:00 +0530</pubDate>
        <description><![CDATA[<p>Regulated entities shall report cyber security incidents within 6 hours of detection. Access control rules for information systems must be reviewed. Effective 2027-01-01.</p>]]></description></item>
        <item><title>Tender notice</title><link>https://rbi.example/n/2</link><guid>n-2</guid></item></channel></rss>`);
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
    feedUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/rss.xml`;
  });
  afterAll(() => new Promise<void>((r) => server.close(() => r())));

  it('starts every tenant with RBI, SEBI and the other regulators, and polls a feed once per item', async () => {
    const feeds = (await t.http.get('/v1/reg-feeds').set(as(w.officer)).expect(200)).body;
    expect(feeds.map((f: { regulator: string }) => f.regulator)).toEqual(expect.arrayContaining(['RBI', 'SEBI', 'IRDAI', 'CERT-In', 'MeitY']));
    const f = (await t.http.post('/v1/reg-feeds').set(as(w.officer)).send({ regulator: 'RBI', name: 'Test feed', kind: 'rss', url: feedUrl }).expect(201)).body;
    const p1 = (await t.http.post(`/v1/reg-feeds/${f.id}/poll`).set(as(w.officer)).expect(200)).body;
    expect(p1).toMatchObject({ found: 2, added: 2 });
    expect((await t.http.post(`/v1/reg-feeds/${f.id}/poll`).set(as(w.officer)).expect(200)).body.added).toBe(0);
    const manual = feeds.find((x: { regulator: string }) => x.regulator === 'CERT-In');
    const i = (await t.http.post('/v1/reg-changes/intake').set(as(w.officer)).send({ feedId: manual.id, items: [{ title: 'CERT-In advisory on VPN appliances', text: 'Organisations must patch VPN appliances.' }] }).expect(201)).body;
    expect(i.added).toBe(1);
  });

  it('suggests a summary and impacts, then raises issues for control owners when the reviewer finds impact', async () => {
    const changes = (await t.http.get('/v1/reg-changes?regulator=RBI').set(as(w.officer)).expect(200)).body;
    const ch = changes.find((c: { title: string }) => c.title === 'Reporting of cyber security incidents');
    const a = (await t.http.post(`/v1/reg-changes/${ch.id}/analyse`).set(as(w.officer)).expect(200)).body;
    expect(a.summary.payload.obligations.length).toBeGreaterThan(0);
    expect(a.summary.payload.effectiveDate).toBe('2027-01-01');
    // Accept the summary, and add an impact by hand on a requirement a control is mapped to.
    await t.http.post(`/v1/ai/suggestions/${a.summary.id}/decision`).set(as(w.officer)).send({ decision: 'accept' }).expect(200);
    const mapped = (await asApp(w.ten.tenantId, (q) => q.query('SELECT m.requirement_id, m.control_id FROM control_requirement_map m LIMIT 1'))).rows[0];
    await t.http.post(`/v1/reg-changes/${ch.id}/decision`).set(as(w.officer)).set('if-match', '"1"').send({ decision: 'impact', note: 'Changes our incident reporting.' }).expect(409); // not assigned
    await t.http.post(`/v1/reg-changes/${ch.id}/assign`).set(as(w.officer)).send({ reviewerId: w.officer.id }).expect(200);
    let got = await t.http.get(`/v1/reg-changes/${ch.id}`).set(as(w.officer)).expect(200);
    await t.http.post(`/v1/reg-changes/${ch.id}/decision`).set(as(w.officer)).set('if-match', got.headers.etag!).send({ decision: 'impact', note: 'Changes our incident reporting.' }).expect(409); // no impacts
    await t.http.put(`/v1/reg-changes/${ch.id}/impacts`).set(as(w.officer)).send({ requirementId: mapped.requirement_id, note: 'Access control review' }).expect(200);
    got = await t.http.get(`/v1/reg-changes/${ch.id}`).set(as(w.officer)).expect(200);
    expect(got.body.summary).toBeTruthy();
    const d = (await t.http.post(`/v1/reg-changes/${ch.id}/decision`).set(as(w.officer)).set('if-match', got.headers.etag!).send({ decision: 'impact', note: 'Changes our access review obligations.', dueInDays: 45 }).expect(200)).body;
    expect(d.status).toBe('impact');
    expect(d.issues).toHaveLength(1);
    expect(d.issues[0].controlId).toBe(mapped.control_id);
    // The change closes once its issues are closed.
    await t.owner.query("UPDATE issue SET status = 'closed' WHERE id = $1", [d.issues[0].id]);
    expect((await t.app.get(AiJobs).runTenant(w.ten.tenantId)).regClosed).toBe(1);
  });
});

describe('emerging risk (EMR-01, EMR-02)', () => {
  it('watches, tags signals (by AI suggestion), shows the trend and promotes into the register', async () => {
    const e = (await t.http.post('/v1/emerging-risks').set(as(w.manager)).send({ title: 'Deepfake voice fraud against treasury', description: 'Attackers clone executive voices to authorise payments.', horizon: '0-1y', velocity: 'fast', potentialImpact: 4, ownerId: w.manager.id, reviewOn: '2027-03-31' }).expect(201)).body;
    const now = Date.now();
    const sig = (i: number, days: number) => ({ externalId: `s${i}`, title: `Deepfake voice fraud cases rising at banks ${i}`, publishedAt: new Date(now - days * 864e5).toISOString(), body: 'Deepfake voice fraud against treasury teams is growing.' });
    const r = (await t.http.post('/v1/signals').set(as(w.manager)).send({ source: 'news', signals: [sig(1, 5), sig(2, 20), sig(3, 40), sig(4, 60)] }).expect(201)).body;
    expect(r).toMatchObject({ added: 4, tagSuggestions: 4 });
    const pending = (await t.http.get('/v1/ai/suggestions?kind=signal_tags&status=pending').set(as(w.manager)).expect(200)).body;
    expect(pending).toHaveLength(4);
    for (const s of pending) {
      expect(s.payload.emergingRiskId).toBe(e.id);
      await t.http.post(`/v1/ai/suggestions/${s.id}/decision`).set(as(w.manager)).send({ decision: 'accept' }).expect(200);
    }
    const again = (await t.http.post('/v1/signals').set(as(w.manager)).send({ source: 'news', signals: [sig(1, 5)] }).expect(201)).body;
    expect(again.duplicates).toBe(1);
    const got = (await t.http.get(`/v1/emerging-risks/${e.id}`).set(as(w.manager)).expect(200)).body;
    expect(got.trend.direction).toBe('rising');
    expect(got.signals[0].taggedBy).toBe('ai');
    const p = (await t.http.post(`/v1/emerging-risks/${e.id}/promote`).set(as(w.manager)).send({ orgUnitId: w.fin, categoryId: w.cat.OP_EXTERNAL_FRAUD }).expect(200)).body;
    expect(p.status).toBe('promoted');
    expect(p.risk.riskNo).toMatch(/^R-/);
    await t.http.post(`/v1/emerging-risks/${e.id}/dismiss`).set(as(w.manager)).send({ reason: 'Already promoted, should fail' }).expect(409);
  });
});

describe('AI governance (AIG-01, AIG-02)', () => {
  it('tiers AI systems and runs an assessment against NIST AI RMF with ISO/IEC 42001 mapping', async () => {
    const s = (await t.http.post('/v1/ai-systems').set(as(w.manager)).send({
      name: 'Retail credit scoring model', purpose: 'Scores retail loan applications for credit approval', ownerId: w.manager.id, orgUnitId: w.fin,
      deployment: 'built_in_house', lifecycle: 'production', dataCategories: ['financial'], personalData: true, automatedDecisions: true, affects: ['applicants'],
    }).expect(201)).body;
    expect(s).toMatchObject({ effectiveTier: 'high', needsAssessment: true });
    const items = (await t.http.get('/v1/ai-systems/assessment-items').set(as(w.manager)).expect(200)).body;
    expect(items).toHaveLength(19);
    const a = (await t.http.post(`/v1/ai-systems/${s.id}/assessments`).set(as(w.manager)).expect(201)).body;
    await t.http.post(`/v1/ai-assessments/${a.id}/submit`).set(as(w.manager)).expect(409); // incomplete
    const answers = Object.fromEntries(items.map((i: { id: string }, n: number) => [i.id, { status: n % 4 === 0 ? 'partial' : 'implemented', evidence: 'Model risk policy v3' }]));
    const ans = await t.http.put(`/v1/ai-assessments/${a.id}/answers`).set(as(w.manager)).set('if-match', `"${a.rowVersion}"`).send({ answers }).expect(200);
    expect(ans.body.live.overall).toBeGreaterThan(80);
    expect(ans.body.live.iso42001['A.5']).not.toBeNull();
    await t.http.post(`/v1/ai-assessments/${a.id}/submit`).set(as(w.manager)).expect(200);
    await t.http.post(`/v1/ai-assessments/${a.id}/decision`).set(as(w.manager)).send({ decision: 'approve', note: 'Looks fine' }).expect(403);
    const ok = (await t.http.post(`/v1/ai-assessments/${a.id}/decision`).set(as(cro)).send({ decision: 'approve', note: 'Gaps accepted for this year' }).expect(200)).body;
    expect(ok.status).toBe('approved');
    expect((await t.http.get(`/v1/ai-systems/${s.id}`).set(as(w.manager)).expect(200)).body.needsAssessment).toBe(false);
  });
});
