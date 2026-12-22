import { randomBytes } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { asApp, newTenant, startApp, token, type TestApp, type TestTenant } from './helpers.js';

let t: TestApp;
let a: TestTenant;
let b: TestTenant;

beforeAll(async () => {
  t = await startApp();
  a = await newTenant(t, 'iso-a');
  b = await newTenant(t, 'iso-b');
});
afterAll(() => t.close());

describe('tenant isolation (database)', () => {
  it('forces row-level security with the tenant policy on every table that has tenant_id', async () => {
    const { rows } = await t.owner.query(`
      SELECT c.relname, c.relrowsecurity, c.relforcerowsecurity,
             EXISTS (SELECT 1 FROM pg_policy p WHERE p.polrelid = c.oid AND p.polname = 'tenant_isolation') AS has_policy
        FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE n.nspname = 'public' AND c.relkind = 'r'
         AND EXISTS (SELECT 1 FROM pg_attribute a WHERE a.attrelid = c.oid AND a.attname = 'tenant_id' AND NOT a.attisdropped)`);
    expect(rows.length).toBeGreaterThan(10);
    const unsafe = rows.filter((r) => !r.relrowsecurity || !r.relforcerowsecurity || !r.has_policy).map((r) => r.relname);
    expect(unsafe).toEqual([]);
  });

  it('runs the API as a role that cannot bypass row-level security', async () => {
    const { rows } = await t.owner.query("SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = 'erm_app'");
    expect(rows[0]).toEqual({ rolsuper: false, rolbypassrls: false });
  });

  it('shows no tenant rows when no tenant is bound', async () => {
    const n = await asApp(null, async (c) => (await c.query('SELECT count(*)::int AS n FROM app_user')).rows[0].n);
    expect(n).toBe(0);
  });

  it("shows only the bound tenant's rows, even with no WHERE clause", async () => {
    const tenants = await asApp(a.tenantId, async (c) => (await c.query('SELECT DISTINCT tenant_id FROM org_unit')).rows);
    expect(tenants).toEqual([{ tenant_id: a.tenantId }]);
  });

  it("refuses to write a row into another tenant", async () => {
    await expect(
      asApp(a.tenantId, (c) =>
        c.query(
          "INSERT INTO role (tenant_id, id, code, name) VALUES ($1, '01900000-0000-7000-8000-00000000abcd', 'SNEAKY', 'x')",
          [b.tenantId],
        ),
      ),
    ).rejects.toThrow(/row-level security/);
  });
});

describe('tenant isolation (API)', () => {
  it("cannot read another tenant's records by id", async () => {
    await t.http.get(`/v1/org-units/${a.rootOrgUnitId}`).set(b.auth()).expect(404);
    await t.http.get(`/v1/users/${a.adminUserId}`).set(b.auth()).expect(404);
  });

  it('lists only own-tenant users', async () => {
    const res = await t.http.get('/v1/users').set(b.auth()).expect(200);
    expect(res.body.items.map((u: { id: string }) => u.id)).toEqual([b.adminUserId]);
  });

  it("rejects a token whose subject exists only in another tenant", async () => {
    const res = await t.http.get('/v1/me').set({ authorization: `Bearer ${await token(b.tenantId, 'nobody-here')}` });
    expect(res.status).toBe(403);
  });

  it('rejects unsigned, wrongly signed and wrong-audience tokens', async () => {
    await t.http.get('/v1/me').expect(401);
    const forged = await token(a.tenantId, 'x', { secret: randomBytes(32).toString('base64url') });
    await t.http.get('/v1/me').set({ authorization: `Bearer ${forged}` }).expect(401);
    const aud = await token(a.tenantId, 'x', { audience: 'someone-else' });
    await t.http.get('/v1/me').set({ authorization: `Bearer ${aud}` }).expect(401);
  });

  it('refuses platform operations without the platform key', async () => {
    await t.http.post('/v1/platform/tenants').send({}).expect(401);
    await t.http.post('/v1/platform/tenants').set('x-platform-key', 'wrong').send({}).expect(401);
  });
});
