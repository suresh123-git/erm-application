import { createHmac } from 'node:crypto';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Db } from '../src/database/db.service.js';
import { IntegrationDispatcher } from '../src/integration/integration.module.js';
import { asApp, controlWorld, startApp, type ControlWorld, type TestApp } from './helpers.js';

interface Hit { path: string; headers: IncomingMessage['headers']; body: string }
let t: TestApp;
let w: ControlWorld;
let server: Server;
let base: string;
const hits: Hit[] = [];
let respond = (_h: Hit): [number, string] => [200, '{}'];

beforeAll(async () => {
  t = await startApp();
  w = await controlWorld(t, 'int');
  server = createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      const h = { path: req.url ?? '', headers: req.headers, body };
      hits.push(h);
      const [status, out] = respond(h);
      res.writeHead(status, { 'content-type': 'application/json' }).end(out);
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(async () => {
  server.close();
  await t.close();
});

const dispatch = () => t.app.get(IntegrationDispatcher).runTenant(w.ten.tenantId);
const verify = (secret: string, h: Hit) => {
  const key = Buffer.from(secret.replace(/^whsec_/, ''), 'base64');
  const expected = `v1,${createHmac('sha256', key).update(`${h.headers['webhook-id']}.${h.headers['webhook-timestamp']}.${h.body}`).digest('base64')}`;
  return h.headers['webhook-signature'] === expected;
};
const newIssue = (title: string, severity = 'high') =>
  t.http.post('/v1/issues').set(w.ten.auth(w.manager.token)).send({ title, severity, orgUnitId: w.fin, ownerId: w.owner.id, dueDate: '2027-02-28' }).expect(201);

describe('event outbox', () => {
  it('writes thin events with every audited change, and rolls them back with it', async () => {
    const before = (await t.http.get('/v1/events').set(w.ten.auth()).expect(200)).body.length;
    const i = await newIssue('Outbox check');
    const feed = (await t.http.get('/v1/events?type=issue.created').set(w.ten.auth()).expect(200)).body;
    const ev = feed.find((e: { objectId: string }) => e.objectId === i.body.id);
    expect(ev).toMatchObject({ eventType: 'issue.created', objectType: 'ISSUE', payload: { objectId: i.body.id, action: 'create' } });
    expect(JSON.stringify(ev.payload)).not.toContain('Outbox check'); // field names, never values
    // A failed request leaves no event behind.
    await t.http.post('/v1/issues').set(w.ten.auth(w.manager.token)).send({ title: 'x', severity: 'high', orgUnitId: w.fin, ownerId: w.owner.id }).expect(400);
    const after = (await t.http.get('/v1/events').set(w.ten.auth()).expect(200)).body.length;
    expect(after).toBeGreaterThan(before);
    await t.http.get('/v1/events').set(w.ten.auth(w.owner.token)).expect(403);
    await expect(asApp(w.ten.tenantId, (c) => c.query('DELETE FROM event_outbox'))).rejects.toThrow();
  });
});

describe('webhooks', () => {
  let sub: { id: string; secret: string; version: number };

  it('refuses unknown event types and unsafe URLs', async () => {
    await t.http.post('/v1/webhooks').set(w.ten.auth()).send({ url: `${base}/hook`, eventTypes: ['payroll.created'] }).expect(400);
    await t.http.post('/v1/webhooks').set(w.ten.auth()).send({ url: 'ftp://example.com/x', eventTypes: ['*'] }).expect(400);
    await t.http.post('/v1/webhooks').set(w.ten.auth(w.manager.token)).send({ url: `${base}/hook`, eventTypes: ['*'] }).expect(403);
  });

  it('signs deliveries (Standard Webhooks) and shows the secret only once', async () => {
    const res = await t.http.post('/v1/webhooks').set(w.ten.auth()).send({ url: `${base}/hook`, eventTypes: ['issue.*'], description: 'GRC data lake' }).expect(201);
    sub = res.body;
    expect(sub.secret).toMatch(/^whsec_/);
    const list = await t.http.get('/v1/webhooks').set(w.ten.auth()).expect(200);
    expect(JSON.stringify(list.body)).not.toContain(sub.secret);
    const ping = await t.http.post(`/v1/webhooks/${sub.id}/test`).set(w.ten.auth()).expect(200);
    expect(ping.body).toMatchObject({ ok: true, status: 200 });
    expect(verify(sub.secret, hits.at(-1)!)).toBe(true);

    hits.length = 0;
    const i = await newIssue('Webhook delivery check');
    await t.http.post('/v1/risks').set(w.ten.auth(w.owner.token)).send({ title: 'Not subscribed', orgUnitId: w.fin, categoryId: w.cat.OP_EXECUTION, ownerId: w.owner.id }).expect(201);
    const r = await dispatch();
    expect(r.delivered).toBe(1);
    expect(hits).toHaveLength(1);
    const body = JSON.parse(hits[0]!.body);
    expect(body).toMatchObject({ type: 'issue.created', tenantId: w.ten.tenantId, data: { objectId: i.body.id } });
    expect(hits[0]!.headers['webhook-id']).toBe(body.id);
    expect(verify(sub.secret, hits[0]!)).toBe(true);
    expect(await dispatch()).toMatchObject({ fanned: 0, delivered: 0 });
  });

  it('retries with backoff, then disables after a 410', async () => {
    respond = () => [500, 'down'];
    hits.length = 0;
    await newIssue('Retry check');
    expect(await dispatch()).toMatchObject({ failed: 1 });
    let d = (await t.http.get(`/v1/webhooks/${sub.id}/deliveries`).set(w.ten.auth()).expect(200)).body[0];
    expect(d).toMatchObject({ status: 'pending', attempts: 1, lastStatus: 500, lastError: 'HTTP 500' });
    expect(new Date(d.nextAttemptAt).getTime() - Date.now()).toBeGreaterThan(50_000);
    // Not due yet: nothing is sent.
    expect(await dispatch()).toMatchObject({ failed: 0, delivered: 0 });
    await t.http.post(`/v1/webhook-deliveries/${d.id}/redeliver`).set(w.ten.auth()).expect(200);
    respond = () => [410, 'gone'];
    await dispatch();
    d = (await t.http.get(`/v1/webhooks/${sub.id}/deliveries`).set(w.ten.auth()).expect(200)).body[0];
    expect(d.status).toBe('dead');
    const after = (await t.http.get('/v1/webhooks').set(w.ten.auth()).expect(200)).body[0];
    expect(after).toMatchObject({ active: false, disabledReason: 'HTTP 410' });
    const notes = await t.http.get('/v1/notifications').set(w.ten.auth()).expect(200);
    expect(notes.body.items.some((n: { templateCode: string }) => n.templateCode === 'webhook.disabled')).toBe(true);
    respond = () => [200, '{}'];
    await t.http.patch(`/v1/webhooks/${sub.id}`).set(w.ten.auth()).set('if-match', `"${after.version}"`).send({ active: true }).expect(200);
  });

  it('keeps secrets encrypted at rest and rotates them', async () => {
    const raw = await t.app.get(Db).txAs(w.ten.tenantId, null, (q) => q.one<{ secretEnc: string }>('SELECT secret_enc FROM webhook_subscription WHERE id = $1', [sub.id]));
    expect(raw!.secretEnc).toMatch(/^v1\./);
    expect(raw!.secretEnc).not.toContain(sub.secret.slice(6, 20));
    const rot = await t.http.post(`/v1/webhooks/${sub.id}/rotate-secret`).set(w.ten.auth()).expect(200);
    expect(rot.body.secret).not.toBe(sub.secret);
    hits.length = 0;
    await t.http.post(`/v1/webhooks/${sub.id}/test`).set(w.ten.auth()).expect(200);
    expect(verify(rot.body.secret, hits[0]!)).toBe(true);
    expect(verify(sub.secret, hits[0]!)).toBe(false);
  });
});

describe('Jira connector', () => {
  it('creates Jira work items for serious issues and comments on closure, once each', async () => {
    respond = (h) => (h.path === '/jira/rest/api/3/issue' ? [201, JSON.stringify({ id: '10001', key: 'GRC-7' })] : [201, '{}']);
    const c = await t.http.post('/v1/connectors').set(w.ten.auth()).send({
      kind: 'jira', name: 'Jira GRC project', apiToken: 'jira-token-123',
      settings: { baseUrl: `${base}/jira`, email: 'svc@example.test', projectKey: 'GRC', minSeverity: 'high' },
    }).expect(201);
    expect(JSON.stringify(c.body)).not.toContain('jira-token-123');
    hits.length = 0;
    const low = await newIssue('Minor naming inconsistency', 'low');
    const high = await newIssue('Privileged access not reviewed', 'critical');
    await dispatch();
    const jira = hits.filter((h) => h.path.startsWith('/jira'));
    expect(jira).toHaveLength(1);
    expect(jira[0]!.headers.authorization).toBe(`Basic ${Buffer.from('svc@example.test:jira-token-123').toString('base64')}`);
    expect(JSON.parse(jira[0]!.body).fields).toMatchObject({ project: { key: 'GRC' }, summary: expect.stringContaining('Privileged access not reviewed'), labels: ['erm', 'erm-critical'] });
    const links = await t.http.get(`/v1/issues/${high.body.id}/external-links`).set(w.ten.auth()).expect(200);
    expect(links.body).toEqual([expect.objectContaining({ externalKey: 'GRC-7', url: `${base}/jira/browse/GRC-7` })]);
    expect((await t.http.get(`/v1/issues/${low.body.id}/external-links`).set(w.ten.auth()).expect(200)).body).toEqual([]);

    // Remediate and close through independent validation; Jira gets a comment.
    const r = await t.http.post(`/v1/issues/${high.body.id}/remediation`).set(w.ten.auth(w.owner.token)).send({ title: 'Run access review', ownerId: w.owner.id, dueDate: '2027-01-31', evidenceRequired: false }).expect(201);
    await t.http.patch(`/v1/action-plans/${r.body.actions[0].id}`).set(w.ten.auth(w.owner.token)).set('if-match', '"1"').send({ status: 'done' }).expect(200);
    await t.http.post(`/v1/issues/${high.body.id}/validation-request`).set(w.ten.auth(w.owner.token)).send({ note: 'Review complete' }).expect(200);
    await t.http.post(`/v1/issues/${high.body.id}/validation`).set(w.ten.auth(w.officer.token)).send({ decision: 'close', note: 'Checked the review log' }).expect(200);
    hits.length = 0;
    await dispatch();
    expect(hits.filter((h) => h.path === '/jira/rest/api/3/issue/GRC-7/comment')).toHaveLength(1);
    hits.length = 0;
    await dispatch();
    expect(hits.filter((h) => h.path.startsWith('/jira')).map((h) => h.path)).toEqual([]);
  });

  it('stops at a failure, records it and resumes in order', async () => {
    respond = () => [503, 'maintenance'];
    await newIssue('Backup job failing', 'high');
    const r = await dispatch();
    expect(r.connectors[0]!.error).toMatch(/Jira 503/);
    respond = (h) => (h.path === '/jira/rest/api/3/issue' ? [201, JSON.stringify({ key: 'GRC-8' })] : [201, '{}']);
    const ok = await dispatch();
    expect(ok.connectors[0]).toMatchObject({ processed: expect.any(Number) });
    expect(ok.connectors[0]!.error).toBeUndefined();
    const list = await t.http.get('/v1/connectors').set(w.ten.auth()).expect(200);
    expect(list.body[0].lastError).toBeNull();
  });
});

describe('HRIS user feed', () => {
  it('previews by default, then applies joiners, movers and leavers with safety rails', async () => {
    const feed = {
      users: [
        { idpSubject: 'hr-100', email: 'asha@example.test', name: 'Asha Rao', orgUnitCode: 'FIN' },
        { idpSubject: 'hr-101', email: 'vikram@example.test', name: 'Vikram Shah', orgUnitCode: 'HR' },
        { idpSubject: 'hr-102', email: 'bad@example.test', name: 'Bad Unit', orgUnitCode: 'NOPE' },
      ],
    };
    const dry = await t.http.post('/v1/integrations/hris/users').set(w.ten.auth()).send(feed).expect(200);
    expect(dry.body).toMatchObject({ dryRun: true, createdCount: 2, errors: [{ idpSubject: 'hr-102' }] });
    await t.http.post('/v1/integrations/hris/users').set(w.ten.auth()).send({ ...feed, dryRun: false }).expect(400);
    const applied = await t.http.post('/v1/integrations/hris/users').set(w.ten.auth()).send({ users: feed.users.slice(0, 2), dryRun: false }).expect(200);
    expect(applied.body.created).toEqual(['hr-100', 'hr-101']);
    // Mover (Asha to HR) and a full sync: everyone else not in the feed is a leaver, except the admin running it.
    const full = await t.http.post('/v1/integrations/hris/users').set(w.ten.auth()).send({
      users: [{ ...feed.users[0], orgUnitCode: 'HR' }, feed.users[1]], fullSync: true, dryRun: false,
    }).expect(200);
    expect(full.body.updated).toEqual(['hr-100']);
    expect(full.body.protected.some((s: string) => s.startsWith('admin@'))).toBe(true);
    expect(full.body.deactivatedCount).toBeGreaterThanOrEqual(5);
    await t.http.get('/v1/me').set(w.ten.auth(w.owner.token)).expect(403);
    await t.http.get('/v1/me').set(w.ten.auth()).expect(200);
  });
});

describe('security-event retention', () => {
  it('purges only past retention, never under 180 days, and only through the retention function', async () => {
    const ins = (days: number) => t.owner.query("INSERT INTO security_event (tenant_id, id, event_type, occurred_at) VALUES ($1, gen_random_uuid(), 'test.old', now() - make_interval(days => $2))", [w.ten.tenantId, days]);
    await ins(800);
    await ins(200);
    await ins(10);
    const n = await t.app.get(IntegrationDispatcher).purgeSecurityEvents();
    expect(n).toBeGreaterThanOrEqual(1);
    const left = await t.owner.query("SELECT count(*)::int AS n FROM security_event WHERE tenant_id = $1 AND event_type = 'test.old'", [w.ten.tenantId]);
    expect(left.rows[0].n).toBe(2);
    await expect(asApp(w.ten.tenantId, (c) => c.query('SELECT app_purge_security_events(30)'))).rejects.toThrow(/180 days/);
    await expect(asApp(w.ten.tenantId, (c) => c.query("SET LOCAL app.retention_purge = 'on'; DELETE FROM security_event"))).rejects.toThrow();
  });
});
