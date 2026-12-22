import { SignJWT } from 'jose';

/** Minimal HTTP client so the same seeder runs against a live server (fetch) or in tests (supertest). */
export type Call = (method: 'GET' | 'POST' | 'PATCH' | 'PUT', path: string, opts?: { token?: string; platformKey?: string; body?: unknown; ifMatch?: string }) => Promise<{ status: number; body: any; etag?: string }>;

export interface SandboxResult {
  tenantId: string;
  code: string;
  users: Record<string, { id: string; idpSubject: string; email: string; role: string }>;
  counts: Record<string, number>;
}

const PEOPLE: [key: string, name: string, unit: string, role: string][] = [
  ['cro', 'Meera Iyer (CRO)', 'ROOT', 'CRO'],
  ['riskManager', 'Arjun Menon (Risk manager)', 'ROOT', 'RISK_MANAGER'],
  ['compliance', 'Fatima Khan (Compliance)', 'ROOT', 'COMPLIANCE_OFFICER'],
  ['auditor', 'Rahul Verma (Internal audit)', 'ROOT', 'AUDITOR'],
  ['board', 'Kavita Desai (Board member)', 'ROOT', 'BOARD_MEMBER'],
  ['finOwner', 'Neha Gupta (Finance)', 'FIN', 'RISK_OWNER'],
  ['itOwner', 'Sanjay Pillai (IT)', 'IT', 'RISK_OWNER'],
  ['tester', 'Divya Nair (Control tester)', 'FIN', 'CONTROL_TESTER'],
  ['employee', 'Ravi Kumar (Employee)', 'IT', 'EMPLOYEE'],
];

const RISKS: [title: string, unit: 'FIN' | 'IT', category: string, owner: 'finOwner' | 'itOwner', inh: [number, number], res: [number, number]][] = [
  ['Key supplier insolvency disrupts deliveries', 'FIN', 'OP_EXECUTION', 'finOwner', [4, 5], [3, 4]],
  ['Payment fraud through changed vendor bank details', 'FIN', 'OP_EXTERNAL_FRAUD', 'finOwner', [4, 4], [2, 4]],
  ['Late financial close misses SEBI LODR deadlines', 'FIN', 'OP_EXECUTION', 'finOwner', [3, 4], [2, 3]],
  ['Ransomware encrypts core systems', 'IT', 'OP_DISRUPTION', 'itOwner', [4, 5], [3, 5]],
  ['Privileged access not reviewed', 'IT', 'TECHNOLOGY', 'itOwner', [3, 4], [3, 3]],
  ['Personal data exposed through misconfigured cloud storage', 'IT', 'OP_CLIENTS', 'itOwner', [3, 5], [2, 5]],
];

/**
 * Builds a demo tenant for the frontend team: an org tree, one user per role, risks with approved
 * inherent and residual scores, controls with tests, a KRI breach, an incident with regulator clocks,
 * an open issue, and a released board pack. Idempotent per code: a second run makes a new tenant.
 */
export async function seedSandbox(call: Call, opts: { platformKey: string; devSecret: string; code?: string; audience?: string }): Promise<SandboxResult> {
  const code = opts.code ?? `sandbox-${Date.now().toString(36)}`;
  const must = async (label: string, p: ReturnType<Call>, ok = [200, 201]) => {
    const r = await p;
    if (!ok.includes(r.status)) throw new Error(`${label}: HTTP ${r.status} ${JSON.stringify(r.body).slice(0, 300)}`);
    return r;
  };
  const tenant = (await must('tenant', call('POST', '/v1/platform/tenants', { platformKey: opts.platformKey, body: { code, name: `Sandbox ${code}`, admin: { idpSubject: `admin@${code}`, email: `admin@${code}.example`, name: 'Sandbox admin' } } }))).body;
  const tenantId: string = tenant.tenant.id;
  const tok = (sub: string) =>
    new SignJWT({ tid: tenantId }).setProtectedHeader({ alg: 'HS256' }).setSubject(sub).setIssuer('erm-dev').setAudience(opts.audience ?? 'erm-api').setIssuedAt().setExpirationTime('8h').sign(new TextEncoder().encode(opts.devSecret));
  const admin = await tok(`admin@${code}`);
  const units: Record<string, string> = { ROOT: tenant.rootOrgUnitId };
  for (const [c, name] of [['FIN', 'Finance'], ['IT', 'Technology']]) {
    units[c!] = (await must(`org ${c}`, call('POST', '/v1/org-units', { token: admin, body: { parentId: units.ROOT, code: c, name, type: 'business_unit' } }))).body.id;
  }
  // Entity types make the India regulator clocks and frameworks apply.
  const root = await must('root', call('GET', `/v1/org-units/${units.ROOT}`, { token: admin }));
  await must('entity types', call('PATCH', `/v1/org-units/${units.ROOT}`, { token: admin, ifMatch: root.etag, body: { entityTypes: ['company', 'listed_entity', 'india_body_corporate', 'data_fiduciary'] } }));
  const roles = Object.fromEntries(((await must('roles', call('GET', '/v1/roles', { token: admin }))).body as { code: string; id: string }[]).map((r) => [r.code, r.id]));
  const users: SandboxResult['users'] = {};
  const tokens: Record<string, string> = {};
  for (const [key, name, unit, role] of PEOPLE) {
    const sub = `${key}@${code}`;
    const email = `${key}@${code}.example`;
    const u = (await must(`user ${key}`, call('POST', '/v1/users', { token: admin, body: { idpSubject: sub, email, name, orgUnitId: units[unit] } }))).body;
    await must(`assign ${key}`, call('POST', '/v1/role-assignments', { token: admin, body: { userId: u.id, roleId: roles[role], scopeOrgId: units[unit], includeChildren: true } }));
    users[key] = { id: u.id, idpSubject: sub, email, role };
    tokens[key] = await tok(sub);
  }
  // Periods follow the tenant's fiscal year (April for Indian tenants).
  const quarter: string = (await must('settings', call('GET', '/v1/tenant/settings', { token: admin }))).body.calendar.quarter;
  const cats = Object.fromEntries(((await must('categories', call('GET', '/v1/risk-categories', { token: admin }))).body as { code: string; id: string }[]).map((c) => [c.code, c.id]));
  const approve = async (objectId: string, approver: string) => {
    const inbox = (await must('inbox', call('GET', '/v1/inbox', { token: tokens[approver] }))).body;
    const step = inbox.approvals.find((s: { objectId: string }) => s.objectId === objectId);
    if (!step) throw new Error(`no approval step for ${objectId}`);
    await must('approve', call('POST', `/v1/approvals/${step.stepId}/decision`, { token: tokens[approver], body: { decision: 'approve' } }));
  };

  const riskIds: string[] = [];
  for (const [title, unit, cat, owner, inh, res] of RISKS) {
    const r = (await must('risk', call('POST', '/v1/risks', { token: tokens[owner], body: { title, orgUnitId: units[unit], categoryId: cats[cat] ?? cats.OP_EXECUTION, ownerId: users[owner]!.id } }))).body;
    await must('submit risk', call('POST', `/v1/risks/${r.id}/submit`, { token: tokens[owner] }));
    await approve(r.id, 'riskManager');
    for (const [kind, [l, i]] of [['inherent', inh], ['residual', res]] as const) {
      const a = (await must('assessment', call('POST', `/v1/risks/${r.id}/assessments`, { token: tokens[owner], body: { kind, ratings: { likelihood: { level: l, rationale: 'Sandbox rating' }, impact: { level: i } } } }))).body;
      await must('submit assessment', call('POST', `/v1/assessments/${a.id}/submit`, { token: tokens[owner] }));
      await approve(a.id, 'riskManager');
    }
    riskIds.push(r.id);
  }

  const ctl = (await must('control', call('POST', '/v1/controls', { token: tokens.riskManager, body: { title: 'Call-back check before vendor bank detail changes', type: 'preventive', nature: 'manual', frequency: 'event', keyControl: true, ownerId: users.finOwner!.id, orgUnitId: units.FIN } }))).body;
  await must('map control', call('PUT', `/v1/risks/${riskIds[1]}/controls/${ctl.id}`, { token: tokens.riskManager, body: { designRating: 'effective', rationale: 'Second person confirms by phone' } }));
  await must('attest', call('POST', `/v1/controls/${ctl.id}/attestations`, { token: tokens.finOwner, body: { period: quarter, result: 'operating' } }));

  const kri = (await must('kri', call('POST', '/v1/indicators', { token: tokens.riskManager, body: { code: 'VENDOR_CHG_UNVERIFIED', kind: 'KRI', name: 'Vendor bank changes without call-back', riskId: riskIds[1], orgUnitId: units.FIN, unit: 'count', frequency: 'monthly', direction: 'higher_is_worse', amber: 1, red: 3, ownerId: users.finOwner!.id } }))).body;
  await must('kri value', call('POST', `/v1/indicators/${kri.id}/values`, { token: tokens.finOwner, body: { periodEnd: new Date().toISOString().slice(0, 10), value: 4 } }));

  const inc = (await must('incident', call('POST', '/v1/incidents/intake', { token: tokens.employee, body: { title: 'Phishing email led to a vendor bank detail change request', cyber: true } }))).body;
  await must('issue', call('POST', '/v1/issues', { token: tokens.riskManager, body: { title: 'Call-back check skipped for urgent requests', severity: 'high', orgUnitId: units.FIN, ownerId: users.finOwner!.id, dueDate: plusDays(45) } }));

  const period = quarter;
  const pack = (await must('board pack', call('POST', '/v1/board-packs', { token: tokens.riskManager, body: { period } }))).body;
  const p = await must('board pack read', call('GET', `/v1/board-packs/${pack.id}`, { token: tokens.riskManager }));
  const text = Object.fromEntries(['summary', 'risks', 'appetite', 'controls', 'incidents', 'issues', 'outlook'].map((k) => [k, `Sandbox commentary on ${k}.`]));
  await must('commentary', call('PATCH', `/v1/board-packs/${pack.id}/commentary`, { token: tokens.riskManager, ifMatch: p.etag, body: text }));
  await must('submit pack', call('POST', `/v1/board-packs/${pack.id}/submit`, { token: tokens.riskManager }));
  await approve(pack.id, 'cro');
  await must('release', call('POST', `/v1/board-packs/${pack.id}/release`, { token: tokens.cro }));

  return { tenantId, code, users, counts: { risks: riskIds.length, controls: 1, incidents: inc?.id ? 1 : 0, indicators: 1, boardPacks: 1 } };
}

function plusDays(n: number) {
  return new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);
}
