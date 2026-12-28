import { SignJWT } from 'jose';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { env } from './env.js';
import { OperatorService } from '../src/tenancy/operators.js';
import { newTenant, startApp, token, type TestApp } from './helpers.js';

const opToken = (subject: string, opts: { mfa?: boolean; audience?: string } = {}) =>
  new SignJWT({ amr: opts.mfa === false ? ['pwd'] : ['pwd', 'mfa'] })
    .setProtectedHeader({ alg: 'HS256' })
    .setSubject(subject)
    .setIssuer('erm-dev')
    .setAudience(opts.audience ?? 'erm-operator')
    .setIssuedAt()
    .setExpirationTime('10m')
    .sign(new TextEncoder().encode(env.devSecret));

let t: TestApp;
beforeAll(async () => {
  t = await startApp();
});
afterAll(() => t.close());

/** F11 (ADR-128): operators sign in as themselves with MFA, are held to their role, and every change is audited. */
describe('platform operators', () => {
  const run = Math.random().toString(36).slice(2, 8);
  const subject = (k: string) => `${k}-${run}@ops.example`;
  const bearer = async (k: string, opts?: { mfa?: boolean; audience?: string }) => ({ authorization: `Bearer ${await opToken(subject(k), opts)}` });
  const key = { 'x-platform-key': env.platformKey };
  const ids: Record<string, string> = {};

  beforeAll(async () => {
    for (const [k, role] of [
      ['admin', 'admin'],
      ['admin2', 'admin'],
      ['ops', 'operator'],
      ['viewer', 'viewer'],
    ] as const) {
      ids[k] = (
        await t.http
          .post('/v1/platform/operators')
          .set(key)
          .send({ subject: subject(k), email: subject(k), name: `${k} ${run}`, role })
          .expect(201)
      ).body.id;
    }
  });

  it('refuses tokens without MFA, tenant tokens, and people who are not operators', async () => {
    expect(
      (
        await t.http
          .get('/v1/platform/me')
          .set(await bearer('admin', { mfa: false }))
          .expect(401)
      ).body.code,
    ).toBe('mfa_required');
    expect(
      (
        await t.http
          .get('/v1/platform/me')
          .set(await bearer('admin', { audience: 'erm-api' }))
          .expect(401)
      ).body.code,
    ).toBe('unauthorized');
    expect(
      (
        await t.http
          .get('/v1/platform/me')
          .set(await bearer('stranger'))
          .expect(403)
      ).body.code,
    ).toBe('not_an_operator');
    await t.http.get('/v1/platform/tenants').expect(401);
    // An operator token is no use on tenant routes either.
    await t.http
      .get('/v1/me')
      .set(await bearer('admin'))
      .expect(401);
    expect(
      (
        await t.http
          .get('/v1/platform/me')
          .set(await bearer('ops'))
          .expect(200)
      ).body,
    ).toMatchObject({ kind: 'operator', role: 'operator', name: `ops ${run}` });
  });

  it('holds each operator to their role, and records refusals', async () => {
    const ten = await newTenant(t, 'f11');
    await t.http
      .get('/v1/platform/tenants')
      .set(await bearer('viewer'))
      .expect(200);
    await t.http
      .post(`/v1/platform/tenants/${ten.tenantId}/status`)
      .set(await bearer('viewer'))
      .send({ status: 'suspended', reason: 'Testing suspension' })
      .expect(403);
    await t.http
      .post(`/v1/platform/tenants/${ten.tenantId}/status`)
      .set(await bearer('ops'))
      .send({ status: 'suspended', reason: 'Testing suspension' })
      .expect(200);
    await t.http
      .post(`/v1/platform/tenants/${ten.tenantId}/status`)
      .set(await bearer('ops'))
      .send({ status: 'closed', reason: 'Testing closure' })
      .expect(403);
    await t.http
      .post(`/v1/platform/tenants/${ten.tenantId}/status`)
      .set(await bearer('ops'))
      .send({ status: 'active', reason: 'Testing reactivation' })
      .expect(200);
    await t.http
      .get('/v1/platform/operators')
      .set(await bearer('ops'))
      .expect(403);
    const audit = (
      await t.http
        .get(`/v1/platform/audit?targetId=${ten.tenantId}`)
        .set(await bearer('viewer'))
        .expect(200)
    ).body as { actorName: string; action: string; outcome: string; detail: { body?: { status?: string } } }[];
    expect(audit.map((a) => `${a.actorName}:${a.outcome}:${a.detail.body?.status ?? (a.detail as { status?: string }).status ?? ''}`)).toEqual([
      `ops ${run}:done:active`,
      `ops ${run}:refused:closed`,
      `ops ${run}:done:suspended`,
      `viewer ${run}:refused:`,
    ]);
    expect(
      (
        await t.http
          .get('/v1/platform/audit/verify')
          .set(await bearer('viewer'))
          .expect(200)
      ).body.ok,
    ).toBe(true);
  });

  it('records the shared key as the key, and keeps secret-looking fields out of the trail', async () => {
    const ten = await newTenant(t, 'f11k');
    await t.http
      .post(`/v1/platform/tenants/${ten.tenantId}/sandboxes`)
      .set(key)
      .send({ code: `f11-sbx-${run}` })
      .expect(201);
    const [entry] = (
      await t.http
        .get(`/v1/platform/audit?targetId=${ten.tenantId}&limit=1`)
        .set(await bearer('viewer'))
        .expect(200)
    ).body;
    expect(entry).toMatchObject({ actorKind: 'platform_key', actorName: 'Platform key', action: 'POST /v1/platform/tenants/:id/sandboxes', outcome: 'done' });
    const created = (
      await t.http
        .get('/v1/platform/audit?limit=50')
        .set(await bearer('viewer'))
        .expect(200)
    ).body.find((a: { action: string }) => a.action === 'POST /v1/platform/tenants');
    expect(JSON.stringify(created ?? {})).not.toMatch(new RegExp(env.platformKey));
  });

  it('keeps the chain whole when a detail holds fields JSON leaves out', async () => {
    await t.app.get(OperatorService).record({ kind: 'platform_key', name: 'Platform key', role: 'admin' }, 'TEST chain', 'done', null, { gone: undefined, when: new Date(0), list: [1, undefined] });
    expect(
      (
        await t.http
          .get('/v1/platform/audit/verify')
          .set(await bearer('viewer'))
          .expect(200)
      ).body.ok,
    ).toBe(true);
  });

  it('keeps the trail append-only', async () => {
    await expect(t.owner.query("UPDATE platform_audit SET actor_name = 'someone else'")).rejects.toThrow(/append-only/);
    await expect(t.owner.query('DELETE FROM platform_audit')).rejects.toThrow(/append-only/);
  });

  it('lets admins manage operators, but never their own account, and keeps one active admin', async () => {
    expect(
      (
        await t.http
          .patch(`/v1/platform/operators/${ids.admin}`)
          .set(await bearer('admin'))
          .send({ role: 'viewer' })
          .expect(403)
      ).body.code,
    ).toBe('own_account');
    await t.http
      .patch(`/v1/platform/operators/${ids.ops}`)
      .set(await bearer('admin'))
      .send({ status: 'disabled' })
      .expect(200);
    expect(
      (
        await t.http
          .get('/v1/platform/me')
          .set(await bearer('ops'))
          .expect(403)
      ).body.code,
    ).toBe('operator_disabled');
    // Leave admin as the only active admin; only the shared key could then try to remove them.
    const others = (
      (
        await t.http
          .get('/v1/platform/operators')
          .set(await bearer('admin'))
          .expect(200)
      ).body as { id: string; role: string; status: string }[]
    ).filter((o) => o.role === 'admin' && o.status === 'active' && o.id !== ids.admin);
    for (const o of others)
      await t.http
        .patch(`/v1/platform/operators/${o.id}`)
        .set(await bearer('admin'))
        .send({ status: 'disabled' })
        .expect(200);
    expect((await t.http.patch(`/v1/platform/operators/${ids.admin}`).set(key).send({ status: 'disabled' }).expect(409)).body.code).toBe('last_admin');
    await t.http
      .post('/v1/platform/operators')
      .set(await bearer('admin'))
      .send({ subject: subject('admin'), email: 'x@ops.example', name: 'Duplicate', role: 'viewer' })
      .expect(409);
  });

  it('reports service health and whether the shared key is still on', async () => {
    const h = (
      await t.http
        .get('/v1/platform/health')
        .set(await bearer('viewer'))
        .expect(200)
    ).body;
    expect(h).toMatchObject({ ok: true, platformKeyEnabled: true, clusters: expect.any(Array), server: expect.objectContaining({ uptimeSeconds: expect.any(Number) }) });
  });
});

describe('with the shared key switched off', () => {
  let off: TestApp;
  beforeAll(async () => {
    off = await startApp({ PLATFORM_KEY_ENABLED: 'false' });
  });
  afterAll(() => off.close());
  it('refuses the key', async () => {
    expect((await off.http.get('/v1/platform/tenants').set('x-platform-key', env.platformKey).expect(401)).body.code).toBe('platform_key_disabled');
    // Tenant tokens never worked here and still don't.
    await off.http
      .get('/v1/platform/tenants')
      .set('authorization', `Bearer ${await token('00000000-0000-7000-8000-000000000000', 'x')}`)
      .expect(401);
  });
});
