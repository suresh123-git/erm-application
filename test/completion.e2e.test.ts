import { createServer as createHttp, type Server } from 'node:http';
import { createServer as createTcp, type Server as TcpServer } from 'node:net';
import type { AddressInfo } from 'node:net';
import { gunzipSync } from 'node:zlib';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Db } from '../src/database/db.service.js';
import { MAILER } from '../src/notifications/mailer.js';
import type { MemoryMailer } from '../src/notifications/mailer.js';
import { NotificationDispatcher } from '../src/notifications/notifications.js';
import { ReportingService } from '../src/reporting/reporting.service.js';
import { AssessmentService } from '../src/risk/assessments.service.js';
import { env } from './env.js';
import { activeRisk, approve, approvedAssessment, assign, newTenant, newUser, riskWorld, roleId, startApp, token, type RiskWorld, type TestApp } from './helpers.js';

let t: TestApp;
let w: RiskWorld;
let mail: MemoryMailer;
const BASE = 'https://erm.example.test';

beforeAll(async () => {
  t = await startApp({ MAIL_TRANSPORT: 'memory', APP_BASE_URL: BASE });
  w = await riskWorld(t, 'cmp');
  mail = t.app.get(MAILER) as MemoryMailer;
});
afterAll(() => t.close());

const deliver = () => t.app.get(NotificationDispatcher).deliver(w.ten.tenantId);
const email = async (id: string) => (await t.http.get(`/v1/users/${id}`).set(w.ten.auth()).expect(200)).body.email as string;
const sql = <R = Record<string, unknown>>(text: string, params: unknown[] = []) => t.owner.query(text, params).then((r) => r.rows as R[]);

describe('email and team-channel delivery (WFL-05)', () => {
  it('emails urgent notifications at once with a link, and others in the daily digest', async () => {
    mail.sent.length = 0;
    const managerEmail = await email(w.manager.id);
    const ownerEmail = await email(w.owner.id);
    await t.http.post('/v1/incidents/intake').set(w.ten.auth(w.owner.token)).send({ title: 'Payment file sent to wrong bank', orgUnitId: w.fin }).expect(201);
    const risk = await activeRisk(t, w, 'Digest-only risk');
    await t.http.post(`/v1/risks/${risk.id}/action-plans`).set(w.ten.auth(w.manager.token)).send({ title: 'Reconcile bank master', ownerId: w.owner.id, dueDate: '2027-03-31' }).expect(201);
    await deliver();
    const incidentMail = mail.sent.find((m) => m.to === managerEmail && /Incident INC-\d+ reported/.test(m.subject));
    expect(incidentMail).toBeDefined();
    expect(incidentMail!.text).toContain(`${BASE}/incidents/`);
    expect(incidentMail!.html).toContain('Payment file sent to wrong bank');
    expect(mail.sent.some((m) => m.to === ownerEmail && /Action A-\d+ assigned/.test(m.subject))).toBe(false); // not urgent
    const queued = await t.app.get(NotificationDispatcher).digest(w.ten.tenantId, true);
    expect(queued).toBeGreaterThanOrEqual(1);
    await deliver();
    const digest = mail.sent.find((m) => m.to === ownerEmail && m.subject.startsWith('Your ERM summary'));
    expect(digest!.text).toMatch(/Action A-\d+ assigned to you/);
  });

  it('honours preferences, skips inactive people and retries failures', async () => {
    mail.sent.length = 0;
    await t.http.put('/v1/me/notification-preferences').set(w.ten.auth(w.manager.token)).send({ preferences: [{ templateCode: 'incident.*', email: 'off' }, { templateCode: 'approval.requested', email: 'immediate' }] }).expect(200);
    await t.http.post('/v1/incidents/intake').set(w.ten.auth(w.owner.token)).send({ title: 'Second incident', orgUnitId: w.fin }).expect(201);
    mail.failNext = 1;
    const r = await t.http.post('/v1/risks').set(w.ten.auth(w.owner.token)).send({ title: 'Needs approval', orgUnitId: w.fin, categoryId: w.cat.OP_EXECUTION, ownerId: w.owner.id }).expect(201);
    await t.http.post(`/v1/risks/${r.body.id}/submit`).set(w.ten.auth(w.owner.token)).expect(200);
    const managerEmail = await email(w.manager.id);
    const first = await deliver();
    expect(first.failed).toBeGreaterThanOrEqual(1);
    await sql("UPDATE notification_delivery SET next_attempt_at = now() WHERE tenant_id = $1 AND status = 'pending'", [w.ten.tenantId]);
    await deliver();
    expect(mail.sent.filter((m) => m.to === managerEmail && /Incident/.test(m.subject))).toHaveLength(0);
    expect(mail.sent.filter((m) => m.to === managerEmail && m.subject === 'Approval needed')).toHaveLength(1);
    const prefs = await t.http.get('/v1/me/notification-preferences').set(w.ten.auth(w.manager.token)).expect(200);
    expect(prefs.body).toHaveLength(2);
    await t.http.put('/v1/me/notification-preferences').set(w.ten.auth(w.manager.token)).send({ preferences: [] }).expect(200);
  });

  it('posts to Slack and Teams channels, with the webhook URL kept encrypted', async () => {
    const got: { path: string; body: any }[] = [];
    const srv: Server = createHttp((req, res) => {
      let b = '';
      req.on('data', (c) => (b += c));
      req.on('end', () => {
        got.push({ path: req.url ?? '', body: JSON.parse(b) });
        res.writeHead(200).end('ok');
      });
    });
    await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
    try {
      const url = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
      await t.http.post('/v1/chat-channels').set(w.ten.auth(w.manager.token)).send({ kind: 'slack', name: 'x', url, templates: ['*'] }).expect(403);
      await t.http.post('/v1/chat-channels').set(w.ten.auth()).send({ kind: 'slack', name: 'Risk alerts', url: `${url}/slack`, templates: ['incident.*'] }).expect(201);
      await t.http.post('/v1/chat-channels').set(w.ten.auth()).send({ kind: 'teams', name: 'Compliance', url: `${url}/teams`, templates: ['incident.reported'] }).expect(201);
      const stored = await sql<{ urlEnc: string }>('SELECT url_enc AS "urlEnc" FROM chat_channel WHERE tenant_id = $1', [w.ten.tenantId]);
      expect(stored.every((s) => s.urlEnc.startsWith('v1.') && !s.urlEnc.includes('127.0.0.1'))).toBe(true);
      await t.http.post('/v1/incidents/intake').set(w.ten.auth(w.owner.token)).send({ title: 'Ransom note on file share', cyber: true, orgUnitId: w.fin }).expect(201);
      await deliver();
      const slack = got.find((g) => g.path === '/slack')!;
      expect(slack.body.text).toMatch(/Incident INC-\d+ reported/);
      const teams = got.find((g) => g.path === '/teams')!;
      expect(teams.body.attachments[0].content).toMatchObject({ type: 'AdaptiveCard', actions: [{ type: 'Action.OpenUrl' }] });
    } finally {
      srv.close();
    }
  });

  it('sends through a real SMTP conversation', async () => {
    const received: string[] = [];
    const smtp: TcpServer = createTcp((sock) => {
      sock.write('220 test ESMTP\r\n');
      let data = false;
      let buf = '';
      sock.on('data', (chunk) => {
        buf += chunk.toString();
        let i: number;
        while ((i = buf.indexOf('\r\n')) >= 0) {
          const line = buf.slice(0, i);
          buf = buf.slice(i + 2);
          if (data) {
            if (line === '.') {
              data = false;
              sock.write('250 queued\r\n');
            } else received.push(line);
            continue;
          }
          const cmd = line.slice(0, 4).toUpperCase();
          if (cmd === 'EHLO' || cmd === 'HELO') sock.write('250-test\r\n250 OK\r\n');
          else if (cmd === 'DATA') {
            data = true;
            sock.write('354 go\r\n');
          } else if (cmd === 'QUIT') sock.end('221 bye\r\n');
          else sock.write('250 OK\r\n');
        }
      });
    });
    await new Promise<void>((r) => smtp.listen(0, '127.0.0.1', r));
    const a = await startApp({ MAIL_TRANSPORT: 'smtp', SMTP_URL: `smtp://127.0.0.1:${(smtp.address() as AddressInfo).port}?ignoreTLS=true`, MAIL_FROM: 'ERM <erm@example.test>' });
    try {
      await a.http.post('/v1/incidents/intake').set(w.ten.auth(w.owner.token)).send({ title: 'SMTP path check', orgUnitId: w.fin }).expect(201);
      await a.app.get(NotificationDispatcher).deliver(w.ten.tenantId);
      await new Promise((r) => setTimeout(r, 200));
      expect(received.some((l) => /^Subject: Incident INC-\d+ reported/.test(l))).toBe(true);
      expect(received.some((l) => /^From: ERM <erm@example.test>/.test(l))).toBe(true);
    } finally {
      await a.close();
      smtp.close();
    }
  });
});

describe('approval delegation (WFL-04)', () => {
  let deputy: { id: string; token: string };

  it('lets a deputy approve for an absent risk manager, recorded as on behalf of', async () => {
    deputy = await newUser(t, w.ten, w.ten.rootOrgUnitId, 'Deputy');
    await t.http.post('/v1/delegations').set(w.ten.auth(w.manager.token)).send({ delegateId: w.manager.id, validTo: new Date(Date.now() + 86_400_000).toISOString(), reason: 'Self' }).expect(400);
    await t.http.post('/v1/delegations').set(w.ten.auth(w.manager.token)).send({ delegateId: deputy.id, validTo: new Date(Date.now() + 200 * 86_400_000).toISOString(), reason: 'Long leave' }).expect(400);
    const d = await t.http.post('/v1/delegations').set(w.ten.auth(w.manager.token)).send({ delegateId: deputy.id, validTo: new Date(Date.now() + 7 * 86_400_000).toISOString(), reason: 'Annual leave' }).expect(201);
    await t.http.post('/v1/delegations').set(w.ten.auth(w.manager.token)).send({ delegateId: w.owner.id, validTo: new Date(Date.now() + 3 * 86_400_000).toISOString(), reason: 'Overlap' }).expect(409);
    const r = await t.http.post('/v1/risks').set(w.ten.auth(w.owner.token)).send({ title: 'Approved by a deputy', orgUnitId: w.fin, categoryId: w.cat.OP_EXECUTION, ownerId: w.owner.id }).expect(201);
    await t.http.post(`/v1/risks/${r.body.id}/submit`).set(w.ten.auth(w.owner.token)).expect(200);
    const inbox = await t.http.get('/v1/inbox').set(w.ten.auth(deputy.token)).expect(200);
    const step = inbox.body.approvals.find((s: { objectId: string }) => s.objectId === r.body.id);
    expect(step).toMatchObject({ onBehalfOf: w.manager.id });
    const notes = await t.http.get('/v1/notifications').set(w.ten.auth(deputy.token)).expect(200);
    expect(notes.body.items.map((n: { templateCode: string }) => n.templateCode)).toEqual(expect.arrayContaining(['delegation.started', 'approval.requested']));
    await t.http.post(`/v1/approvals/${step.stepId}/decision`).set(w.ten.auth(deputy.token)).send({ decision: 'approve' }).expect(200);
    const rows = await sql<{ decided_by: string; on_behalf_of: string }>('SELECT decided_by, on_behalf_of FROM approval_step WHERE tenant_id = $1 AND id = $2', [w.ten.tenantId, step.stepId]);
    expect(rows[0]).toEqual({ decided_by: deputy.id, on_behalf_of: w.manager.id });
    await t.http.delete(`/v1/delegations/${d.body.id}`).set(w.ten.auth(w.manager.token)).expect(200);
    const r2 = await t.http.post('/v1/risks').set(w.ten.auth(w.owner.token)).send({ title: 'After revocation', orgUnitId: w.fin, categoryId: w.cat.OP_EXECUTION, ownerId: w.owner.id }).expect(201);
    await t.http.post(`/v1/risks/${r2.body.id}/submit`).set(w.ten.auth(w.owner.token)).expect(200);
    expect((await t.http.get('/v1/inbox').set(w.ten.auth(deputy.token)).expect(200)).body.approvals.find((s: { objectId: string }) => s.objectId === r2.body.id)).toBeUndefined();
  });

  it('never lets a delegate approve a request made by the person they cover', async () => {
    await t.http.post('/v1/delegations').set(w.ten.auth(w.manager.token)).send({ delegateId: deputy.id, validTo: new Date(Date.now() + 86_400_000).toISOString(), reason: 'Training day' }).expect(201);
    // The manager raises an appetite-relevant risk themselves and submits it for approval.
    const r = await t.http.post('/v1/risks').set(w.ten.auth(w.manager.token)).send({ title: 'Raised by the manager', orgUnitId: w.fin, categoryId: w.cat.OP_EXECUTION, ownerId: w.owner.id }).expect(201);
    await t.http.post(`/v1/risks/${r.body.id}/submit`).set(w.ten.auth(w.manager.token)).expect(200);
    const steps = await sql<{ id: string }>("SELECT st.id FROM approval_step st JOIN workflow_instance wi ON wi.tenant_id = st.tenant_id AND wi.id = st.instance_id WHERE wi.object_id = $1 AND st.decision IS NULL", [r.body.id]);
    const res = await t.http.post(`/v1/approvals/${steps[0]!.id}/decision`).set(w.ten.auth(deputy.token)).send({ decision: 'approve' }).expect(403);
    expect(res.body.detail).toMatch(/approver role/);
  });
});

describe('leaver handover and DPDP erasure', () => {
  it('lists, dry-runs and hands over open work, skipping what the recipient may not hold', async () => {
    const leaver = await newUser(t, w.ten, w.fin, 'Leaver');
    const successor = await newUser(t, w.ten, w.fin, 'Successor');
    await assign(t, w.ten, leaver.id, await roleId(t, w.ten, 'RISK_OWNER'), w.fin);
    await assign(t, w.ten, successor.id, await roleId(t, w.ten, 'RISK_OWNER'), w.fin);
    const risk = await t.http.post('/v1/risks').set(w.ten.auth(w.manager.token)).send({ title: 'Owned by a leaver', orgUnitId: w.fin, categoryId: w.cat.OP_EXECUTION, ownerId: leaver.id }).expect(201);
    await t.http.post(`/v1/risks/${risk.body.id}/action-plans`).set(w.ten.auth(w.manager.token)).send({ title: 'Leaver action', ownerId: leaver.id, dueDate: '2027-05-31' }).expect(201);
    await t.http.post('/v1/issues').set(w.ten.auth(w.manager.token)).send({ title: 'Leaver issue', severity: 'medium', orgUnitId: w.fin, ownerId: leaver.id }).expect(201);
    const mine = await t.http.get('/v1/me/work').set(w.ten.auth(leaver.token)).expect(200);
    expect(mine.body.counts).toMatchObject({ RISK: 1, ACTION_PLAN: 1, ISSUE: 1 });
    await t.http.post(`/v1/users/${leaver.id}/handover`).set(w.ten.auth(w.manager.token)).send({ toUserId: successor.id }).expect(403);
    const toHr = await t.http.post(`/v1/users/${leaver.id}/handover`).set(w.ten.auth()).send({ toUserId: w.hrOwner.id }).expect(200);
    expect(toHr.body).toMatchObject({ dryRun: true, moved: 0 });
    expect(toHr.body.skipped[0].reason).toMatch(/no RISK DISPLAY permission for this org unit/);
    // Deactivate, then hand over for real.
    const u = await t.http.get(`/v1/users/${leaver.id}`).set(w.ten.auth()).expect(200);
    await t.http.patch(`/v1/users/${leaver.id}`).set(w.ten.auth()).set('if-match', String(u.headers.etag)).send({ status: 'inactive' }).expect(200);
    const orphans = await t.http.get('/v1/admin/orphaned-work').set(w.ten.auth()).expect(200);
    expect(orphans.body.find((o: { user: { id: string } }) => o.user.id === leaver.id).total).toBe(3);
    await t.http.post(`/v1/users/${leaver.id}/erase`).set(w.ten.auth()).expect(409);
    const done = await t.http.post(`/v1/users/${leaver.id}/handover`).set(w.ten.auth()).send({ toUserId: successor.id, dryRun: false }).expect(200);
    expect(done.body).toMatchObject({ moved: 3, skipped: [] });
    const r = await t.http.get(`/v1/risks/${risk.body.id}`).set(w.ten.auth(successor.token)).expect(200);
    expect(r.body.ownerId).toBe(successor.id);
    const hist = await t.http.get(`/v1/audit/history/RISK/${risk.body.id}`).set(w.ten.auth()).expect(200);
    expect(JSON.stringify(hist.body)).toContain('handover');
    const notes = await t.http.get('/v1/notifications').set(w.ten.auth(successor.token)).expect(200);
    expect(notes.body.items[0]).toMatchObject({ templateCode: 'work.handed_over', payload: { count: 3 } });

    // Erasure: pseudonymised, personal data gone, old token no longer works.
    const erased = await t.http.post(`/v1/users/${leaver.id}/erase`).set(w.ten.auth()).expect(200);
    expect(erased.body.erased).toBe(true);
    const after = await t.http.get(`/v1/users/${leaver.id}`).set(w.ten.auth()).expect(200);
    expect(after.body).toMatchObject({ name: 'Erased user', email: `erased-${leaver.id}@erased.invalid` });
    await t.http.get('/v1/me').set(w.ten.auth(leaver.token)).expect(403);
    await t.http.post(`/v1/users/${leaver.id}/erase`).set(w.ten.auth()).expect(409);
  });
});

describe('KRI limits inside risk appetite (APP-02)', () => {
  it('breaches when a captured value passes the approved limit, and resolves when it returns', async () => {
    const kri = await t.http.post('/v1/indicators').set(w.ten.auth(w.manager.token)).send({ code: 'FAILED_PAYMENTS', kind: 'KRI', name: 'Failed payments per month', orgUnitId: w.fin, unit: 'count', frequency: 'monthly', direction: 'higher_is_worse', amber: 20, red: 40, ownerId: w.owner.id }).expect(201);
    await t.http.post(`/v1/indicators/${kri.body.id}/values`).set(w.ten.auth(w.owner.token)).send({ periodEnd: '2026-10-31', value: 15 }).expect(201);
    const a = await t.http.post('/v1/appetite').set(w.ten.auth(w.manager.token)).send({ orgUnitId: w.fin, statement: 'Payment failures stay below ten a month', toleranceScore: 25, kriLimits: [{ indicatorId: kri.body.id, limit: 10 }] }).expect(201);
    expect(a.body.kriLimits).toEqual([expect.objectContaining({ code: 'FAILED_PAYMENTS', limitValue: '10' })]);
    await t.http.post(`/v1/appetite/${a.body.id}/approve`).set(w.ten.auth()).expect(200);
    let open = (await t.http.get('/v1/appetite/breaches').set(w.ten.auth(w.manager.token)).expect(200)).body;
    expect(open).toContainEqual(expect.objectContaining({ indicatorId: kri.body.id, indicatorCode: 'FAILED_PAYMENTS', value: '15' }));
    const v = await t.http.post(`/v1/indicators/${kri.body.id}/values`).set(w.ten.auth(w.owner.token)).send({ periodEnd: '2026-11-30', value: 8 }).expect(201);
    expect(v.body.appetite).toBe('within');
    open = (await t.http.get('/v1/appetite/breaches').set(w.ten.auth(w.manager.token)).expect(200)).body;
    expect(open.find((b: { indicatorId: string }) => b.indicatorId === kri.body.id)).toBeUndefined();
    // Correcting an older period never reopens the breach.
    const old = await t.http.post(`/v1/indicators/${kri.body.id}/values`).set(w.ten.auth(w.owner.token)).send({ periodEnd: '2026-10-31', value: 30 }).expect(201);
    expect(old.body.appetite).toBe('not_latest');
  });
});

describe('date-effective scoring profiles (CFG-01)', () => {
  it('schedules a profile and switches at the start of its day', async () => {
    const active = (await t.http.get('/v1/scoring-profiles/active').set(w.ten.auth()).expect(200)).body;
    const draft = await t.http.post('/v1/scoring-profiles').set(w.ten.auth()).send({ code: active.code, name: 'Next year', definition: active.definition }).expect(201);
    const tomorrow = new Date(Date.now() + 2 * 86_400_000).toISOString().slice(0, 10);
    const s = await t.http.post(`/v1/scoring-profiles/${draft.body.id}/activate`).set(w.ten.auth()).send({ effectiveFrom: tomorrow }).expect(200);
    expect(s.body).toMatchObject({ status: 'scheduled', effectiveFrom: tomorrow });
    const svc = t.app.get(AssessmentService);
    expect(await t.app.get(Db).txAs(w.ten.tenantId, null, (q) => svc.activateDueProfiles(q))).toBe(0);
    await sql('UPDATE scoring_profile SET effective_from = current_date - 1 WHERE tenant_id = $1 AND id = $2', [w.ten.tenantId, draft.body.id]);
    expect(await t.app.get(Db).txAs(w.ten.tenantId, null, (q) => svc.activateDueProfiles(q))).toBe(1);
    const now = (await t.http.get('/v1/scoring-profiles/active').set(w.ten.auth()).expect(200)).body;
    expect(now.id).toBe(draft.body.id);
  });
});

describe('sign-in events (AUD-04)', () => {
  it('records the first use of each token once, across servers', async () => {
    const other = await startApp();
    try {
      const person = await newUser(t, w.ten, w.fin, 'SignIn');
      const tk = { authorization: `Bearer ${person.token}` };
      await t.http.get('/v1/me').set(tk).expect(200);
      await t.http.get('/v1/me').set(tk).expect(200);
      await other.http.get('/v1/me').set(tk).expect(200);
      const ev = await sql<{ n: number }>("SELECT count(*)::int AS n FROM security_event WHERE tenant_id = $1 AND event_type = 'auth.sign_in' AND detail->>'userId' = $2", [w.ten.tenantId, person.id]);
      expect(ev[0]!.n).toBe(1);
      const u = await sql<{ last: Date | null }>('SELECT last_sign_in_at AS last FROM app_user WHERE tenant_id = $1 AND id = $2', [w.ten.tenantId, person.id]);
      expect(u[0]!.last).not.toBeNull();
    } finally {
      await other.close();
    }
  });
});

describe('scheduled PDF exports (RPT-04)', () => {
  it('builds PDFs for PDF schedules', async () => {
    await t.http.post('/v1/reports/export-schedules').set(w.ten.auth(w.manager.token)).send({ exportType: 'issues', frequency: 'weekly', format: 'pdf', recipients: [w.manager.id] }).expect(201);
    const r = await t.app.get(Db).txAs(w.ten.tenantId, null, (q) => t.app.get(ReportingService).runSchedules(q));
    expect(r.files).toBeGreaterThanOrEqual(1);
    const n = (await t.http.get('/v1/notifications').set(w.ten.auth(w.manager.token)).expect(200)).body.items.find((x: { templateCode: string; payload: { format: string } }) => x.templateCode === 'report.export_ready' && x.payload.format === 'pdf');
    const f = await t.http.get(`/v1/reports/export-files/${n.payload.exportFileId}`).set(w.ten.auth(w.manager.token)).buffer(true).parse((res, cb) => {
      const c: Buffer[] = [];
      res.on('data', (x: Buffer) => c.push(x));
      res.on('end', () => cb(null, Buffer.concat(c)));
    }).expect(200);
    expect((f.body as Buffer).subarray(0, 5).toString()).toBe('%PDF-');
  });
});

describe('tenant time zone and fiscal year', () => {
  it('defaults Indian tenants to Asia/Kolkata and April, and lets admins change it', async () => {
    const s = await t.http.get('/v1/tenant/settings').set(w.ten.auth(w.owner.token)).expect(200);
    expect(s.body).toMatchObject({ timeZone: 'Asia/Kolkata', fiscalYearStartMonth: 4, calendar: { timeZone: 'Asia/Kolkata' } });
    const ist = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
    expect(s.body.calendar.today).toBe(ist);
    await t.http.patch('/v1/tenant/settings').set(w.ten.auth(w.owner.token)).send({ timeZone: 'UTC' }).expect(403);
    await t.http.patch('/v1/tenant/settings').set(w.ten.auth()).send({ timeZone: 'Mars/Olympus' }).expect(400);
    const k = await t.http.patch('/v1/tenant/settings').set(w.ten.auth()).send({ timeZone: 'Pacific/Kiritimati', fiscalYearStartMonth: 1 }).expect(200);
    expect(k.body.calendar.today).toBe(new Intl.DateTimeFormat('en-CA', { timeZone: 'Pacific/Kiritimati' }).format(new Date()));
    expect(k.body.calendar.quarter).toMatch(/^\d{4}-Q[1-4]$/);
    await t.http.patch('/v1/tenant/settings').set(w.ten.auth()).send({ timeZone: 'Asia/Kolkata', fiscalYearStartMonth: 4 }).expect(200);
  });
});

describe('tenant lifecycle: export, suspension, closure and purge', () => {
  it('exports every table of the tenant with credentials redacted', async () => {
    await t.http.post('/v1/tenant/exports').set(w.ten.auth(w.owner.token)).expect(403);
    const e = await t.http.post('/v1/tenant/exports').set(w.ten.auth()).expect(201);
    expect(e.body.tables).toBeGreaterThan(40);
    const f = await t.http.get(`/v1/tenant/exports/${e.body.id}/download`).set(w.ten.auth()).buffer(true).parse((res, cb) => {
      const c: Buffer[] = [];
      res.on('data', (x: Buffer) => c.push(x));
      res.on('end', () => cb(null, Buffer.concat(c)));
    }).expect(200);
    const lines = gunzipSync(f.body as Buffer).toString().trim().split('\n').map((l) => JSON.parse(l));
    expect(lines[0]).toMatchObject({ format: 'erm-tenant-export', tenantId: w.ten.tenantId });
    expect(lines.filter((l) => l.table === 'risk').length).toBeGreaterThan(3);
    expect(lines.every((l) => !l.row || l.row.tenant_id === w.ten.tenantId)).toBe(true);
    const chat = lines.filter((l) => l.table === 'chat_channel');
    expect(chat.length).toBeGreaterThan(0);
    expect(chat.every((l) => l.row.url_enc === '[redacted]')).toBe(true);
  });

  it('suspends, reactivates, closes and, after 30 days, purges a tenant', async () => {
    const ten = await newTenant(t, 'bye');
    await t.http.get('/v1/me').set(ten.auth()).expect(200);
    const plat = (path: string) => t.http.post(`/v1/platform/tenants/${ten.tenantId}${path}`).set('x-platform-key', env.platformKey);
    await plat('/status').send({ status: 'suspended', reason: 'Unpaid invoice' }).expect(200);
    const fresh = await startApp(); // new server: no cached tenant status
    try {
      await fresh.http.get('/v1/me').set(ten.auth()).expect(401);
      await plat('/status').send({ status: 'active', reason: 'Invoice paid' }).expect(200);
      const again = await startApp();
      await again.http.get('/v1/me').set(ten.auth()).expect(200);
      await again.close();
    } finally {
      await fresh.close();
    }
    await plat('/status').send({ status: 'closed', reason: 'Contract ended' }).expect(200);
    await plat('/status').send({ status: 'active', reason: 'Reopened by mistake' }).expect(409);
    const code = (await sql<{ code: string }>('SELECT code FROM tenant WHERE id = $1', [ten.tenantId]))[0]!.code;
    await plat('/purge').send({ confirmCode: code }).expect(409); // closed less than 30 days ago
    await sql("UPDATE tenant SET status_changed_at = now() - interval '31 days' WHERE id = $1", [ten.tenantId]);
    await plat('/purge').send({ confirmCode: 'wrong-code' }).expect(409);
    const p = await plat('/purge').send({ confirmCode: code }).expect(200);
    expect(p.body.rowsDeleted).toBeGreaterThan(50);
    const left = await sql<{ n: number }>(
      `SELECT (SELECT count(*) FROM change_log WHERE tenant_id = $1) + (SELECT count(*) FROM security_event WHERE tenant_id = $1)
            + (SELECT count(*) FROM app_user WHERE tenant_id = $1) + (SELECT count(*) FROM risk_category WHERE tenant_id = $1) AS n`,
      [ten.tenantId],
    );
    expect(Number(left[0]!.n)).toBe(0);
    // Other tenants are untouched.
    await t.http.get('/v1/me').set(w.ten.auth()).expect(200);
  });
});

void approve;
void approvedAssessment;
void token;
