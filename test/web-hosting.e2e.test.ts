import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startApp, type TestApp } from './helpers.js';

// ULV-04 / ADR-096: the API serves the web build from the same origin with a strict policy.
let t: TestApp;
let dir: string;

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'erm-web-'));
  mkdirSync(join(dir, 'assets'));
  writeFileSync(join(dir, 'index.html'), '<!doctype html><title>Meridian</title><div id="root"></div>');
  writeFileSync(join(dir, 'assets', 'index-abc123.js'), 'console.log(1)');
  writeFileSync(join(dir, 'theme-boot.js'), '/* theme */');
  t = await startApp({ WEB_DIST_DIR: dir, OIDC_ISSUER: 'https://login.example.in/realms/erm', WEB_PRODUCT_NAME: 'Meridian' });
});
afterAll(async () => {
  await t.close();
  rmSync(dir, { recursive: true, force: true });
});

describe('web app hosting', () => {
  it('serves the page for app routes, never cached, under a strict content security policy', async () => {
    for (const path of ['/', '/risks/123', '/events/report']) {
      const r = await t.http.get(path).set('accept', 'text/html').expect(200);
      expect(r.text).toContain('<div id="root">');
      expect(r.headers['cache-control']).toBe('no-cache');
      const csp = r.headers['content-security-policy'];
      expect(csp).toContain("script-src 'self'");
      expect(csp).toContain("frame-ancestors 'none'");
      expect(csp).toContain("connect-src 'self' https://login.example.in");
      expect(csp).not.toContain('unsafe-inline');
    }
  });

  it('caches hashed assets for a year and answers a missing asset with 404, not the page', async () => {
    const a = await t.http.get('/assets/index-abc123.js').expect(200);
    expect(a.headers['cache-control']).toContain('immutable');
    await t.http.get('/assets/missing-000.js').expect(404);
    expect((await t.http.get('/theme-boot.js').expect(200)).headers['cache-control']).toBe('no-cache');
  });

  it("gives the app this deployment's sign-in settings, with no secret in them", async () => {
    const r = await t.http.get('/config.json').expect(200);
    expect(r.body).toEqual({
      authMode: expect.any(String),
      oidc: { authority: 'https://login.example.in/realms/erm', clientId: 'erm-web', scope: 'openid profile email', audience: expect.any(String) },
      // The operator console signs in with its own client and audience (ADR-128).
      operator: { authority: 'https://login.example.in/realms/erm', clientId: 'erm-operator-console', scope: 'openid profile email', audience: 'erm-operator' },
      productName: 'Meridian',
    });
    expect(r.text).not.toMatch(/secret|password|key/i);
  });

  it('leaves the API, health and docs untouched', async () => {
    const api = await t.http.get('/v1/no-such-route').set('accept', 'text/html,*/*').expect(404);
    expect(api.headers['content-type']).toContain('json');
    await t.http.get('/health/live').expect(200);
    await t.http.post('/risks').send({}).expect(404);
  });
});
