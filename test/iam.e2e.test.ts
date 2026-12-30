import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { assign, newTenant, newUser, roleId, startApp, token, type TestApp, type TestTenant } from './helpers.js';

let t: TestApp;
let ten: TestTenant;
let financeId: string;
let bob: { id: string; token: string };

beforeAll(async () => {
  t = await startApp();
  ten = await newTenant(t, 'iam');
  financeId = (
    await t.http.post('/v1/org-units').set(ten.auth()).send({ parentId: ten.rootOrgUnitId, code: 'FIN', name: 'Finance', type: 'business_unit' }).expect(201)
  ).body.id;
  bob = await newUser(t, ten, financeId, 'Bob');
});
afterAll(() => t.close());

describe('permissions', () => {
  it('denies an action without the permission and records a security event', async () => {
    await assign(t, ten, bob.id, await roleId(t, ten, 'EMPLOYEE'), financeId);
    const res = await t.http.get('/v1/users').set(ten.auth(bob.token)).expect(403);
    expect(res.headers['content-type']).toContain('application/problem+json');
    expect(res.body.code).toBe('forbidden');
    const events = await t.http.get('/v1/security-events').set(ten.auth()).expect(200);
    expect(events.body.items.some((e: { eventType: string; actorId: string }) => e.eventType === 'auth.permission_denied' && e.actorId === bob.id)).toBe(true);
  });

  it('limits an org-scoped permission to that org unit and its children', async () => {
    const role = await t.http
      .post('/v1/roles')
      .set(ten.auth())
      .send({ code: 'ORG_EDITOR', name: 'Org editor', permissions: [{ object: 'ORG_UNIT', activity: 'CREATE' }, { object: 'ORG_UNIT', activity: 'DISPLAY' }] })
      .expect(201);
    await assign(t, ten, bob.id, role.body.id, financeId);
    await t.http.post('/v1/org-units').set(ten.auth(bob.token)).send({ parentId: financeId, code: 'FIN-AP', name: 'Payables', type: 'department' }).expect(201);
    await t.http.post('/v1/org-units').set(ten.auth(bob.token)).send({ parentId: ten.rootOrgUnitId, code: 'HR', name: 'HR', type: 'business_unit' }).expect(403);
  });

  it('reports effective permissions with their scope', async () => {
    const res = await t.http.get('/v1/me/permissions').set(ten.auth(bob.token)).expect(200);
    expect(res.body).toContainEqual(expect.objectContaining({ object: 'ORG_UNIT', activity: 'CREATE', scopeOrgId: financeId, tenantWide: false }));
  });

  it('does not let a tenant-scoped check pass with an org-scoped assignment', async () => {
    const role = await t.http
      .post('/v1/roles')
      .set(ten.auth())
      .send({ code: 'USER_ADMIN_LOCAL', name: 'Local user admin', permissions: [{ object: 'IAM_USER', activity: 'CREATE' }] })
      .expect(201);
    await assign(t, ten, bob.id, role.body.id, financeId);
    await t.http.post('/v1/users').set(ten.auth(bob.token)).send({ idpSubject: 'z', email: 'z@z.test', name: 'Z', orgUnitId: financeId }).expect(403);
  });
});

describe('roles and assignments', () => {
  it('blocks assigning roles to yourself (segregation of duties)', async () => {
    const res = await t.http
      .post('/v1/role-assignments')
      .set(ten.auth())
      .send({ userId: ten.adminUserId, roleId: await roleId(t, ten, 'AUDITOR'), scopeOrgId: ten.rootOrgUnitId })
      .expect(403);
    expect(res.body.detail).toMatch(/Segregation of duties/);
  });

  it('keeps system roles read-only', async () => {
    const id = await roleId(t, ten, 'TENANT_ADMIN');
    await t.http.patch(`/v1/roles/${id}`).set(ten.auth()).set('if-match', '"1"').send({ name: 'x' }).expect(403);
    await t.http.delete(`/v1/roles/${id}`).set(ten.auth()).expect(403);
  });

  it('rejects unknown permissions by name', async () => {
    const res = await t.http.post('/v1/roles').set(ten.auth()).send({ code: 'BAD', name: 'Bad', permissions: [{ object: 'NOPE', activity: 'DO' }] }).expect(400);
    expect(res.body.unknown).toEqual(['NOPE/DO']);
  });

  it('refuses to delete a role that is still assigned', async () => {
    await t.http.delete(`/v1/roles/${await roleId(t, ten, 'ORG_EDITOR')}`).set(ten.auth()).expect(409);
  });
});

describe('users and optimistic locking', () => {
  it('needs If-Match and rejects a stale version', async () => {
    await t.http.patch(`/v1/users/${bob.id}`).set(ten.auth()).send({ name: 'Robert' }).expect(428);
    const ok = await t.http.patch(`/v1/users/${bob.id}`).set(ten.auth()).set('if-match', '"1"').send({ name: 'Robert' }).expect(200);
    expect(ok.headers.etag).toBe('"2"');
    await t.http.patch(`/v1/users/${bob.id}`).set(ten.auth()).set('if-match', '"1"').send({ name: 'Bobby' }).expect(412);
  });

  it('blocks a deactivated user immediately', async () => {
    const cur = await t.http.get(`/v1/users/${bob.id}`).set(ten.auth()).expect(200);
    await t.http.patch(`/v1/users/${bob.id}`).set(ten.auth()).set('if-match', String(cur.headers.etag)).send({ status: 'inactive' }).expect(200);
    const res = await t.http.get('/v1/me').set(ten.auth(bob.token)).expect(403);
    expect(res.body.code).toBe('user_inactive');
  });

  it('says when no user is set up for a signed-in identity', async () => {
    const stranger = await token(ten.tenantId, 'nobody-here@iam');
    const res = await t.http.get('/v1/me').set(ten.auth(stranger)).expect(403);
    expect(res.body.code).toBe('user_not_provisioned');
  });

  it('pages through users with a cursor', async () => {
    for (let i = 0; i < 3; i++) await newUser(t, ten, financeId, `Pager${i}`);
    const first = await t.http.get('/v1/users?limit=2').set(ten.auth()).expect(200);
    expect(first.body.items).toHaveLength(2);
    const second = await t.http.get(`/v1/users?limit=2&cursor=${first.body.nextCursor}`).set(ten.auth()).expect(200);
    expect(second.body.items[0].id > first.body.items[1].id).toBe(true);
  });

  it('validates input and explains each problem', async () => {
    const res = await t.http.post('/v1/users').set(ten.auth()).send({ email: 'not-an-email' }).expect(400);
    expect(res.body.code).toBe('validation_failed');
    expect(res.body.errors.map((e: { path: string }) => e.path)).toEqual(expect.arrayContaining(['email', 'name', 'orgUnitId', 'idpSubject']));
  });
});

describe('people directory', () => {
  it('lets any signed-in user find active colleagues by name or email, at most 20, and look up names by id', async () => {
    const pia = await newUser(t, ten, financeId, 'Piadirectory');
    const found = await t.http.get('/v1/people').query({ q: 'piadir' }).set(ten.auth(pia.token)).expect(200);
    expect(found.body.some((p: { id: string }) => p.id === pia.id)).toBe(true);
    expect(Object.keys(found.body[0]).sort()).toEqual(['email', 'id', 'name', 'status']);
    const byId = await t.http.get('/v1/people').query({ ids: `${pia.id},${bob.id}` }).set(ten.auth(pia.token)).expect(200);
    expect(byId.body).toHaveLength(2); // ids also resolve inactive people, so old records still show names
    await t.http.get('/v1/people').query({ q: 'p' }).set(ten.auth(pia.token)).expect(400);
    await t.http.get('/v1/people').set(ten.auth(pia.token)).expect(400);
    const wild = await t.http.get('/v1/people').query({ q: '%%' }).set(ten.auth(pia.token)).expect(200);
    expect(wild.body).toHaveLength(0);
  });

  it('never shows people from another tenant', async () => {
    const pia = await newUser(t, ten, financeId, 'Piaother');
    const other = await newTenant(t, 'ppl2');
    const theirs = await t.http.get('/v1/people').query({ q: 'pia' }).set(other.auth()).expect(200);
    expect(theirs.body.some((p: { id: string }) => p.id === pia.id)).toBe(false);
    const leak = await t.http.get('/v1/people').query({ ids: pia.id }).set(other.auth()).expect(200);
    expect(leak.body).toHaveLength(0);
  });
});
