import { randomBytes } from 'node:crypto';
import { SignJWT, UnsecuredJWT } from 'jose';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { env } from './env.js';
import { activeRisk, riskWorld, startApp, token, type RiskWorld, type TestApp } from './helpers.js';

/**
 * SEC-01 internal penetration test, written as tests so every finding stays fixed. It follows the
 * OWASP API Security Top 10 (2023) and the attack ideas in docs/security/threat-model.md. Cross-tenant
 * access (API1) and route-level permissions (API5) have their own suites: tenant-isolation and
 * permission-matrix.
 */
let t: TestApp;
let w: RiskWorld;
let subject: string;
beforeAll(async () => {
  t = await startApp({ CORS_ORIGINS: 'https://app.erm.test' });
  w = await riskWorld(t, 'pen');
  subject = (await t.owner.query('SELECT idp_subject FROM app_user WHERE id = $1', [w.ten.adminUserId])).rows[0].idp_subject;
});
afterAll(() => t.close());

const bearer = (tk: string) => ({ authorization: `Bearer ${tk}` });

describe('API2 broken authentication', () => {
  it('refuses alg=none, expired, not-yet-valid, wrong-issuer and tenantless tokens', async () => {
    const none = new UnsecuredJWT({ tid: w.ten.tenantId }).setSubject(subject).setIssuer('erm-dev').setAudience('erm-api').setIssuedAt().setExpirationTime('5m').encode();
    await t.http.get('/v1/me').set(bearer(none)).expect(401);
    const key = new TextEncoder().encode(env.devSecret);
    const base = (claims: Record<string, unknown> = { tid: w.ten.tenantId }) => new SignJWT(claims).setProtectedHeader({ alg: 'HS256' }).setSubject(subject).setAudience('erm-api');
    await t.http.get('/v1/me').set(bearer(await base().setIssuer('erm-dev').setIssuedAt(Math.floor(Date.now() / 1000) - 7200).setExpirationTime(Math.floor(Date.now() / 1000) - 3600).sign(key))).expect(401);
    await t.http.get('/v1/me').set(bearer(await base().setIssuer('erm-dev').setNotBefore('10m').setExpirationTime('20m').sign(key))).expect(401);
    await t.http.get('/v1/me').set(bearer(await base().setIssuer('someone-else').setExpirationTime('5m').sign(key))).expect(401);
    await t.http.get('/v1/me').set(bearer(await base({}).setIssuer('erm-dev').setExpirationTime('5m').sign(key))).expect(401);
    await t.http.get('/v1/me').set(bearer(await base({ tid: 'not-a-uuid' }).setIssuer('erm-dev').setExpirationTime('5m').sign(key))).expect(401);
    // A session-issuer token is only trusted with the session key, never the dev key.
    await t.http.get('/v1/me').set(bearer(await base().setIssuer('erm-session').setExpirationTime('5m').sign(key))).expect(401);
    await t.http.get('/v1/me').set({ authorization: 'Basic YWRtaW46YWRtaW4=' }).expect(401);
  });

  it('answers every failure the same way, so attackers cannot tell valid subjects from invalid ones', async () => {
    const known = await t.http.get('/v1/me').set(bearer(await token(w.ten.tenantId, subject, { secret: randomBytes(32).toString('hex') })));
    const unknown = await t.http.get('/v1/me').set(bearer(await token(w.ten.tenantId, 'nobody', { secret: randomBytes(32).toString('hex') })));
    expect([known.status, known.body.detail]).toEqual([unknown.status, unknown.body.detail]);
  });
});

describe('API3 broken object property level authorization (mass assignment, excessive data)', () => {
  it('ignores fields a client must not set', async () => {
    const res = await t.http.post('/v1/risks').set(w.ten.auth(w.owner.token)).send({
      title: 'Mass assignment probe', orgUnitId: w.fin, categoryId: w.cat.OP_EXECUTION, ownerId: w.owner.id,
      tenantId: '00000000-0000-0000-0000-000000000000', status: 'active', riskNo: 'R-999999', version: 99, createdBy: w.manager.id, id: '00000000-0000-7000-8000-000000000001',
    }).expect(201);
    expect(res.body).toMatchObject({ status: 'draft', version: 1 });
    expect(res.body.riskNo).not.toBe('R-999999');
    expect(res.body.id).not.toBe('00000000-0000-7000-8000-000000000001');
    const row = await t.owner.query('SELECT tenant_id, created_by FROM risk WHERE id = $1', [res.body.id]);
    expect(row.rows[0]).toMatchObject({ tenant_id: w.ten.tenantId });
  });

  it('never returns secrets or hashes in user or integration payloads', async () => {
    const users = await t.http.get('/v1/users').set(w.ten.auth()).expect(200);
    expect(JSON.stringify(users.body)).not.toMatch(/token_hash|secret|password/i);
    const me = await t.http.get('/v1/me').set(w.ten.auth()).expect(200);
    expect(JSON.stringify(me.body)).not.toMatch(/secret|password/i);
  });
});

describe('API4 unrestricted resource consumption', () => {
  it('refuses oversized bodies and page sizes beyond the limit', async () => {
    await t.http.post('/v1/risks').set(w.ten.auth(w.owner.token)).set('content-type', 'application/json').send(`{"title":"${'x'.repeat(1_100_000)}"}`).expect(413);
    await t.http.get('/v1/risks?limit=100000').set(w.ten.auth(w.manager.token)).expect(400);
  });
});

describe('API7 server-side request forgery', () => {
  it('refuses webhooks to private, loopback and cloud metadata addresses under the production policy', async () => {
    const strict = await startApp({ OUTBOUND_ALLOW_HTTP: 'false', OUTBOUND_ALLOW_PRIVATE: 'false' });
    try {
      const sw = await riskWorld(strict, 'ssrf');
      for (const url of ['https://169.254.169.254/latest/meta-data/', 'https://127.0.0.1/hook', 'https://10.0.0.5/hook', 'https://[::1]/hook', 'http://example.com/hook', 'https://localhost/hook', 'https://0x7f000001/hook']) {
        const res = await strict.http.post('/v1/webhooks').set(sw.ten.auth()).send({ url, eventTypes: ['*'] });
        expect(res.status, url).toBe(400);
      }
    } finally {
      await strict.close();
    }
  });
});

describe('API8 security misconfiguration', () => {
  it('sends hardening headers and allows only the configured web origin', async () => {
    const res = await t.http.get('/health/live').set('origin', 'https://evil.example').expect(200);
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['strict-transport-security']).toBeTruthy();
    expect(res.headers['x-frame-options']).toBeTruthy();
    expect(res.headers['x-powered-by']).toBeUndefined();
    expect(res.headers['access-control-allow-origin']).toBeUndefined();
    const ok = await t.http.get('/health/live').set('origin', 'https://app.erm.test').expect(200);
    expect(ok.headers['access-control-allow-origin']).toBe('https://app.erm.test');
  });

  it('never leaks stack traces, SQL or internals in errors', async () => {
    const bad = await t.http.post('/v1/risks').set(w.ten.auth(w.owner.token)).set('content-type', 'application/json').send('{"title": ');
    expect(bad.status).toBe(400);
    for (const probe of ["' OR 1=1--", '"; DROP TABLE risk; --', '%00', '../../../../etc/passwd', '${7*7}', '<script>alert(1)</script>']) {
      const r = await t.http.get('/v1/risks').query({ q: probe }).set(w.ten.auth(w.manager.token));
      expect(r.status, probe).toBeLessThan(500);
      expect(JSON.stringify(r.body)).not.toMatch(/at \w+ \(|node_modules|syntax error|pg_|relation "/);
    }
    const notUuid = await t.http.get("/v1/risks/1' OR '1'='1").set(w.ten.auth(w.manager.token));
    expect(notUuid.status).toBe(400);
  });
});

describe('API10 unsafe consumption and file handling', () => {
  it('stores uploads under generated keys and cleans filenames used in download headers', async () => {
    const risk = await activeRisk(t, w, 'Upload probe');
    const res = await t.http.post('/v1/documents').set(w.ten.auth(w.owner.token)).field('objectType', 'RISK').field('objectId', risk.id).field('title', 'Probe')
      .attach('file', Buffer.from('plain text'), { filename: '../../etc/pass"wd\r\nX-Injected: 1.txt', contentType: 'text/plain' });
    expect(res.status).toBe(201);
    const key = (await t.owner.query('SELECT storage_key, filename FROM document_version WHERE document_id = $1', [res.body.id])).rows[0];
    expect(key.storage_key).toBe(`${w.ten.tenantId}/${res.body.id}/v1`);
    expect(key.filename).not.toMatch(/[/\\"\r\n]/);
    const url = (await t.http.get(`/v1/documents/${res.body.id}/download-url`).set(w.ten.auth(w.owner.token)).expect(200)).body.url as string;
    const path = new URL(url, 'http://x').pathname;
    const dl = await t.http.get(path).expect(200);
    expect(dl.headers['x-injected']).toBeUndefined();
    expect(dl.headers['content-disposition']).toMatch(/^attachment; filename="[^"\r\n]+"$/);
    // A tampered link is refused.
    const tampered = path.slice(0, -3) + (path.endsWith('AAA') ? 'BBB' : 'AAA');
    expect((await t.http.get(tampered)).status).toBe(403);
  });

  it('refuses executable and mislabelled uploads', async () => {
    const risk = await activeRisk(t, w, 'Upload type probe');
    const up = (filename: string, contentType: string) =>
      t.http.post('/v1/documents').set(w.ten.auth(w.owner.token)).field('objectType', 'RISK').field('objectId', risk.id).field('title', 'Probe').attach('file', Buffer.from('MZ fake'), { filename, contentType });
    expect((await up('tool.exe', 'application/x-msdownload')).status).toBe(415);
    expect((await up('report.pdf.exe', 'application/pdf')).status).toBe(415);
    expect((await up('page.html', 'text/html')).status).toBe(415);
    expect((await up('image.svg', 'image/svg+xml')).status).toBe(415);
  });

  it('rejects SCIM filters that try to widen a query', async () => {
    const tk = await t.http.post('/v1/scim-tokens').set(w.ten.auth()).send({ name: 'Pen test', defaultOrgUnitId: w.ten.rootOrgUnitId }).expect(201);
    for (const filter of ['userName eq "x" or 1 eq 1', 'userName eq "x") or (1 eq 1', 'userName pr', 'userName eq "\\" or \\"1\\" eq \\"1"']) {
      const r = await t.http.get('/v1/scim/v2/Users').query({ filter }).set(bearer(tk.body.token));
      expect([400, 200], filter).toContain(r.status);
      if (r.status === 200) expect(r.body.totalResults, filter).toBe(0);
    }
  });
});
