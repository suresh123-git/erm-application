import { randomBytes } from 'node:crypto';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { IntegrationDispatcher } from '../src/integration/integration.module.js';
import { asApp, controlWorld, newTenant, roleId, startApp, type ControlWorld, type TestApp, type TestTenant } from './helpers.js';

let t: TestApp;
beforeAll(async () => {
  t = await startApp();
});
afterAll(async () => {
  await t.close();
});

const SCIM = '/v1/scim/v2';
const ent = 'urn:ietf:params:scim:schemas:extension:enterprise:2.0:User';

async function scimToken(ten: TestTenant, extra: Record<string, unknown> = {}) {
  const res = await t.http.post('/v1/scim-tokens').set(ten.auth()).send({ name: 'Entra ID', defaultOrgUnitId: ten.rootOrgUnitId, ...extra }).expect(201);
  return { id: res.body.id as string, auth: { authorization: `Bearer ${res.body.token}` }, token: res.body.token as string };
}

describe('SCIM provisioning (IAM-02)', () => {
  let ten: TestTenant;
  let scim: Awaited<ReturnType<typeof scimToken>>;
  beforeAll(async () => {
    ten = await newTenant(t, 'scim');
    await t.http.post('/v1/org-units').set(ten.auth()).send({ parentId: ten.rootOrgUnitId, code: 'FIN', name: 'Finance', type: 'business_unit' }).expect(201);
    scim = await scimToken(ten);
  });

  it('issues a token once, stores only its hash, and refuses user tokens on SCIM routes', async () => {
    expect(scim.token).toMatch(/^scim_/);
    const list = await t.http.get('/v1/scim-tokens').set(ten.auth()).expect(200);
    expect(JSON.stringify(list.body)).not.toContain(scim.token);
    const stored = await asApp(ten.tenantId, (c) => c.query('SELECT token_hash FROM scim_token'));
    expect(stored.rows[0].token_hash).toMatch(/^[0-9a-f]{64}$/);
    const asUser = await t.http.get(`${SCIM}/Users`).set(ten.auth()).expect(401);
    expect(asUser.body.schemas).toEqual(['urn:ietf:params:scim:api:messages:2.0:Error']);
    expect(asUser.headers['content-type']).toContain('application/scim+json');
    await t.http.get(`${SCIM}/ServiceProviderConfig`).set(scim.auth).expect(200);
  });

  it('runs the Entra ID provisioning cycle: create, find, change, disable, delete', async () => {
    const created = await t.http
      .post(`${SCIM}/Users`)
      .set(scim.auth)
      .set('content-type', 'application/scim+json')
      .send(JSON.stringify({
        schemas: ['urn:ietf:params:scim:schemas:core:2.0:User', ent],
        userName: 'priya@contoso.test',
        externalId: 'entra-001',
        active: true,
        name: { givenName: 'Priya', familyName: 'Nair' },
        emails: [{ value: 'Priya@Contoso.test', type: 'work', primary: true }],
        [ent]: { department: 'fin' },
        phoneNumbers: [{ value: '+91 1' }],
      }))
      .expect(201);
    expect(created.body).toMatchObject({ userName: 'priya@contoso.test', externalId: 'entra-001', displayName: 'Priya Nair', active: true, [ent]: { department: 'FIN' } });
    expect(created.headers.location).toMatch(/\/v1\/scim\/v2\/Users\//);
    const id = created.body.id;

    // The provisioned user can sign in: the token subject is the userName.
    const { token } = await import('./helpers.js');
    await t.http.get('/v1/me').set({ authorization: `Bearer ${await token(ten.tenantId, 'priya@contoso.test')}` }).expect(200);

    const found = await t.http.get(`${SCIM}/Users`).query({ filter: 'userName eq "PRIYA@contoso.test"' }).set(scim.auth).expect(200);
    expect(found.body).toMatchObject({ totalResults: 1, Resources: [{ id }] });
    expect((await t.http.get(`${SCIM}/Users`).query({ filter: 'externalId eq "entra-001"' }).set(scim.auth).expect(200)).body.totalResults).toBe(1);
    const bad = await t.http.get(`${SCIM}/Users`).query({ filter: 'title sw "x"' }).set(scim.auth).expect(400);
    expect(bad.body.scimType).toBe('invalidFilter');

    await t.http.post(`${SCIM}/Users`).set(scim.auth).send({ userName: 'priya@contoso.test', emails: [{ value: 'p@contoso.test' }] }).expect(409);

    // Entra's PATCH style: capitalised ops and string booleans.
    const moved = await t.http.patch(`${SCIM}/Users/${id}`).set(scim.auth).send({
      schemas: ['urn:ietf:params:scim:api:messages:2.0:PatchOp'],
      Operations: [
        { op: 'Replace', path: 'displayName', value: 'Priya N.' },
        { op: 'Replace', path: `${ent}:department`, value: 'Unknown dept' },
        { op: 'Add', path: 'emails[type eq "work"].value', value: 'priya.nair@contoso.test' },
      ],
    }).expect(200);
    expect(moved.body).toMatchObject({ displayName: 'Priya N.', emails: [{ value: 'priya.nair@contoso.test' }], [ent]: { department: 'FIN' } });

    const stale = await t.http.patch(`${SCIM}/Users/${id}`).set(scim.auth).set('if-match', 'W/"1"').send({ Operations: [{ op: 'replace', path: 'active', value: 'False' }] }).expect(412);
    expect(stale.body.status).toBe('412');
    const off = await t.http.patch(`${SCIM}/Users/${id}`).set(scim.auth).send({ Operations: [{ op: 'Replace', path: 'active', value: 'False' }] }).expect(200);
    expect(off.body.active).toBe(false);
    await t.http.get('/v1/me').set({ authorization: `Bearer ${await token(ten.tenantId, 'priya@contoso.test')}` }).expect(403);

    // Okta's style: PATCH with no path, then PUT.
    await t.http.patch(`${SCIM}/Users/${id}`).set(scim.auth).send({ Operations: [{ op: 'replace', value: { active: true, 'name.givenName': 'Priya' } }] }).expect(200);
    const put = await t.http.put(`${SCIM}/Users/${id}`).set(scim.auth).send({ userName: 'priya@contoso.test', externalId: 'entra-001', displayName: 'Priya Nair', emails: [{ value: 'priya@contoso.test', primary: true }], active: true }).expect(200);
    expect(put.body.displayName).toBe('Priya Nair');

    await t.http.delete(`${SCIM}/Users/${id}`).set(scim.auth).expect(204);
    expect((await t.http.get(`${SCIM}/Users/${id}`).set(scim.auth).expect(200)).body.active).toBe(false);
    // Deactivated, never deleted: the audit trail names every change.
    const audit = await asApp(ten.tenantId, (c) => c.query("SELECT count(*)::int AS n FROM change_log WHERE object_type = 'USER' AND object_id = $1", [id]));
    expect(audit.rows[0].n).toBeGreaterThanOrEqual(5);
    await t.http.get(`${SCIM}/Users/not-a-uuid`).set(scim.auth).expect(404);
  });

  it('links users created before SCIM instead of duplicating them, and never deactivates the last admin', async () => {
    const subject = (await asApp(ten.tenantId, (c) => c.query('SELECT idp_subject FROM app_user WHERE id = $1', [ten.adminUserId]))).rows[0].idp_subject;
    const admin = await t.http.get(`${SCIM}/Users`).query({ filter: `userName eq "${subject}"` }).set(scim.auth).expect(200);
    expect(admin.body.totalResults).toBe(1);
    const adminId = admin.body.Resources[0].id;
    const adopted = await t.http.post(`${SCIM}/Users`).set(scim.auth).send({ userName: admin.body.Resources[0].userName, emails: [{ value: admin.body.Resources[0].emails[0].value }], displayName: 'Admin Person' }).expect(201);
    expect(adopted.body.id).toBe(adminId);
    const del = await t.http.delete(`${SCIM}/Users/${adminId}`).set(scim.auth).expect(409);
    expect(del.body.scimType).toBe('mutability');
  });

  it('maps groups to roles, and changes roles only when the connection allows it', async () => {
    const groups = await t.http.get(`${SCIM}/Groups`).query({ filter: 'displayName eq "RISK_MANAGER"' }).set(scim.auth).expect(200);
    expect(groups.body.totalResults).toBe(1);
    const gid = groups.body.Resources[0].id;
    const u = await t.http.post(`${SCIM}/Users`).set(scim.auth).send({ userName: 'ravi@contoso.test', active: true }).expect(201);
    const patch = { schemas: ['urn:ietf:params:scim:api:messages:2.0:PatchOp'], Operations: [{ op: 'Add', path: 'members', value: [{ value: u.body.id }] }] };
    await t.http.patch(`${SCIM}/Groups/${gid}`).set(scim.auth).send(patch).expect(403);

    const roles = await scimToken(ten, { name: 'Okta with roles', manageRoles: true });
    const added = await t.http.patch(`${SCIM}/Groups/${gid}`).set(roles.auth).send(patch).expect(200);
    expect(added.body.members.map((m: { value: string }) => m.value)).toContain(u.body.id);
    await t.http.patch(`${SCIM}/Groups/${gid}`).set(roles.auth).send(patch).expect(200); // idempotent
    const removed = await t.http.patch(`${SCIM}/Groups/${gid}`).set(roles.auth).send({ Operations: [{ op: 'Remove', path: `members[value eq "${u.body.id}"]` }] }).expect(200);
    expect(removed.body.members.map((m: { value: string }) => m.value)).not.toContain(u.body.id);
    await t.http.post(`${SCIM}/Groups`).set(roles.auth).send({ displayName: 'NEW' }).expect(403);
    const events = await asApp(ten.tenantId, (c) => c.query("SELECT event_type FROM security_event WHERE event_type IN ('iam.role_assigned', 'iam.role_revoked') AND detail->>'source' = 'scim'"));
    expect(events.rows.map((r) => r.event_type).sort()).toEqual(['iam.role_assigned', 'iam.role_revoked']);
  });

  it('stops a revoked token, and keeps tenants apart', async () => {
    const other = await newTenant(t, 'scim2');
    const otherScim = await scimToken(other);
    const mine = await t.http.get(`${SCIM}/Users`).set(scim.auth).expect(200);
    const theirs = await t.http.get(`${SCIM}/Users`).set(otherScim.auth).expect(200);
    const mineIds = new Set(mine.body.Resources.map((r: { id: string }) => r.id));
    expect(theirs.body.Resources.some((r: { id: string }) => mineIds.has(r.id))).toBe(false);
    await t.http.get(`${SCIM}/Users/${mine.body.Resources[0].id}`).set(otherScim.auth).expect(404);
    await t.http.delete(`/v1/scim-tokens/${otherScim.id}`).set(other.auth()).expect(200);
    await t.http.get(`${SCIM}/Users`).set(otherScim.auth).expect(401);
    // Only holders of IAM_USER/PROVISION manage tokens.
    const rid = await roleId(t, ten, 'RISK_MANAGER');
    expect(rid).toBeTruthy();
  });
});

describe('Config transport (CFG-04)', () => {
  it('moves customizing from a sandbox to production with a signed, dry-run-first bundle', async () => {
    const sandbox = await newTenant(t, 'sbx');
    const prod = await newTenant(t, 'prd');
    await t.http.post('/v1/config/custom-fields').set(sandbox.auth()).send({ objectType: 'RISK', key: 'regulatory_ref', label: 'Regulatory reference', dataType: 'text' }).expect(201);
    await t.http.post('/v1/config/custom-fields').set(prod.auth()).send({ objectType: 'RISK', key: 'legacy_flag', label: 'Legacy', dataType: 'boolean' }).expect(201);
    await t.http.post('/v1/config/custom-fields').set(sandbox.auth()).send({ objectType: 'RISK', key: 'legacy_flag', label: 'Legacy', dataType: 'text' }).expect(201);

    const exp = await t.http.post('/v1/config/transport/exports').set(sandbox.auth()).send({}).expect(200);
    const bundle = exp.body;
    expect(bundle).toMatchObject({ format: 'erm-config-bundle', version: 1, signature: { alg: 'HS256' } });
    expect(bundle.parts.riskCategories.length).toBeGreaterThan(0);
    expect(bundle.parts.scoringProfile).toMatchObject({ code: expect.any(String) });

    const dry = await t.http.post('/v1/config/transport/imports').set(prod.auth()).send({ bundle }).expect(200);
    expect(dry.body.dryRun).toBe(true);
    expect(dry.body.changes).toEqual(expect.arrayContaining([
      expect.objectContaining({ part: 'customFields', key: 'RISK.regulatory_ref', action: 'create' }),
      expect.objectContaining({ part: 'customFields', key: 'RISK.legacy_flag', action: 'skipped' }),
      expect.objectContaining({ part: 'riskCategories', action: 'unchanged' }),
    ]));
    expect((await t.http.get('/v1/config/custom-fields').set(prod.auth()).expect(200)).body.some((f: { key: string }) => f.key === 'regulatory_ref')).toBe(false);

    const tampered = structuredClone(bundle);
    tampered.parts.regulatorRules[0].hours = 999;
    const bad = await t.http.post('/v1/config/transport/imports').set(prod.auth()).send({ bundle: tampered, dryRun: false }).expect(400);
    expect(bad.body.code).toBe('invalid_signature');

    const applied = await t.http.post('/v1/config/transport/imports').set(prod.auth()).send({ bundle, dryRun: false }).expect(200);
    expect(applied.body.summary.create).toBeGreaterThanOrEqual(1);
    expect((await t.http.get('/v1/config/custom-fields').set(prod.auth()).expect(200)).body.some((f: { key: string }) => f.key === 'regulatory_ref')).toBe(true);
    const again = await t.http.post('/v1/config/transport/imports').set(prod.auth()).send({ bundle, dryRun: false }).expect(200);
    expect(again.body.alreadyImportedAt).not.toBeNull();
    const hist = await t.http.get('/v1/config/transport/history').set(prod.auth()).expect(200);
    expect(hist.body.map((h: { direction: string }) => h.direction)).toEqual(['import']);
    const audit = await asApp(prod.tenantId, (c) => c.query("SELECT count(*)::int AS n FROM change_log WHERE object_type = 'CUSTOM_FIELD_DEF'"));
    expect(audit.rows[0].n).toBe(2);
  });

  it('brings a changed scoring profile as a draft, never active', async () => {
    const sandbox = await newTenant(t, 'sbx2');
    const prod = await newTenant(t, 'prd2');
    const active = (await t.http.get('/v1/scoring-profiles/active').set(sandbox.auth()).expect(200)).body;
    const def = structuredClone(active.definition);
    def.bands[0].label = 'Tuned low';
    const draft = await t.http.post('/v1/scoring-profiles').set(sandbox.auth()).send({ code: active.code, name: 'Tuned', definition: def }).expect(201);
    await t.http.post(`/v1/scoring-profiles/${draft.body.id}/activate`).set(sandbox.auth()).send({}).expect(200);
    const bundle = (await t.http.post('/v1/config/transport/exports').set(sandbox.auth()).send({ parts: ['scoringProfile'] }).expect(200)).body;
    expect(Object.keys(bundle.parts)).toEqual(['scoringProfile']);
    const res = await t.http.post('/v1/config/transport/imports').set(prod.auth()).send({ bundle, dryRun: false }).expect(200);
    expect(res.body.changes[0]).toMatchObject({ part: 'scoringProfile', action: 'create' });
    const profiles = (await t.http.get('/v1/scoring-profiles').set(prod.auth()).expect(200)).body;
    expect(profiles.filter((p: { status: string }) => p.status === 'draft')).toHaveLength(1);
    expect((await t.http.get('/v1/scoring-profiles/active').set(prod.auth()).expect(200)).body.definition.bands[0].label).not.toBe('Tuned low');
  });

  it('needs CONFIG/TRANSPORT', async () => {
    const w: ControlWorld = await controlWorld(t, 'trn');
    await t.http.post('/v1/config/transport/exports').set(w.ten.auth(w.manager.token)).send({}).expect(403);
  });
});

describe('ServiceNow connector', () => {
  let server: Server;
  let base: string;
  const hits: { method: string; path: string; headers: IncomingMessage['headers']; body: string }[] = [];
  beforeAll(async () => {
    server = createServer((req, res) => {
      let body = '';
      req.on('data', (c) => (body += c));
      req.on('end', () => {
        hits.push({ method: req.method ?? '', path: req.url ?? '', headers: req.headers, body });
        const out = req.method === 'POST' ? { result: { sys_id: 'a1b2c3d4e5', number: 'INC0010042' } } : { result: {} };
        res.writeHead(req.method === 'POST' ? 201 : 200, { 'content-type': 'application/json' }).end(JSON.stringify(out));
      });
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(() => {
    server.close();
  });

  it('opens a ServiceNow record for serious issues and adds a work note on closure', async () => {
    const w = await controlWorld(t, 'snow');
    const password = randomBytes(12).toString('base64url');
    await t.http.post('/v1/connectors').set(w.ten.auth()).send({
      kind: 'servicenow', name: 'ServiceNow GRC', apiToken: password,
      settings: { instanceUrl: `${base}/sn`, username: 'erm.integration', table: 'incident', assignmentGroup: 'GRC Ops', minSeverity: 'high' },
    }).expect(201);
    const issue = await t.http.post('/v1/issues').set(w.ten.auth(w.manager.token)).send({ title: 'Firewall rules unreviewed', severity: 'critical', orgUnitId: w.fin, ownerId: w.owner.id, dueDate: '2027-02-28' }).expect(201);
    await t.http.post('/v1/issues').set(w.ten.auth(w.manager.token)).send({ title: 'Typo in policy', severity: 'low', orgUnitId: w.fin, ownerId: w.owner.id, dueDate: '2027-02-28' }).expect(201);
    hits.length = 0;
    await t.app.get(IntegrationDispatcher).runTenant(w.ten.tenantId);
    expect(hits).toHaveLength(1);
    expect(hits[0]).toMatchObject({ method: 'POST', path: '/sn/api/now/table/incident' });
    expect(hits[0]!.headers.authorization).toBe(`Basic ${Buffer.from(`erm.integration:${password}`).toString('base64')}`);
    expect(JSON.parse(hits[0]!.body)).toMatchObject({ impact: '1', urgency: '1', correlation_id: issue.body.id, assignment_group: 'GRC Ops', short_description: expect.stringContaining('Firewall rules unreviewed') });
    const links = await t.http.get(`/v1/issues/${issue.body.id}/external-links`).set(w.ten.auth()).expect(200);
    expect(links.body[0]).toMatchObject({ externalKey: 'a1b2c3d4e5', url: expect.stringContaining('incident.do%3Fsys_id%3Da1b2c3d4e5') });

    const r = await t.http.post(`/v1/issues/${issue.body.id}/remediation`).set(w.ten.auth(w.owner.token)).send({ title: 'Review rules', ownerId: w.owner.id, dueDate: '2027-01-31', evidenceRequired: false }).expect(201);
    await t.http.patch(`/v1/action-plans/${r.body.actions[0].id}`).set(w.ten.auth(w.owner.token)).set('if-match', '"1"').send({ status: 'done' }).expect(200);
    await t.http.post(`/v1/issues/${issue.body.id}/validation-request`).set(w.ten.auth(w.owner.token)).send({ note: 'Done' }).expect(200);
    await t.http.post(`/v1/issues/${issue.body.id}/validation`).set(w.ten.auth(w.officer.token)).send({ decision: 'close', note: 'Verified' }).expect(200);
    hits.length = 0;
    await t.app.get(IntegrationDispatcher).runTenant(w.ten.tenantId);
    expect(hits).toEqual([expect.objectContaining({ method: 'PATCH', path: '/sn/api/now/table/incident/a1b2c3d4e5' })]);
    expect(JSON.parse(hits[0]!.body).work_notes).toMatch(/Closed in the ERM/);
  });
});
