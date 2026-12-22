import 'reflect-metadata';
import type { INestApplication } from '@nestjs/common';
import { SignJWT } from 'jose';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pg from 'pg';
import request from 'supertest';
import { createApp } from '../src/bootstrap.js';
import { loadConfig } from '../src/common/config.js';
import type { WorkflowDefinition } from '../src/workflow/definition.js';
import { WorkflowRegistry } from '../src/workflow/registry.js';
import { env } from './env.js';

export const TEST_WORKFLOW: WorkflowDefinition = {
  objectType: 'TEST_REQUEST',
  version: 1,
  initial: 'draft',
  states: {
    draft: {},
    in_review: { approval: { stepCode: 'review', approverRole: 'REVIEWER', slaHours: 24 } },
    approved: { final: true },
    rejected: { final: true },
  },
  transitions: [
    { from: 'draft', action: 'submit', to: 'in_review' },
    { from: 'in_review', action: 'approve', to: 'approved' },
    { from: 'in_review', action: 'reject', to: 'rejected' },
    { from: 'in_review', action: 'withdraw', to: 'draft' },
  ],
};

export interface TestApp {
  app: INestApplication;
  http: ReturnType<typeof request>;
  owner: pg.Pool;
  close(): Promise<void>;
}

export async function startApp(overrides: Record<string, string> = {}): Promise<TestApp> {
  const config = loadConfig({
    NODE_ENV: 'test',
    DATABASE_URL: env.appUrl,
    AUTH_MODE: 'dev',
    AUTH_DEV_SECRET: env.devSecret,
    PLATFORM_API_KEY: env.platformKey,
    ANCHOR_DIR: mkdtempSync(join(tmpdir(), 'erm-anchors-')),
    EVIDENCE_DIR: mkdtempSync(join(tmpdir(), 'erm-evidence-')),
    LOG_LEVEL: 'error',
    INTEGRATION_SECRET_KEY: env.integrationKey,
    CONFIG_TRANSPORT_KEY: env.transportKey,
    // Tests call receivers on localhost.
    OUTBOUND_ALLOW_HTTP: 'true',
    OUTBOUND_ALLOW_PRIVATE: 'true',
    ...overrides,
  });
  const app = await createApp(config, { schedule: false, logger: false });
  app.get(WorkflowRegistry).register(TEST_WORKFLOW);
  await app.init();
  const owner = new pg.Pool({ connectionString: env.ownerUrl, max: 2 });
  return {
    app,
    http: request(app.getHttpServer()),
    owner,
    async close() {
      await owner.end();
      await app.close();
    },
  };
}

export function token(tenantId: string, subject: string, opts: { secret?: string; audience?: string } = {}): Promise<string> {
  return new SignJWT({ tid: tenantId })
    .setProtectedHeader({ alg: 'HS256' })
    .setSubject(subject)
    .setIssuer('erm-dev')
    .setAudience(opts.audience ?? 'erm-api')
    .setIssuedAt()
    .setExpirationTime('10m')
    .sign(new TextEncoder().encode(opts.secret ?? env.devSecret));
}

let seq = 0;
export interface TestTenant {
  tenantId: string;
  rootOrgUnitId: string;
  adminUserId: string;
  adminToken: string;
  auth(t?: string): { authorization: string };
}

/** Creates a tenant through the platform API and returns its admin's token. */
export async function newTenant(t: TestApp, prefix = 't'): Promise<TestTenant> {
  const code = `${prefix}-${Date.now().toString(36)}-${seq++}`;
  const res = await t.http
    .post('/v1/platform/tenants')
    .set('x-platform-key', env.platformKey)
    .send({ code, name: `Tenant ${code}`, admin: { idpSubject: `admin@${code}`, email: `admin@${code}.test`, name: 'Admin' } })
    .expect(201);
  const adminToken = await token(res.body.tenant.id, `admin@${code}`);
  return {
    tenantId: res.body.tenant.id,
    rootOrgUnitId: res.body.rootOrgUnitId,
    adminUserId: res.body.adminUserId,
    adminToken,
    auth: (tk = adminToken) => ({ authorization: `Bearer ${tk}` }),
  };
}

/** Creates a user (as tenant admin) and returns its id and a token for it. */
export async function newUser(t: TestApp, tenant: TestTenant, orgUnitId: string, name: string) {
  const subject = `${name.toLowerCase()}-${seq++}`;
  const res = await t.http
    .post('/v1/users')
    .set(tenant.auth())
    .send({ idpSubject: subject, email: `${subject}@example.test`, name, orgUnitId })
    .expect(201);
  return { id: res.body.id as string, token: await token(tenant.tenantId, subject) };
}

export async function roleId(t: TestApp, tenant: TestTenant, code: string): Promise<string> {
  const res = await t.http.get('/v1/roles').set(tenant.auth()).expect(200);
  const r = res.body.find((x: { code: string }) => x.code === code);
  if (!r) throw new Error(`role ${code} not found`);
  return r.id;
}

export async function assign(t: TestApp, tenant: TestTenant, userId: string, role: string, scopeOrgId: string, includeChildren = true) {
  await t.http
    .post('/v1/role-assignments')
    .set(tenant.auth())
    .send({ userId, roleId: role, scopeOrgId, includeChildren })
    .expect(201);
}

/** Runs SQL as the runtime role erm_app with a tenant bound, as the API does. */
export async function asApp<T>(tenantId: string | null, fn: (c: pg.Client) => Promise<T>): Promise<T> {
  const c = new pg.Client({ connectionString: env.appUrl });
  await c.connect();
  try {
    await c.query('BEGIN');
    await c.query("SELECT set_config('app.tenant_id', $1, true)", [tenantId ?? '']);
    const r = await fn(c);
    await c.query('ROLLBACK');
    return r;
  } finally {
    await c.end();
  }
}

export interface RiskWorld {
  ten: TestTenant;
  fin: string;
  hr: string;
  owner: { id: string; token: string };
  manager: { id: string; token: string };
  hrOwner: { id: string; token: string };
  cat: Record<string, string>;
}

/** A tenant with Finance and HR units, a Finance risk owner, a tenant-wide risk manager and an HR risk owner. */
export async function riskWorld(t: TestApp, prefix: string): Promise<RiskWorld> {
  const ten = await newTenant(t, prefix);
  const ou = async (code: string) =>
    (await t.http.post('/v1/org-units').set(ten.auth()).send({ parentId: ten.rootOrgUnitId, code, name: code, type: 'business_unit' }).expect(201)).body.id as string;
  const fin = await ou('FIN');
  const hr = await ou('HR');
  const owner = await newUser(t, ten, fin, 'Owner');
  const manager = await newUser(t, ten, ten.rootOrgUnitId, 'Manager');
  const hrOwner = await newUser(t, ten, hr, 'HrOwner');
  await assign(t, ten, owner.id, await roleId(t, ten, 'RISK_OWNER'), fin);
  await assign(t, ten, manager.id, await roleId(t, ten, 'RISK_MANAGER'), ten.rootOrgUnitId);
  await assign(t, ten, hrOwner.id, await roleId(t, ten, 'RISK_OWNER'), hr);
  const cats = (await t.http.get('/v1/risk-categories').set(ten.auth()).expect(200)).body as { id: string; code: string }[];
  return { ten, fin, hr, owner, manager, hrOwner, cat: Object.fromEntries(cats.map((c) => [c.code, c.id])) };
}

/** Approves the open step for an object from the given approver's inbox. */
export async function approve(t: TestApp, w: { ten: TestTenant }, approverToken: string, objectId: string, decision: 'approve' | 'reject' = 'approve') {
  const inbox = await t.http.get('/v1/inbox').set(w.ten.auth(approverToken)).expect(200);
  const step = inbox.body.approvals.find((s: { objectId: string }) => s.objectId === objectId);
  if (!step) throw new Error(`no open step for ${objectId}`);
  return t.http.post(`/v1/approvals/${step.stepId}/decision`).set(w.ten.auth(approverToken)).send({ decision }).expect(200);
}

/** Creates a risk as the owner, submits it and has the manager approve it: an active risk. */
export async function activeRisk(t: TestApp, w: RiskWorld, title: string): Promise<{ id: string; riskNo: string }> {
  const r = await t.http.post('/v1/risks').set(w.ten.auth(w.owner.token)).send({ title, orgUnitId: w.fin, categoryId: w.cat.OP_EXECUTION, ownerId: w.owner.id }).expect(201);
  await t.http.post(`/v1/risks/${r.body.id}/submit`).set(w.ten.auth(w.owner.token)).expect(200);
  await approve(t, w, w.manager.token, r.body.id);
  return { id: r.body.id, riskNo: r.body.riskNo };
}

/** Runs a full assessment (create, rate, submit, approve) and returns it. */
export async function approvedAssessment(t: TestApp, w: RiskWorld, riskId: string, kind: string, likelihood: number, impact: number) {
  const a = await t.http
    .post(`/v1/risks/${riskId}/assessments`)
    .set(w.ten.auth(w.owner.token))
    .send({ kind, ratings: { likelihood: { level: likelihood, rationale: 'test' }, impact: { level: impact } } })
    .expect(201);
  await t.http.post(`/v1/assessments/${a.body.id}/submit`).set(w.ten.auth(w.owner.token)).expect(200);
  await approve(t, w, w.manager.token, a.body.id);
  return a.body as { id: string; finalScore: string; finalBand: string };
}

export interface ControlWorld extends RiskWorld {
  tester: { id: string; token: string };
  officer: { id: string; token: string };
}

/** Adds a Finance control tester and a tenant-wide compliance officer to a risk world. */
export async function controlWorld(t: TestApp, prefix: string): Promise<ControlWorld> {
  const w = await riskWorld(t, prefix);
  const tester = await newUser(t, w.ten, w.fin, 'Tester');
  const officer = await newUser(t, w.ten, w.ten.rootOrgUnitId, 'Officer');
  await assign(t, w.ten, tester.id, await roleId(t, w.ten, 'CONTROL_TESTER'), w.fin);
  await assign(t, w.ten, officer.id, await roleId(t, w.ten, 'COMPLIANCE_OFFICER'), w.ten.rootOrgUnitId);
  return { ...w, tester, officer };
}

export async function newControl(t: TestApp, w: ControlWorld, title: string, keyControl = true) {
  const c = await t.http.post('/v1/controls').set(w.ten.auth(w.manager.token)).send({
    title, type: 'preventive', nature: 'manual', frequency: 'monthly', keyControl, ownerId: w.owner.id, orgUnitId: w.fin,
  }).expect(201);
  return c.body as { id: string; controlNo: string };
}
