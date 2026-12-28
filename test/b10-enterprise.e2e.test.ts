import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Db } from '../src/database/db.service.js';
import { DrService } from '../src/enterprise/dr.js';
import { KMS_CHECKER, type StubKmsChecker, TenantKeyService } from '../src/enterprise/keys.js';
import { type Call, seedSandbox } from '../src/sandbox/sandbox.js';
import { TenantMover } from '../src/tenancy/mover.js';
import { env } from './env.js';
import { assign, newTenant, newUser, roleId, startApp, token, type TestApp, type TestTenant } from './helpers.js';

let t: TestApp;
let ded: pg.Pool;
let mover: TenantMover;
const ROLE_ARN = 'arn:aws:iam::123456789012:role/erm-test-api';
const KEY = (n: string, region = 'ap-south-1') => `arn:aws:kms:${region}:210987654321:key/0f0e0d0c-0000-4000-8000-0000000000${n}`;

beforeAll(async () => {
  t = await startApp({ DB_CLUSTERS: 'ded', DATABASE_URL__DED: env.dedAppUrl, KMS_DRIVER: 'stub', API_ROLE_ARN: ROLE_ARN, DATABASE_DR_URL: env.dedAppUrl });
  ded = new pg.Pool({ connectionString: env.dedOwnerUrl, max: 4 });
  mover = new TenantMover(new Map([['shared', t.owner], ['ded', ded]]));
});
afterAll(async () => {
  await ded.end();
  await t.close();
});

const call: Call = async (method, path, o = {}) => {
  let r = t.http[method.toLowerCase() as 'get'](path);
  if (o.token) r = r.set('authorization', `Bearer ${o.token}`);
  if (o.platformKey) r = r.set('x-platform-key', o.platformKey);
  if (o.ifMatch) r = r.set('if-match', o.ifMatch);
  if (o.file) {
    for (const [k, v] of Object.entries(o.file.fields)) r = r.field(k, v);
    r = r.attach('file', Buffer.from(o.file.content), { filename: o.file.name, contentType: o.file.type });
  }
  const res = o.body === undefined ? await r : await r.send(o.body as object);
  return { status: res.status, body: res.body, etag: res.headers.etag };
};
// Owner connections in tests are superusers, which bypass row-level security: filter explicitly.
const rows = async (p: pg.Pool, tenantId: string, table: string) => {
  const c = await p.connect();
  try {
    await c.query('BEGIN');
    await c.query("SELECT set_config('app.tenant_id', $1, true)", [tenantId]);
    const r = await c.query<{ n: string }>(`SELECT count(*) AS n FROM ${table} WHERE tenant_id = $1`, [tenantId]);
    await c.query('COMMIT');
    return Number(r.rows[0]!.n);
  } finally {
    c.release();
  }
};

describe('dedicated databases (ENT-01)', () => {
  let tenantId: string;
  let as: (k: string) => Promise<{ authorization: string }>;
  let scimToken: string;

  beforeAll(async () => {
    const s = await seedSandbox(call, { platformKey: env.platformKey, devSecret: env.devSecret, code: `mv-${Date.now().toString(36)}` });
    tenantId = s.tenantId;
    as = async (k) => ({ authorization: `Bearer ${await token(tenantId, s.users[k]!.idpSubject)}` });
    const admin = { authorization: `Bearer ${await token(tenantId, `admin@${s.code}`)}` };
    scimToken = (await t.http.post('/v1/scim-tokens').set(admin).send({ name: 'Entra ID', defaultOrgUnitId: (await t.http.get('/v1/org-units').set(admin)).body[0].id }).expect(201)).body.token;
  });

  it('blocks the tenant while it is moving, then copies every row and verifies each table', async () => {
    const before = (await t.http.get('/v1/risks').set(await as('riskManager')).expect(200)).body;
    await t.owner.query("UPDATE tenant SET move_state = 'moving' WHERE id = $1", [tenantId]);
    t.app.get(Db).forgetHomes();
    const blocked = await t.http.get('/v1/risks').set(await as('riskManager')).expect(503);
    expect(blocked.body.code).toBe('tenant_moving');
    expect(blocked.headers['retry-after']).toBeDefined();
    await t.owner.query('UPDATE tenant SET move_state = NULL WHERE id = $1', [tenantId]);

    const r = await mover.move({ tenantId, to: 'ded', performedBy: 'test operator', settleMs: 0 });
    t.app.get(Db).forgetHomes();
    expect(r).toMatchObject({ from: 'shared', to: 'ded', resumed: false });
    expect(r.tables).toBeGreaterThan(20);
    expect(r.checksums.change_log!.rows).toBeGreaterThan(10);
    expect((await t.owner.query('SELECT db_cluster, tier, move_state FROM tenant WHERE id = $1', [tenantId])).rows[0]).toEqual({ db_cluster: 'ded', tier: 'dedicated', move_state: null });

    // Same answers from the new database, and the audit chain still verifies there.
    const after = (await t.http.get('/v1/risks').set(await as('riskManager')).expect(200)).body;
    expect(after).toEqual(before);
    expect((await t.http.post('/v1/audit/verify').set(await as('auditor')).expect(200)).body).toMatchObject({ ok: true });
    // SCIM tokens are found in the tenant's new home.
    await t.http.get('/v1/scim/v2/Users').set({ authorization: `Bearer ${scimToken}` }).expect(200);
  });

  it('writes go to the dedicated database; the old copy is evicted only once the tenant lives elsewhere', async () => {
    const before = await rows(ded, tenantId, 'change_log');
    const cats = (await t.http.get('/v1/risk-categories').set(await as('cro')).expect(200)).body;
    const owner = (await t.http.get('/v1/users').set(await as('cro')).expect(200)).body.items[0].id;
    const unit = (await t.http.get('/v1/org-units').set(await as('cro')).expect(200)).body[0].id;
    await t.http.post('/v1/risks').set(await as('riskManager')).send({ title: 'Written after the move', orgUnitId: unit, categoryId: cats[0].id, ownerId: owner }).expect(201);
    expect(await rows(ded, tenantId, 'change_log')).toBeGreaterThan(before);
    const stale = await rows(t.owner, tenantId, 'risk');
    expect(stale).toBe(8); // the shared database still holds the copy taken at the move

    // The dedicated database refuses to evict the tenant it serves.
    await expect(mover.evict(tenantId, 'ded')).rejects.toThrow(/lives in "ded"/);
    const ev = (await mover.evict(tenantId, 'shared')) as { rowsDeleted: number };
    expect(ev.rowsDeleted).toBeGreaterThan(50);
    expect(await rows(t.owner, tenantId, 'risk')).toBe(0);
    expect(await rows(t.owner, tenantId, 'change_log')).toBe(0);
    // The directory row stays: it is how every server finds the tenant.
    expect((await t.owner.query('SELECT count(*)::int AS n FROM tenant WHERE id = $1', [tenantId])).rows[0].n).toBe(1);
    await t.http.get('/v1/risks').set(await as('riskManager')).expect(200);
    const moves = (await t.http.get(`/v1/platform/tenants/${tenantId}/moves`).set('x-platform-key', env.platformKey).expect(200)).body;
    expect(moves, JSON.stringify(moves)).toHaveProperty('moves');
    expect(moves.moves[0]).toMatchObject({ toCluster: 'ded', status: 'cleaned' });
    const dbs = (await t.http.get('/v1/platform/databases').set('x-platform-key', env.platformKey).expect(200)).body;
    expect(dbs).toEqual(expect.arrayContaining([expect.objectContaining({ name: 'ded', ok: true, tenants: expect.any(Number) })]));
  });

  it('moves back to the shared database, keeping identity sequences ahead of copied values', async () => {
    const r = await mover.move({ tenantId, to: 'shared', performedBy: 'test operator', settleMs: 0 });
    t.app.get(Db).forgetHomes();
    expect(r.to).toBe('shared');
    await mover.evict(tenantId, 'ded');
    const risks = (await t.http.get('/v1/risks').set(await as('riskManager')).expect(200)).body;
    expect(JSON.stringify(risks)).toContain('Written after the move');
    // A new audit entry gets a sequence number after every copied one, so the chain continues.
    const unit = (await t.http.get('/v1/org-units').set(await as('cro')).expect(200)).body[0].id;
    await t.http.post('/v1/org-units').set({ authorization: `Bearer ${await token(tenantId, (await t.owner.query('SELECT idp_subject FROM app_user WHERE tenant_id = $1 AND idp_subject LIKE $2', [tenantId, 'admin@%'])).rows[0].idp_subject)}` }).send({ parentId: unit, code: 'BACK', name: 'Back home', type: 'business_unit' }).expect(201);
    expect((await t.http.post('/v1/audit/verify').set(await as('auditor')).expect(200)).body).toMatchObject({ ok: true });
  });

  it('refuses a move to the same database and reopens the tenant when a copy fails', async () => {
    await expect(mover.move({ tenantId, to: 'shared', performedBy: 'x', settleMs: 0 })).rejects.toThrow(/already lives/);
    const broken = new TenantMover(new Map([['shared', t.owner], ['ded', ded]]));
    // A target that is not the database it claims to be is refused before anything is blocked.
    await ded.query("UPDATE cluster_identity SET name = 'other'");
    try {
      await expect(broken.move({ tenantId, to: 'ded', performedBy: 'x', settleMs: 0 })).rejects.toThrow(/calls itself "other"/);
    } finally {
      await ded.query("UPDATE cluster_identity SET name = 'ded'");
    }
    expect((await t.owner.query('SELECT move_state FROM tenant WHERE id = $1', [tenantId])).rows[0].move_state).toBeNull();
  });
});

describe('customer-managed keys (ENT-02)', () => {
  let ten: TestTenant;
  let second: { id: string; token: string };
  let keyId: string;
  beforeAll(async () => {
    ten = await newTenant(t, 'byok');
    second = await newUser(t, ten, ten.rootOrgUnitId, 'SecondAdmin');
    await assign(t, ten, second.id, await roleId(t, ten, 'TENANT_ADMIN'), ten.rootOrgUnitId);
  });

  it('gives the key policy for this tenant only, and refuses keys outside India', async () => {
    const l = (await t.http.get('/v1/encryption/keys').set(ten.auth()).expect(200)).body;
    expect(l.current).toBeNull();
    expect(l.policy.statements[0]).toMatchObject({ Principal: { AWS: ROLE_ARN }, Condition: { StringEquals: { 'kms:EncryptionContext:tenant': ten.tenantId } } });
    const bad = await t.http.post('/v1/encryption/keys').set(ten.auth()).send({ keyArn: KEY('01', 'us-east-1') }).expect(400);
    expect(bad.body.code).toBe('key_region_not_allowed');
    await t.http.post('/v1/encryption/keys').set(ten.auth()).send({ keyArn: 'arn:aws:kms:ap-south-1:210987654321:alias/mine' }).expect(400);
    keyId = (await t.http.post('/v1/encryption/keys').set(ten.auth()).send({ keyArn: KEY('01') }).expect(201)).body.id;
    await t.http.post('/v1/encryption/keys').set(ten.auth()).send({ keyArn: KEY('01') }).expect(409);
  });

  it('activates only after verification, by a second administrator', async () => {
    expect((await t.http.post(`/v1/encryption/keys/${keyId}/activate`).set(ten.auth()).expect(409)).body.code).toBe('not_verified');
    const v = (await t.http.post(`/v1/encryption/keys/${keyId}/verify`).set(ten.auth()).expect(200)).body;
    expect(v).toMatchObject({ ok: true, contextEnforced: true, warnings: [] });
    await t.http.post(`/v1/encryption/keys/${keyId}/activate`).set(ten.auth()).expect(403);
    const a = (await t.http.post(`/v1/encryption/keys/${keyId}/activate`).set({ authorization: `Bearer ${second.token}` }).expect(200)).body;
    expect(a.status).toBe('active');
    expect((await t.http.get('/v1/encryption/keys').set(ten.auth()).expect(200)).body.current).toBe(KEY('01'));
  });

  it('marks a key that stops working, tells administrators, and recovers when it works again', async () => {
    const stub = t.app.get<StubKmsChecker>(KMS_CHECKER);
    const keys = t.app.get(TenantKeyService);
    stub.refused.add(KEY('01'));
    try {
      await keys.checkAll();
      const k = (await t.http.get('/v1/encryption/keys').set(ten.auth()).expect(200)).body.keys[0];
      expect(k).toMatchObject({ status: 'unavailable', lastError: expect.stringMatching(/Disabled/) });
      const n = (await t.http.get('/v1/notifications').set({ authorization: `Bearer ${second.token}` }).expect(200)).body;
      expect(JSON.stringify(n)).toContain('tenant.key_unavailable');
    } finally {
      stub.refused.delete(KEY('01'));
    }
    await keys.checkAll();
    expect((await t.http.get('/v1/encryption/keys').set(ten.auth()).expect(200)).body.keys[0].status).toBe('active');
    const ev = (await t.http.get('/v1/security-events').set(ten.auth()).expect(200)).body;
    const types = (Array.isArray(ev) ? ev : ev.items).map((e: { eventType: string }) => e.eventType);
    expect(types).toEqual(expect.arrayContaining(['tenant.key_unavailable', 'tenant.key_restored', 'tenant.key_activated']));
  });

  it('rotates: the old key is retired and released once files are re-encrypted', async () => {
    const k2 = (await t.http.post('/v1/encryption/keys').set(ten.auth()).send({ keyArn: KEY('02', 'ap-south-2') }).expect(201)).body.id;
    await t.http.post(`/v1/encryption/keys/${k2}/verify`).set(ten.auth()).expect(200);
    await t.http.post(`/v1/encryption/keys/${k2}/activate`).set({ authorization: `Bearer ${second.token}` }).expect(200);
    const list = (await t.http.get('/v1/encryption/keys').set(ten.auth()).expect(200)).body.keys;
    expect(list.find((k: { id: string }) => k.id === keyId).status).toBe('retired');
    expect((await t.http.post(`/v1/encryption/keys/${keyId}/release`).set(ten.auth()).expect(409)).body.code).toBe('rekey_in_progress');
    // Development storage has no keys: re-encryption completes at once.
    await t.app.get(TenantKeyService).rekey(ten.tenantId);
    expect((await t.http.post(`/v1/encryption/keys/${keyId}/release`).set(ten.auth()).expect(200)).body.status).toBe('released');
  });
});

describe('disaster recovery (ENT-03)', () => {
  it('writes a canary in every database and reports the replica', async () => {
    await t.app.get(DrService).canary();
    const at = (await ded.query('SELECT written_at FROM dr_canary')).rows[0].written_at;
    expect(Date.now() - new Date(at).getTime()).toBeLessThan(60_000);
    const s = (await t.http.get('/v1/platform/dr/status').set('x-platform-key', env.platformKey).expect(200)).body;
    expect(s.targets).toEqual({ rpoSeconds: 900, rtoSeconds: 14_400 });
    // The test "replica" is a normal database: the check says so.
    expect(s.replica).toMatchObject({ configured: true, reachable: true, inRecovery: false, ok: false });
    expect(s.replica.problems[0]).toMatch(/not a replica/);
    expect(s.drills.find((d: { kind: string }) => d.kind === 'replica_promotion').due).toBe(true);
  });

  it('records drills and judges them against the RPO and RTO targets', async () => {
    const base = { kind: 'replica_promotion', environment: 'staging', sourceRegion: 'ap-south-1', targetRegion: 'ap-south-2', startedAt: new Date(Date.now() - 3_600_000).toISOString(), finishedAt: new Date().toISOString(), checks: [{ name: 'audit chain intact', ok: true }], performedBy: 'Ops engineer' };
    expect((await t.http.post('/v1/platform/dr/drills').set('x-platform-key', env.platformKey).send({ ...base, rpoSeconds: 42, rtoSeconds: 1800 }).expect(201)).body.passed).toBe(true);
    expect((await t.http.post('/v1/platform/dr/drills').set('x-platform-key', env.platformKey).send({ ...base, rpoSeconds: 4000, rtoSeconds: 1800 }).expect(201)).body.passed).toBe(false);
    expect((await t.http.post('/v1/platform/dr/drills').set('x-platform-key', env.platformKey).send({ ...base, rpoSeconds: 10, rtoSeconds: 60, checks: [{ name: 'schema version', ok: false }] }).expect(201)).body.passed).toBe(false);
    await t.http.post('/v1/platform/dr/drills').send({ ...base, rpoSeconds: 1, rtoSeconds: 1 }).expect(401);
    const s = (await t.http.get('/v1/platform/dr/status').set('x-platform-key', env.platformKey).expect(200)).body;
    expect(s.drills.find((d: { kind: string }) => d.kind === 'replica_promotion').due).toBe(false);
    // Drill records cannot be edited.
    await expect(t.owner.query('UPDATE dr_drill SET passed = true')).rejects.toThrow(/append-only/);
  });
});

describe('sandboxes and configuration promotion (ENT-04)', () => {
  let prod: TestTenant;
  let sandboxId: string;
  let sandboxAdmin: { authorization: string };
  let prodSecond: { id: string; token: string };
  let promoId: string;

  beforeAll(async () => {
    prod = await newTenant(t, 'prod');
    prodSecond = await newUser(t, prod, prod.rootOrgUnitId, 'ProdAdmin2');
    await assign(t, prod, prodSecond.id, await roleId(t, prod, 'TENANT_ADMIN'), prod.rootOrgUnitId);
  });

  it('creates a sandbox with production\'s administrators and configuration', async () => {
    await t.http.post('/v1/risk-categories').set(prod.auth()).send({ code: 'PROD_ONLY', name: 'Made in production' }).expect(201);
    const s = (await t.http.post(`/v1/platform/tenants/${prod.tenantId}/sandboxes`).set('x-platform-key', env.platformKey).send({ code: `sbx-${Date.now().toString(36)}` }).expect(201)).body;
    sandboxId = s.sandbox.id;
    expect(s.administrators).toHaveLength(2);
    const subject = (await t.owner.query('SELECT idp_subject FROM app_user WHERE id = $1', [prod.adminUserId])).rows[0].idp_subject;
    sandboxAdmin = { authorization: `Bearer ${await token(sandboxId, subject)}` };
    const cats = (await t.http.get('/v1/risk-categories').set(sandboxAdmin).expect(200)).body;
    expect(cats.map((c: { code: string }) => c.code)).toContain('PROD_ONLY');
    // A sandbox cannot have sandboxes, and production cannot promote.
    await t.http.post(`/v1/platform/tenants/${sandboxId}/sandboxes`).set('x-platform-key', env.platformKey).send({ code: `sbx2-${Date.now().toString(36)}` }).expect(409);
    expect((await t.http.post('/v1/config/promotions').set(prod.auth()).send({ note: 'Should not work from production' }).expect(409)).body.code).toBe('not_a_sandbox');
  });

  it('promotes on request, applied only by a different production administrator', async () => {
    await t.http.post('/v1/risk-categories').set(sandboxAdmin).send({ code: 'BUILT_IN_SANDBOX', name: 'Designed in the sandbox' }).expect(201);
    const r = (await t.http.post('/v1/config/promotions').set(sandboxAdmin).send({ parts: ['riskCategories'], note: 'New category for the 2027 taxonomy' }).expect(201)).body;
    promoId = r.id;
    expect(r.preview).toMatchObject({ create: 1 });
    await t.http.post('/v1/config/promotions').set(sandboxAdmin).send({ note: 'A second one while the first waits' }).expect(409);
    const mine = (await t.http.get('/v1/config/promotions').set(sandboxAdmin).expect(200)).body;
    expect(mine).toEqual([expect.objectContaining({ id: promoId, status: 'pending' })]);
    const inbox = (await t.http.get('/v1/config/promotions?status=pending').set(prod.auth()).expect(200)).body;
    expect(inbox).toHaveLength(1);
    const detail = (await t.http.get(`/v1/config/promotions/${promoId}`).set(prod.auth()).expect(200)).body;
    expect(detail).toMatchObject({ changedSinceRequest: false, requestedByName: 'Admin' });
    // The requester is the same person in production: refused.
    expect((await t.http.post(`/v1/config/promotions/${promoId}/decision`).set(prod.auth()).send({ decision: 'apply' }).expect(403)).body.code).toBe('segregation_of_duties');
    // Production changed meanwhile: the person applying must confirm the new preview.
    await t.http.post('/v1/risk-categories').set(prod.auth()).send({ code: 'BUILT_IN_SANDBOX', name: 'Someone made it in production too' }).expect(201);
    const other = { authorization: `Bearer ${prodSecond.token}` };
    expect((await t.http.get(`/v1/config/promotions/${promoId}`).set(other).expect(200)).body.changedSinceRequest).toBe(true);
    expect((await t.http.post(`/v1/config/promotions/${promoId}/decision`).set(other).send({ decision: 'apply' }).expect(409)).body.code).toBe('preview_changed');
    const done = (await t.http.post(`/v1/config/promotions/${promoId}/decision`).set(other).send({ decision: 'apply', acknowledgeChanges: true }).expect(200)).body;
    expect(done.status).toBe('applied');
    const cat = (await t.http.get('/v1/risk-categories').set(prod.auth()).expect(200)).body.find((c: { code: string }) => c.code === 'BUILT_IN_SANDBOX');
    expect(cat.name).toBe('Designed in the sandbox');
    expect((await t.http.get('/v1/config/promotions').set(sandboxAdmin).expect(200)).body[0].status).toBe('applied');
  });

  it('lets the requester withdraw, and needs a reason to reject', async () => {
    const r = (await t.http.post('/v1/config/promotions').set(sandboxAdmin).send({ note: 'Everything, for a full refresh' }).expect(201)).body;
    await t.http.post(`/v1/config/promotions/${r.id}/decision`).set({ authorization: `Bearer ${prodSecond.token}` }).send({ decision: 'reject' }).expect(400);
    expect((await t.http.post(`/v1/config/promotions/${r.id}/withdraw`).set(sandboxAdmin).expect(200)).body.status).toBe('withdrawn');
    await t.http.post(`/v1/config/promotions/${r.id}/decision`).set({ authorization: `Bearer ${prodSecond.token}` }).send({ decision: 'reject', comment: 'Too broad for one change' }).expect(409);
  });
});
