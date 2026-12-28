import { SignJWT } from 'jose';

/** Minimal HTTP client so the same seeder runs against a live server (fetch) or in tests (supertest). */
/** `file` sends a multipart upload: the form fields plus one file under the field name `file`. */
export type Upload = { fields: Record<string, string>; name: string; type: string; content: string };
export type Call = (
  method: 'GET' | 'POST' | 'PATCH' | 'PUT',
  path: string,
  opts?: { token?: string; platformKey?: string; body?: unknown; ifMatch?: string; file?: Upload },
) => Promise<{ status: number; body: any; etag?: string }>;

export interface SandboxResult {
  tenantId: string;
  code: string;
  users: Record<string, { id: string; idpSubject: string; email: string; role: string }>;
  counts: Record<string, number>;
  /** One-time vendor portal invite for the sandbox's sample vendor contact (sandbox only). */
  vendorInvite?: string;
  /** Code of the sandbox copy that has a configuration promotion waiting in this tenant. */
  sandboxCode?: string;
  sandboxTenantId?: string;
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
  ['tprm', 'Priya Shah (Third-party risk)', 'ROOT', 'TPRM_MANAGER'],
  ['bcm', 'Kavya Rao (Continuity)', 'ROOT', 'BCM_MANAGER'],
  ['opsHead', 'Vikram Joshi (Head of operations)', 'ROOT', 'BCM_MANAGER'],
  ['security', 'Aditya Bose (Security)', 'ROOT', 'SECURITY_ANALYST'],
  ['cae', 'Lakshmi Narayan (Chief audit executive)', 'ROOT', 'CHIEF_AUDIT_EXECUTIVE'],
  ['intAuditor', 'Rohan Mehta (Internal auditor)', 'ROOT', 'INTERNAL_AUDITOR'],
  ['policyMgr', 'Ananya Iyer (Policy manager)', 'ROOT', 'POLICY_MANAGER'],
  ['projectMgr', 'Karan Malhotra (Project manager)', 'FIN', 'PROJECT_MANAGER'],
  ['esgMgr', 'Shreya Kulkarni (ESG manager)', 'ROOT', 'ESG_MANAGER'],
  ['admin2', 'Nikhil Rao (Second administrator)', 'ROOT', 'TENANT_ADMIN'],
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
  const tokFor = (tid: string, sub: string) =>
    new SignJWT({ tid }).setProtectedHeader({ alg: 'HS256' }).setSubject(sub).setIssuer('erm-dev').setAudience(opts.audience ?? 'erm-api').setIssuedAt().setExpirationTime('8h').sign(new TextEncoder().encode(opts.devSecret));
  const tok = (sub: string) => tokFor(tenantId, sub);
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

  // Month-end snapshot as at two months ago: the register before controls, issues and losses arrive.
  await must('snapshot', call('POST', '/v1/analytics/snapshots', { token: tokens.riskManager, body: { period: monthEnd(-2) } }));

  const ctl = (await must('control', call('POST', '/v1/controls', { token: tokens.riskManager, body: { title: 'Call-back check before vendor bank detail changes', type: 'preventive', nature: 'manual', frequency: 'event', keyControl: true, ownerId: users.finOwner!.id, orgUnitId: units.FIN } }))).body;
  await must('map control', call('PUT', `/v1/risks/${riskIds[1]}/controls/${ctl.id}`, { token: tokens.riskManager, body: { designRating: 'effective', rationale: 'Second person confirms by phone' } }));
  await must('attest', call('POST', `/v1/controls/${ctl.id}/attestations`, { token: tokens.finOwner, body: { period: quarter, result: 'operating' } }));

  const kri = (await must('kri', call('POST', '/v1/indicators', { token: tokens.riskManager, body: { code: 'VENDOR_CHG_UNVERIFIED', kind: 'KRI', name: 'Vendor bank changes without call-back', riskId: riskIds[1], orgUnitId: units.FIN, unit: 'count', frequency: 'monthly', direction: 'higher_is_worse', amber: 1, red: 3, ownerId: users.finOwner!.id } }))).body;
  await must('kri value', call('POST', `/v1/indicators/${kri.id}/values`, { token: tokens.finOwner, body: { periodEnd: new Date().toISOString().slice(0, 10), value: 4 } }));

  const inc = (await must('incident', call('POST', '/v1/incidents/intake', { token: tokens.employee, body: { title: 'Phishing email led to a vendor bank detail change request', cyber: true } }))).body;
  await must('issue', call('POST', '/v1/issues', { token: tokens.riskManager, body: { title: 'Call-back check skipped for urgent requests', severity: 'high', orgUnitId: units.FIN, ownerId: users.finOwner!.id, dueDate: plusDays(45) } }));

  await must('snapshot', call('POST', '/v1/analytics/snapshots', { token: tokens.riskManager, body: { period: monthEnd(-1) } }));

  const period = quarter;
  const pack = (await must('board pack', call('POST', '/v1/board-packs', { token: tokens.riskManager, body: { period } }))).body;
  const p = await must('board pack read', call('GET', `/v1/board-packs/${pack.id}`, { token: tokens.riskManager }));
  const text = Object.fromEntries(['summary', 'risks', 'appetite', 'controls', 'incidents', 'issues', 'outlook'].map((k) => [k, `Sandbox commentary on ${k}.`]));
  await must('commentary', call('PATCH', `/v1/board-packs/${pack.id}/commentary`, { token: tokens.riskManager, ifMatch: p.etag, body: text }));
  await must('submit pack', call('POST', `/v1/board-packs/${pack.id}/submit`, { token: tokens.riskManager }));
  await approve(pack.id, 'cro');
  await must('release', call('POST', `/v1/board-packs/${pack.id}/release`, { token: tokens.cro }));

  const b6 = await seedResilience(must, call, { tokens, users, units, riskIds, code });
  await seedGovernance(must, call, { admin, tok, tokens, users, units, riskIds, controlId: ctl.id, code });
  await seedAnalytics(must, call, { tokens, users, riskIds, controlId: ctl.id, incidentId: inc.id });
  const ai = await seedAi(must, call, { admin, tokens, users, units, riskIds, controlId: ctl.id });
  const ent = await seedEnterprise(must, call, { admin, tokens, users, units, riskIds, cats, approve, tenantId, code, platformKey: opts.platformKey, tokFor });

  return { tenantId, code, users, counts: { risks: riskIds.length, controls: 1, incidents: inc?.id ? 1 : 0, indicators: 1, boardPacks: 1, vendors: 2, processes: 2, assets: 3, auditEntities: 5, engagements: 2, policies: 4, scenarios: 3, portfolios: 1, reports: 3, ...ai, ...ent.counts }, vendorInvite: b6.invite, sandboxCode: ent.sandboxCode, sandboxTenantId: ent.sandboxTenantId };
}

type Must = (label: string, p: ReturnType<Call>, ok?: number[]) => ReturnType<Call>;

/**
 * Third-party, continuity and cyber sample data (B6): vendors with services, contracts (one with
 * gaps) and a questionnaire sent to the vendor's contact; a payments process that depends on a
 * vendor, with an approved BIA and plan and an exercise that missed its recovery target; and
 * assets synced from a CMDB with scanner findings.
 */
async function seedResilience(must: Must, call: Call, c: { tokens: Record<string, string>; users: SandboxResult['users']; units: Record<string, string>; riskIds: string[]; code: string }) {
  const { tokens: t, users: u, units } = c;
  const pay = (await must('vendor', call('POST', '/v1/vendors', { token: t.tprm, body: { name: 'Paytrail Payments', legalName: 'Paytrail Payments Private Limited', website: 'https://paytrail.example', orgUnitId: units.FIN, ownerId: u.finOwner!.id, annualSpend: 18_000_000 } }))).body;
  const paySvc = (await must('service', call('POST', `/v1/vendors/${pay.id}/services`, { token: t.tprm, body: { name: 'UPI and card payment processing', dataAccess: 'personal', materialOutsourcing: true, itService: true, cloud: true, substitutability: 'hard', customerFacing: true } }))).body.serviceId;
  await must('contract', call('POST', `/v1/vendors/${pay.id}/contracts`, { token: t.tprm, body: { title: 'Payment processing services agreement', serviceIds: [paySvc], startDate: plusDays(-400), endDate: plusDays(60), renewalNoticeDays: 90, annualValue: 18_000_000, auditRights: true, regulatorAccess: true, dataLocalisation: true, breachNoticeHours: 24, slas: [{ metric: 'Monthly availability', target: '99.9%', penalty: '5% of monthly fee per 0.1% below' }] } }));
  await must('vendor risk', call('PUT', `/v1/vendors/${pay.id}/risks`, { token: t.tprm, body: { riskId: c.riskIds[0], linked: true } }));
  const invite = (await must('portal user', call('POST', `/v1/vendors/${pay.id}/portal-users`, { token: t.tprm, body: { email: `security@paytrail-${c.code}.example`, name: 'Anil Rao (Paytrail)' } }))).body.invite as string;
  const va = (await must('vendor assessment', call('POST', `/v1/vendors/${pay.id}/assessments`, { token: t.tprm, body: { questionnaireCode: 'VENDOR_SECURITY_BASELINE', dueDate: plusDays(21) } }))).body;
  await must('send assessment', call('POST', `/v1/vendor-assessments/${va.id}/send`, { token: t.tprm }));

  const nest = (await must('vendor 2', call('POST', '/v1/vendors', { token: t.tprm, body: { name: 'CloudNest Hosting', website: 'https://cloudnest.example', orgUnitId: units.IT, ownerId: u.itOwner!.id, annualSpend: 6_500_000 } }))).body;
  const nestSvc = (await must('service 2', call('POST', `/v1/vendors/${nest.id}/services`, { token: t.tprm, body: { name: 'Managed cloud hosting (Mumbai region)', dataAccess: 'sensitive_personal', materialOutsourcing: true, itService: true, cloud: true, substitutability: 'moderate' } }))).body.serviceId;
  await must('contract 2', call('POST', `/v1/vendors/${nest.id}/contracts`, { token: t.tprm, body: { title: 'Cloud hosting master agreement', serviceIds: [nestSvc], startDate: plusDays(-200), endDate: plusDays(900), auditRights: true, regulatorAccess: true, dataLocalisation: true, subcontractingNeedsApproval: true, breachNoticeHours: 6, exitPlan: 'Data returned in open formats within 30 days; parallel run with the successor for one month.', exitPlanTestedOn: plusDays(-90) } }));
  await must('signal', call('POST', '/v1/vendors/monitoring-signals', { token: t.tprm, body: { source: 'rating_feed', ratingThreshold: 600, signals: [{ externalId: `cn-${c.code}-1`, domain: 'cloudnest.example', kind: 'security_rating', score: 580, title: 'Security rating fell from 710 to 580 after exposed admin ports were found', observedAt: new Date().toISOString() }] } }));

  for (const v of [pay, nest]) {
    const r = await must('vendor read', call('GET', `/v1/vendors/${v.id}`, { token: t.tprm }));
    await must('vendor active', call('PATCH', `/v1/vendors/${v.id}`, { token: t.tprm, ifMatch: r.etag, body: { status: 'active' } }));
  }

  // Continuity: a key payments process that relies on Paytrail.
  const proc = (await must('process', call('POST', '/v1/processes', { token: t.bcm, body: { name: 'Customer payments', description: 'Collecting and settling customer payments by UPI and card.', orgUnitId: units.FIN, ownerId: u.finOwner!.id } }))).body;
  await must('dependency', call('POST', `/v1/processes/${proc.id}/dependencies`, { token: t.bcm, body: { dependsType: 'vendor_service', dependsId: paySvc, note: 'Sole payment processor' } }));
  const bia = (await must('bia', call('POST', `/v1/processes/${proc.id}/bias`, { token: t.bcm, body: {
    impacts: [{ afterHours: 4, financial: 2, regulatory: 2, customer: 3, reputation: 2 }, { afterHours: 24, financial: 4, regulatory: 3, customer: 4, reputation: 3 }, { afterHours: 72, financial: 5, regulatory: 4, customer: 5, reputation: 4 }],
    proposedRtoHours: 8, proposedRpoHours: 1, mtpdHours: 24, peakPeriods: 'Month end and festival sales', minimumStaff: 6, rationale: 'Settlement backlog and customer complaints become severe within a day.' } }))).body;
  await must('submit bia', call('POST', `/v1/bias/${bia.id}/submit`, { token: t.bcm }));
  await must('approve bia', call('POST', `/v1/bias/${bia.id}/decision`, { token: t.opsHead, body: { decision: 'approve', comment: 'Targets agreed with Finance.' } }));
  const proc2 = (await must('process 2', call('POST', '/v1/processes', { token: t.bcm, body: { name: 'Customer support contact centre', orgUnitId: units.IT, ownerId: u.itOwner!.id } }))).body;
  const plan = (await must('plan', call('POST', '/v1/continuity-plans', { token: t.bcm, body: {
    kind: 'bcp', title: 'Payments continuity plan', processIds: [proc.id], ownerId: u.finOwner!.id, orgUnitId: units.FIN,
    content: { scope: 'Collecting and settling customer payments when Paytrail or our payment systems are unavailable.', activation: 'Activate when payment success falls below 80% for 30 minutes or Paytrail declares an outage.',
      roles: [{ role: 'Plan lead', name: 'Neha Gupta', deputy: 'Kavya Rao' }, { role: 'Communications', name: 'Corporate communications on duty' }],
      steps: [{ order: 1, action: 'Confirm the outage with Paytrail and open a crisis bridge', owner: 'Plan lead', withinHours: 0.5 }, { order: 2, action: 'Switch the checkout to the standby UPI collection account', owner: 'Payments operations', withinHours: 2 }, { order: 3, action: 'Tell customers through the app banner and SMS', owner: 'Communications', withinHours: 2 }, { order: 4, action: 'Reconcile payments taken during the outage', owner: 'Finance', withinHours: 8 }],
      contacts: [{ name: 'Paytrail service desk', phone: '+91 22 0000 0000' }], workarounds: 'Standby UPI collection account; manual refunds through the bank portal.' } } }))).body;
  await must('submit plan', call('POST', `/v1/continuity-plans/${plan.id}/submit`, { token: t.bcm }));
  await must('approve plan', call('POST', `/v1/continuity-plans/${plan.id}/decision`, { token: t.opsHead, body: { decision: 'approve' } }));
  const ex = (await must('exercise', call('POST', '/v1/bcm-exercises', { token: t.bcm, body: { planId: plan.id, kind: 'simulation', scheduledFor: plusDays(-14), leadId: u.bcm!.id } }))).body;
  const exRead = await must('exercise read', call('GET', `/v1/bcm-exercises/${ex.id}`, { token: t.bcm }));
  await must('complete exercise', call('POST', `/v1/bcm-exercises/${ex.id}/complete`, { token: t.bcm, ifMatch: exRead.etag, body: { conductedOn: plusDays(-14), participants: 14, results: [{ processId: proc.id, achievedRtoHours: 11, achievedRpoHours: 0.5 }], lessons: 'Switching to the standby account needed a bank approval nobody on shift could give.', gapsFound: ['Standby account switch needs a second authoriser on every shift'] } }));
  await must('exercise 2', call('POST', '/v1/bcm-exercises', { token: t.bcm, body: { planId: plan.id, kind: 'tabletop', scheduledFor: plusDays(30), leadId: u.bcm!.id } }));

  // Cyber: a CMDB sync and a scanner import.
  await must('asset sync', call('POST', '/v1/assets/sync', { token: t.security, body: { source: 'cmdb', defaultOrgUnitId: units.IT, assets: [
    { externalId: 'APP-001', name: 'Customer portal', kind: 'application', criticality: 'critical', dataClass: 'personal', internetFacing: true, ownerEmail: u.itOwner!.email },
    { externalId: 'DB-014', name: 'Payments database', kind: 'database', criticality: 'critical', dataClass: 'sensitive_personal', ownerEmail: u.itOwner!.email },
    { externalId: 'SRV-221', name: 'Build server', kind: 'server', environment: 'development', criticality: 'low' },
  ] } }));
  const assets = (await must('assets', call('GET', '/v1/assets', { token: t.security }))).body as { id: string; externalId: string }[];
  const portal = assets.find((a) => a.externalId === 'APP-001')!;
  await must('asset link', call('PUT', `/v1/assets/${portal.id}/links`, { token: t.security, body: { objectType: 'RISK', objectId: c.riskIds[3], linked: true } }));
  await must('process asset', call('POST', `/v1/processes/${proc2.id}/dependencies`, { token: t.bcm, body: { dependsType: 'asset', dependsId: portal.id } }));
  await must('findings', call('POST', '/v1/security-findings/ingest', { token: t.security, body: { format: 'normalized', source: 'scanner', findings: [
    { externalId: `scan-${c.code}-1`, assetSource: 'cmdb', assetExternalId: 'APP-001', title: 'Remote code execution in the web framework used by the portal', cve: 'CVE-2025-29927', cvss: 9.1, knownExploited: true },
    { externalId: `scan-${c.code}-2`, assetSource: 'cmdb', assetExternalId: 'DB-014', kind: 'misconfiguration', title: 'Database audit logging is switched off', severity: 'medium' },
    { externalId: `scan-${c.code}-3`, assetSource: 'cmdb', assetExternalId: 'SRV-221', title: 'Outdated OpenSSH version', cvss: 5.3 },
  ] } }));
  return { invite };
}

/**
 * Internal audit and policy sample data (B7): a ranked audit universe, next year's plan approved by
 * an audit committee member, an engagement in fieldwork with one workpaper signed off, one sent back
 * with a review note and a finding waiting for Finance's response, time-boxed access for an external
 * auditor, and policies in force, in review and in draft with an open attestation campaign.
 */
async function seedGovernance(
  must: Must,
  call: Call,
  c: { admin: string; tok: (sub: string) => Promise<string>; tokens: Record<string, string>; users: SandboxResult['users']; units: Record<string, string>; riskIds: string[]; controlId: string; code: string },
) {
  const { tokens: t, users: u, units } = c;
  // The audit committee approves the plan; a chair records it, never the person who prepared it.
  const role = (await must('committee role', call('POST', '/v1/roles', { token: c.admin, body: { code: 'AUDIT_COMMITTEE', name: 'Audit committee', permissions: [{ object: 'AUDIT', activity: 'DISPLAY' }, { object: 'AUDIT', activity: 'APPROVE' }, { object: 'ORG_UNIT', activity: 'DISPLAY' }] } }))).body;
  for (const [key, name, unit, roleId] of [
    ['auditChair', 'Sunil Rao (Audit committee chair)', 'ROOT', role.id],
    ['extAuditor', 'Deepa Menon (Statutory auditor, external)', 'FIN', null],
  ] as const) {
    const sub = `${key}@${c.code}`;
    const email = `${key}@${c.code}.example`;
    const user = (await must(`user ${key}`, call('POST', '/v1/users', { token: c.admin, body: { idpSubject: sub, email, name, orgUnitId: units[unit] } }))).body;
    if (roleId) await must(`assign ${key}`, call('POST', '/v1/role-assignments', { token: c.admin, body: { userId: user.id, roleId, scopeOrgId: units[unit], includeChildren: true } }));
    u[key] = { id: user.id, idpSubject: sub, email, role: roleId ? 'AUDIT_COMMITTEE' : 'NONE' };
    t[key] = await c.tok(sub);
  }

  // Audit universe.
  const ent = async (body: Record<string, unknown>, links: [string, string][]) => {
    const e = (await must('audit entity', call('POST', '/v1/audit-universe', { token: t.cae, body }))).body;
    for (const [objectType, objectId] of links) await must('entity link', call('PUT', `/v1/audit-universe/${e.id}/links`, { token: t.cae, body: { objectType, objectId } }));
    return e as { id: string };
  };
  const vendorPay = await ent({ name: 'Vendor payments', kind: 'process', description: 'Vendor master changes, payment runs and bank detail verification.', orgUnitId: units.FIN, auditeeId: u.finOwner!.id, inherentRisk: 5, controlEnvironment: 2, regulatory: true, frequencyMonths: 24 }, [['RISK', c.riskIds[1]!], ['CONTROL', c.controlId]]);
  await ent({ name: 'Privileged access management', kind: 'application', orgUnitId: units.IT, auditeeId: u.itOwner!.id, inherentRisk: 4, controlEnvironment: 3, frequencyMonths: 24, lastAuditedOn: plusDays(-900), lastOpinion: 'needs_improvement' }, [['RISK', c.riskIds[4]!]]);
  await ent({ name: 'Customer data protection', kind: 'business_unit', orgUnitId: units.IT, auditeeId: u.itOwner!.id, inherentRisk: 4, controlEnvironment: 3, regulatory: true, frequencyMonths: 24 }, [['RISK', c.riskIds[5]!]]);
  await ent({ name: 'Financial close and reporting', kind: 'process', orgUnitId: units.FIN, auditeeId: u.finOwner!.id, inherentRisk: 4, controlEnvironment: 4, regulatory: true, frequencyMonths: 12, lastAuditedOn: plusDays(-420), lastOpinion: 'satisfactory' }, [['RISK', c.riskIds[2]!]]);
  await ent({ name: 'Travel and expenses', kind: 'process', orgUnitId: units.FIN, auditeeId: u.finOwner!.id, inherentRisk: 2, controlEnvironment: 4, frequencyMonths: 48, lastAuditedOn: plusDays(-300), lastOpinion: 'satisfactory' }, []);

  // Next financial year's plan, proposed from the ranking, approved by the committee chair.
  const year = new Date().getUTCFullYear() + (new Date().getUTCMonth() >= 3 ? 1 : 0);
  const plan = (await must('audit plan', call('POST', '/v1/audit-plans', { token: t.cae, body: { periodLabel: `FY ${year}-${String(year + 1).slice(2)}`, periodStart: `${year}-04-01`, periodEnd: `${year + 1}-03-31`, capacityDays: 70, notes: 'Three auditors; one quarter held back for regulatory and special reviews.' } }))).body;
  await must('submit plan', call('POST', `/v1/audit-plans/${plan.id}/submit`, { token: t.cae }));
  await must('approve plan', call('POST', `/v1/audit-plans/${plan.id}/decision`, { token: t.auditChair, body: { decision: 'approve', comment: 'Approved at the audit committee meeting.' } }));

  const eng = (await must('engagement', call('POST', '/v1/audit-engagements', { token: t.cae, body: {
    title: 'Vendor payment controls', kind: 'assurance', entityId: vendorPay.id, planId: plan.id,
    scope: 'Changes to vendor bank details and the payment runs that follow them, for the last two quarters.',
    objectives: 'Confirm that bank detail changes are verified independently before any payment is made to the new account.',
    plannedStart: plusDays(-10), plannedEnd: plusDays(25), leadId: u.intAuditor!.id, reviewerId: u.cae!.id,
  } }))).body;
  await must('fieldwork', call('POST', `/v1/audit-engagements/${eng.id}/status`, { token: t.intAuditor, body: { status: 'fieldwork' } }));
  const wp = async (ref: string, title: string, procedure: string, work: Record<string, unknown>) => {
    const w = (await must('workpaper', call('POST', `/v1/audit-engagements/${eng.id}/workpapers`, { token: t.intAuditor, body: { ref, title, procedure, controlId: c.controlId } }))).body;
    const r = await must('workpaper read', call('GET', `/v1/audit-workpapers/${w.id}`, { token: t.intAuditor }));
    await must('workpaper results', call('PATCH', `/v1/audit-workpapers/${w.id}`, { token: t.intAuditor, ifMatch: r.etag, body: work }));
    await must('prepare', call('POST', `/v1/audit-workpapers/${w.id}/prepare`, { token: t.intAuditor }));
    return w.id as string;
  };
  const wp1 = await wp('WP-01', 'Walkthrough of the call-back check', 'Walk one bank detail change through from request to payment and note who does what.', { sampleSize: 1, exceptions: 0, results: 'The design matches the control description: a second person calls the vendor on the number already on file.', conclusion: 'effective' });
  await must('sign off', call('POST', `/v1/audit-workpapers/${wp1}/sign-off`, { token: t.cae }));
  const wp2 = await wp('WP-02', 'Sample test of bank detail changes', 'Select 40 changes from the last two quarters and check each has a recorded call-back before the first payment.', { sampleSize: 40, exceptions: 3, results: 'Three of 40 changes were marked urgent and paid the same day with no call-back recorded.', conclusion: 'exception' });
  await must('review note', call('POST', `/v1/audit-workpapers/${wp2}/review-notes`, { token: t.cae, body: { note: 'Attach the three change requests and the payment run reports, and say who approved each urgent payment.' } }));
  const finding = (await must('audit finding', call('POST', `/v1/audit-engagements/${eng.id}/findings`, { token: t.intAuditor, body: {
    title: 'Urgent bank detail changes are paid without a call-back', rating: 'high', workpaperIds: [wp2],
    condition: 'Three of 40 bank detail changes were paid the same day with no call-back recorded.',
    criteria: 'The vendor master procedure requires an independent call-back before the first payment to changed bank details.',
    cause: 'Urgent requests skip the queue and the payment run does not check for a recorded call-back.',
    effect: 'A fraudulent change request could divert a payment before anyone notices.',
    recommendation: 'Block payment to changed bank details until a call-back is recorded, including for urgent requests.',
  } }))).body;
  await must('request response', call('POST', `/v1/audit-findings/${finding.id}/request-response`, { token: t.intAuditor, body: { respondInDays: 14 } }));
  const plannedItems = (await must('plan read', call('GET', `/v1/audit-plans/${plan.id}`, { token: t.cae }))).body.items as { entityId: string; name: string }[];
  const next = plannedItems.find((i) => i.entityId !== vendorPay.id);
  if (next) {
    await must('engagement 2', call('POST', '/v1/audit-engagements', { token: t.cae, body: {
      title: `${next.name} review`, kind: 'assurance', entityId: next.entityId, planId: plan.id,
      scope: 'Design and operation of the key controls over the last twelve months.', objectives: 'Give an opinion on whether the key controls work as described.',
      plannedStart: plusDays(40), plannedEnd: plusDays(70), leadId: u.intAuditor!.id, reviewerId: u.cae!.id,
    } }));
  }
  // The statutory auditor gets 60 days of read access to Finance for this engagement; what they open is logged.
  await must('access grant', call('POST', '/v1/audit-access-grants', { token: t.cae, body: { userId: u.extAuditor!.id, roleCode: 'AUDITOR', orgUnitId: units.FIN, validTo: plusDays(60), reason: 'Statutory audit fieldwork on vendor payments, shared with the internal audit engagement.', engagementId: eng.id } }));
  await call('GET', '/v1/risks', { token: t.extAuditor });
  await call('GET', `/v1/controls/${c.controlId}`, { token: t.extAuditor });

  // Policies: in force, in review and in draft. Texts are written for the sandbox.
  const policy = async (body: Record<string, unknown>, publish: boolean) => {
    const p = (await must('policy', call('POST', '/v1/policies', { token: t.policyMgr, body: { orgUnitId: units.ROOT, reviewMonths: 12, ...body } }))).body;
    if (publish) {
      await must('submit policy', call('POST', `/v1/policy-versions/${p.versions[0].id}/submit`, { token: t.policyMgr }));
      await must('approve policy', call('POST', `/v1/policy-versions/${p.versions[0].id}/decision`, { token: t.compliance, body: { decision: 'approve', note: 'Reviewed against our obligations.' } }));
    }
    return p.id as string;
  };
  const infosec = await policy({ title: 'Information security policy', category: 'information_security', ownerId: u.itOwner!.id, content: SANDBOX_POLICY.infosec }, true);
  const payments = await policy({ title: 'Vendor payment controls policy', category: 'finance', ownerId: u.finOwner!.id, content: SANDBOX_POLICY.payments }, true);
  const conduct = await policy({ title: 'Acceptable use of technology', category: 'conduct', ownerId: u.policyMgr!.id, content: SANDBOX_POLICY.conduct }, true);
  await policy({ title: 'Data privacy policy', category: 'privacy', ownerId: u.itOwner!.id, content: SANDBOX_POLICY.privacy }, false);
  await must('map control', call('PUT', `/v1/policies/${payments}/mappings`, { token: t.policyMgr, body: { objectType: 'CONTROL', objectId: c.controlId } }));
  await must('map risk', call('PUT', `/v1/policies/${payments}/mappings`, { token: t.policyMgr, body: { objectType: 'RISK', objectId: c.riskIds[1] } }));
  await must('map risk 2', call('PUT', `/v1/policies/${infosec}/mappings`, { token: t.policyMgr, body: { objectType: 'RISK', objectId: c.riskIds[4] } }));
  const frameworks = (await must('frameworks', call('GET', '/v1/frameworks', { token: t.policyMgr }))).body as { id: string; code: string }[];
  const fw = frameworks.find((f) => /DPDP/i.test(f.code)) ?? frameworks[0];
  if (fw) {
    const reqs = (await must('requirements', call('GET', `/v1/frameworks/${fw.id}/requirements`, { token: t.policyMgr }))).body as { id: string; parentId: string | null }[];
    const parents = new Set(reqs.map((r) => r.parentId));
    for (const r of reqs.filter((x) => !parents.has(x.id)).slice(0, 2)) await must('map requirement', call('PUT', `/v1/policies/${infosec}/mappings`, { token: t.policyMgr, body: { objectType: 'REQUIREMENT', objectId: r.id } }));
  }
  await must('policy v2', call('POST', `/v1/policies/${payments}/versions`, { token: t.policyMgr, body: { content: `${SANDBOX_POLICY.payments}\n\nUrgent requests: no payment is made to changed bank details until the call-back is recorded, however urgent the request.`, changeSummary: 'Closes the urgent-request gap found by internal audit.', changeKind: 'material' } }).then(async (r) => {
    await must('submit v2', call('POST', `/v1/policy-versions/${r.body.id}/submit`, { token: t.policyMgr }));
    return r;
  }));
  await must('policy review', call('POST', `/v1/policies/${conduct}/reviews`, { token: t.policyMgr, body: { outcome: 'no_change', note: 'Checked against current tools and remote working; still accurate.' } }));
  const camp = (await must('campaign', call('POST', '/v1/attestation-campaigns', { token: t.policyMgr, body: { title: 'Annual policy confirmation', policyIds: [infosec, conduct], audience: { orgUnits: [{ orgUnitId: units.ROOT, includeChildren: true }], roleCodes: [] }, dueDate: plusDays(30) } }))).body;
  await must('launch', call('POST', `/v1/attestation-campaigns/${camp.id}/launch`, { token: t.policyMgr }));
  for (const [who, decision] of [['finOwner', 'attest'], ['tester', 'attest'], ['itOwner', 'decline']] as const) {
    const mine = (await must('my attestations', call('GET', '/v1/me/attestations', { token: t[who] }))).body as { campaignId: string; policies: { contentSha256: string }[] }[];
    const a = mine.find((m) => m.campaignId === camp.id)!;
    await must('attest', call('POST', `/v1/me/attestations/${camp.id}`, { token: t[who], body: decision === 'attest' ? { decision, contentHashes: a.policies.map((x) => x.contentSha256) } : { decision, comment: 'The privileged access section does not match how the on-call team works; I have asked IT to review it.', contentHashes: [] } }));
  }
}

/**
 * Quantification, risk graph and analytics sample data (B8): relations between risks, a bow-tie
 * for payment fraud with one barrier and two gaps, three loss scenarios (two approved by the CRO,
 * one waiting), a portfolio with stated correlations, a booked loss to back-test against, saved
 * reports, and today's snapshot (earlier month ends are taken while the rest of the data is built).
 */
async function seedAnalytics(must: Must, call: Call, c: { tokens: Record<string, string>; users: SandboxResult['users']; riskIds: string[]; controlId: string; incidentId: string }) {
  const { tokens: t, users: u, riskIds: r } = c;
  const [supplier, fraud, close, ransomware, access, exposure] = r as [string, string, string, string, string, string];
  for (const [fromRiskId, toRiskId, kind, strength, note] of [
    [access, ransomware, 'causes', 'strong', 'Unreviewed admin accounts are the usual way in for ransomware operators.'],
    [ransomware, exposure, 'causes', 'moderate', 'Ransomware groups copy data before encrypting it.'],
    [ransomware, close, 'causes', 'weak', 'Encrypted finance systems would delay the close.'],
    [supplier, fraud, 'correlates', 'moderate', 'Suppliers in distress are more often impersonated.'],
  ] as const) await must('relation', call('PUT', '/v1/risk-relations', { token: t.riskManager, body: { fromRiskId, toRiskId, kind, strength, note } }));

  for (const [side, title, controlIds, sortOrder] of [
    ['cause', 'Fake bank detail change request by email', [c.controlId], 1],
    ['cause', 'Vendor mailbox taken over by an attacker', [], 2],
    ['consequence', 'Payment sent to an account the fraudster controls', [], 1],
  ] as const) await must('bowtie', call('POST', `/v1/risks/${fraud}/bowtie/items`, { token: t.riskManager, body: { side, title, controlIds, sortOrder } }));

  const scenario = async (riskId: string, body: Record<string, unknown>, approve: boolean, seed: number) => {
    const s = (await must('scenario', call('POST', '/v1/quant/scenarios', { token: t.riskManager, body: { riskId, kind: 'residual', currency: 'INR', ownerId: u.riskManager!.id, ...body } }))).body;
    await must('run', call('POST', `/v1/quant/scenarios/${s.id}/runs`, { token: t.riskManager, body: { iterations: 20000, seed } }));
    if (approve) await must('approve scenario', call('POST', `/v1/quant/scenarios/${s.id}/approve`, { token: t.cro }));
    return s.id as string;
  };
  const s1 = await scenario(fraud, {
    name: 'Payment diverted through a false bank detail change',
    frequency: { min: 0.2, mostLikely: 0.5, max: 2 },
    magnitude: { distribution: 'lognormal', p05: 500000, p95: 20000000 },
    rationale: 'Two attempts a year reach the payments team; most are caught. Sizes from our own vendor payment runs and peer losses reported in the press.',
    dataSources: 'Payment run sizes FY 2025-26; incident log since 2022.',
  }, true, 42);
  const s2 = await scenario(ransomware, {
    name: 'Ransomware takes core systems down for days',
    frequency: { min: 0.05, mostLikely: 0.2, max: 0.6 },
    magnitude: { distribution: 'lognormal', p05: 10000000, p95: 250000000, cap: 500000000 },
    rationale: 'Industry rates for a firm of our size, reduced for our backups. Costs cover recovery, lost business and regulatory response; capped at the cyber insurance limit plus deductible.',
    dataSources: 'Insurer workshop, December 2026; CERT-In advisories.',
  }, false, 43);
  const s3 = await scenario(exposure, {
    name: 'Customer data exposed from cloud storage',
    frequency: { min: 0.1, mostLikely: 0.3, max: 1 },
    magnitude: { distribution: 'pert', min: 1000000, mostLikely: 5000000, max: 50000000 },
    rationale: 'Cloud misconfiguration findings each quarter; most are fixed before data is exposed. Costs are notification, response and penalties under the DPDP Act.',
  }, true, 44);
  const portfolio = (await must('portfolio', call('POST', '/v1/quant/portfolios', { token: t.riskManager, body: {
    name: 'Cyber and fraud losses',
    scenarioIds: [s1, s2, s3],
    correlations: [
      { a: s2, b: s3, rho: 0.6, rationale: 'Ransomware attacks usually steal data too.' },
      { a: s1, b: s2, rho: 0.1, rationale: 'Both often start with a phishing email.' },
    ],
  } }))).body;
  await must('portfolio run', call('POST', `/v1/quant/portfolios/${portfolio.id}/runs`, { token: t.riskManager, body: { iterations: 20000, seed: 7 } }));

  // The phishing incident realised the payment fraud risk: one booked loss to back-test against.
  await must('incident link', call('POST', `/v1/incidents/${c.incidentId}/links`, { token: t.riskManager, body: { linkedType: 'risk', linkedId: fraud, role: 'realised' } }));
  await must('loss', call('POST', `/v1/incidents/${c.incidentId}/losses`, { token: t.riskManager, body: { entryType: 'gross_loss', amount: 1800000, currency: 'INR', bookedOn: plusDays(-1), note: 'Payment to the changed account before the call-back was made.' } }));

  for (const [name, description, shared, definition] of [
    ['Open issues by severity', 'Everything not yet closed, counted by severity.', true, { dataset: 'issues', groupBy: ['severity'], measures: [{ fn: 'count' }], filters: [{ field: 'status', op: 'ne', value: 'closed' }] }],
    ['Highest residual risks', 'Risks with a residual score of 12 or more, worst first.', true, { dataset: 'risks', columns: ['risk_no', 'title', 'org_unit', 'owner', 'residual_score', 'residual_band', 'controls'], filters: [{ field: 'residual_score', op: 'gte', value: 12 }], orderBy: [{ field: 'residual_score', dir: 'desc' }] }],
    ['Risks per unit and band', 'For my own planning.', false, { dataset: 'risks', groupBy: ['org_unit', 'residual_band'], measures: [{ fn: 'count' }, { fn: 'avg', field: 'residual_score' }] }],
  ] as const) await must('report', call('POST', '/v1/analytics/reports', { token: t.riskManager, body: { name, description, shared, definition } }));
  await must('snapshot', call('POST', '/v1/analytics/snapshots', { token: t.riskManager, body: { period: monthEnd(0) } }));
}

/** The last day of the month `offset` months from now; 0 is today (the current month so far). */
function monthEnd(offset: number) {
  if (offset === 0) return new Date().toISOString().slice(0, 10);
  const d = new Date();
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + offset + 1, 0)).toISOString().slice(0, 10);
}

/** Short policy texts written for the sandbox (not copied from any standard or regulator). */
const SANDBOX_POLICY = {
  infosec: 'Purpose. This policy sets how we protect the information we hold and the systems that process it.\n\nScope. It applies to all employees, contractors and vendors who use our systems or handle our information.\n\nAccess. Access is given on the basis of need and removed when it is no longer needed. Privileged access is reviewed every quarter by the system owner.\n\nIncidents. Anyone who suspects a security incident reports it at once through the incident form or to the security team.',
  payments: 'Purpose. This policy prevents payments being diverted through false changes to vendor details.\n\nChanges to bank details. Every change is verified by a call-back to a phone number already on file, made by someone other than the person who entered the change.\n\nPayment runs. A payment run excludes vendors whose bank details changed since the last run until the call-back is recorded.',
  conduct: 'Purpose. This policy explains how company laptops, phones, email and collaboration tools may be used.\n\nPersonal use. Limited personal use is allowed if it does not interfere with work or put our information at risk.\n\nNot allowed. Installing unapproved software, sharing passwords, and moving company information to personal accounts.',
  privacy: 'Purpose. This policy sets how we collect, use, keep and delete personal data, in line with the Digital Personal Data Protection Act.\n\nNotice and consent. We tell people what we collect and why before we collect it.\n\nRetention. Personal data is deleted when the purpose ends, unless a law requires us to keep it.',
};

function plusDays(n: number) {
  return new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);
}

/**
 * AI assistance, regulatory change, emerging risk and AI governance (B9). AI suggestions are made
 * only when the API runs with a model (the local stub in development and the UI suite); everything
 * else is seeded either way. The regulatory items are sandbox samples written for testing, not
 * texts issued by any regulator, and say so.
 */
async function seedAi(
  must: Must,
  call: Call,
  c: { admin: string; tokens: Record<string, string>; users: SandboxResult['users']; units: Record<string, string>; riskIds: string[]; controlId: string },
): Promise<Record<string, number>> {
  const { tokens: t, users: u, units } = c;
  const [supplier, fraud] = c.riskIds as [string, string];
  const on = (await must('ai settings', call('PUT', '/v1/ai/settings', { token: c.admin, body: { enabled: true, monthlyTokenLimit: 2_000_000 } }))).body;
  const ai = !!on.platform?.provider;

  // Regulatory change: map the call-back control to a requirement so an impact reaches its owner.
  const frameworks = (await must('frameworks', call('GET', '/v1/frameworks', { token: t.compliance }))).body as { id: string; code: string }[];
  const fw = frameworks.find((f) => f.code === 'IN_RBI_CYBER_2026') ?? frameworks[0]!;
  const reqs = (await must('requirements', call('GET', `/v1/frameworks/${fw.id}/requirements`, { token: t.compliance }))).body as { id: string; parentId: string | null }[];
  const parents = new Set(reqs.map((r) => r.parentId).filter(Boolean));
  const leaf = reqs.find((r) => !parents.has(r.id))!;
  await must('map control', call('PUT', `/v1/controls/${c.controlId}/requirements/${leaf.id}`, { token: t.compliance, body: {} }));
  const feeds = (await must('feeds', call('GET', '/v1/reg-feeds', { token: t.compliance }))).body as { id: string; regulator: string; kind: string }[];
  const manual = (reg: string) => feeds.find((f) => f.regulator === reg && f.kind === 'manual')!.id;
  const note = 'Sandbox sample written for testing; not issued by any regulator.';
  await must('intake', call('POST', '/v1/reg-changes/intake', { token: t.compliance, body: { feedId: manual('CERT-In'), items: [
    { title: 'Sample advisory: report cyber incidents faster and review privileged access', text: `${note} Regulated entities shall report cyber security incidents within 6 hours of detection. Access to payment and vendor master systems shall be reviewed every quarter. Effective 2027-04-01.` },
    { title: 'Sample advisory: patch internet-facing VPN appliances', text: `${note} Organisations must patch internet-facing VPN appliances within 14 days of a vendor fix and keep logs for 180 days.` },
  ] } }));
  await must('intake', call('POST', '/v1/reg-changes/intake', { token: t.compliance, body: { feedId: manual('MeitY'), items: [{ title: 'Sample notice: consent records for personal data', text: `${note} Data fiduciaries shall keep a record of each consent and its withdrawal.` }] } }));
  const changes = (await must('changes', call('GET', '/v1/reg-changes', { token: t.compliance }))).body as { id: string; title: string }[];
  const byTitle = (s: string) => changes.find((x) => x.title.includes(s))!.id;
  const [incidents, vpn] = [byTitle('report cyber incidents'), byTitle('VPN')];
  for (const id of [incidents, vpn]) {
    await must('assign', call('POST', `/v1/reg-changes/${id}/assign`, { token: t.compliance, body: { reviewerId: u.compliance!.id } }));
    if (ai) await must('analyse', call('POST', `/v1/reg-changes/${id}/analyse`, { token: t.compliance }));
  }
  if (ai) {
    const sug = (await must('summary', call('GET', `/v1/ai/suggestions?targetId=${incidents}&status=pending`, { token: t.compliance }))).body as { id: string; kind: string }[];
    for (const s of sug.filter((x) => x.kind === 'reg_summary')) await must('accept summary', call('POST', `/v1/ai/suggestions/${s.id}/decision`, { token: t.compliance, body: { decision: 'accept' } }));
  }
  await must('impact', call('PUT', `/v1/reg-changes/${incidents}/impacts`, { token: t.compliance, body: { requirementId: leaf.id, note: 'Quarterly review of access to vendor master data.' } }));
  const ch = await must('change', call('GET', `/v1/reg-changes/${incidents}`, { token: t.compliance }));
  await must('decide', call('POST', `/v1/reg-changes/${incidents}/decision`, { token: t.compliance, ifMatch: ch.etag, body: { decision: 'impact', note: 'Changes how often we review access to vendor master data.', dueInDays: 45 } }));

  // Emerging risks and external signals.
  const day = (n: number) => new Date(Date.now() + n * 864e5);
  const watch = async (body: Record<string, unknown>) => (await must('emerging', call('POST', '/v1/emerging-risks', { token: t.riskManager, body: { ownerId: u.riskManager!.id, ...body } }))).body.id as string;
  const deepfake = await watch({ title: 'Deepfake voice fraud against treasury', description: 'Attackers clone executive voices to authorise urgent payments.', horizon: '0-1y', velocity: 'fast', potentialImpact: 4, reviewOn: day(60).toISOString().slice(0, 10) });
  await watch({ title: 'Quantum computers break today’s encryption', description: 'Data captured now could be read once large quantum computers exist.', horizon: '5y+', velocity: 'slow', potentialImpact: 5, reviewOn: day(180).toISOString().slice(0, 10) });
  await watch({ title: 'Heat waves overload the Mumbai data centre', description: 'Longer, hotter summers push cooling past its design limits.', horizon: '1-3y', velocity: 'medium', potentialImpact: 3, reviewOn: day(-5).toISOString().slice(0, 10) });
  const sig = (i: number, days: number, title: string) => ({ externalId: `sandbox-${i}`, title, publishedAt: day(-days).toISOString(), body: `${title}. Sandbox sample signal.` });
  await must('signals', call('POST', '/v1/signals', { token: t.riskManager, body: { source: 'news', signals: [
    sig(1, 4, 'Deepfake voice fraud against treasury teams reported at two banks'),
    sig(2, 18, 'Deepfake voice fraud against treasury approvals grows, insurers warn'),
    sig(3, 45, 'Deepfake voice fraud against treasury: first case in India'),
    sig(4, 9, 'Heat wave warning for Mumbai extended by a week'),
  ] } }));
  const pending = ai ? ((await must('tag suggestions', call('GET', '/v1/ai/suggestions?kind=signal_tags&status=pending', { token: t.riskManager }))).body as { id: string; payload: { emergingRiskId?: string } }[]) : [];
  for (const s of pending.filter((x) => x.payload.emergingRiskId === deepfake).slice(0, 2)) await must('accept tags', call('POST', `/v1/ai/suggestions/${s.id}/decision`, { token: t.riskManager, body: { decision: 'accept' } }));

  // AI systems: a high-tier credit model with an assessment waiting for the CRO, and a vendor chatbot.
  const credit = (await must('ai system', call('POST', '/v1/ai-systems', { token: t.riskManager, body: {
    name: 'Retail credit scoring model', purpose: 'Scores retail loan applications for credit approval.', ownerId: u.riskManager!.id, orgUnitId: units.FIN ?? units.ROOT,
    deployment: 'built_in_house', lifecycle: 'production', dataCategories: ['financial'], personalData: true, automatedDecisions: true, affects: ['applicants'],
  } }))).body;
  await must('ai system', call('POST', '/v1/ai-systems', { token: t.riskManager, body: {
    name: 'Customer service chatbot', purpose: 'Answers account questions on the website and hands over to staff.', ownerId: u.riskManager!.id, orgUnitId: units.ROOT,
    provider: 'Vendor product', deployment: 'vendor_product', lifecycle: 'pilot', dataCategories: ['contact'], personalData: true, affects: ['customers'],
  } }));
  const items = (await must('items', call('GET', '/v1/ai-systems/assessment-items', { token: t.riskManager }))).body as { id: string }[];
  const a = (await must('assessment', call('POST', `/v1/ai-systems/${credit.id}/assessments`, { token: t.riskManager }))).body;
  const answers = Object.fromEntries(items.map((i, n) => [i.id, { status: n % 5 === 0 ? 'partial' : n === 7 ? 'not_implemented' : 'implemented', evidence: 'Model risk policy v3; validation report 2026' }]));
  await must('answers', call('PUT', `/v1/ai-assessments/${a.id}/answers`, { token: t.riskManager, ifMatch: `"${a.rowVersion}"`, body: { answers } }));
  await must('submit', call('POST', `/v1/ai-assessments/${a.id}/submit`, { token: t.riskManager }));

  // Suggestions waiting for a decision, and an evaluation of the configured model.
  if (ai) {
    await must('category', call('POST', '/v1/ai/suggest/risk-category', { token: t.riskManager, body: { riskId: fraud } }));
    await must('duplicates', call('POST', '/v1/ai/suggest/duplicate-risks', { token: t.riskManager, body: { riskId: supplier } }));
    await must('requirements', call('POST', '/v1/ai/suggest/control-requirements', { token: t.compliance, body: { controlId: c.controlId, frameworkId: fw.id } }));
    await must('narrative', call('POST', '/v1/ai/suggest/narrative', { token: t.cro, body: { kind: 'risk_profile_summary' } }));
    const doc = (await must('document', call('POST', '/v1/documents', { token: t.finOwner, file: {
      fields: { objectType: 'CONTROL', objectId: c.controlId, title: 'Vendor bank change call-back log, Q3' },
      name: 'callback-log-q3.txt', type: 'text/plain',
      content: 'Vendor bank detail change call-back log.\nPeriod covered: 1 October 2026 to 31 December 2026.\nChange requests received: 14.\nCall-backs completed before payment: 13.\nOne request was rejected as fraudulent after the call-back.\nReviewed by the Head of Finance Operations.',
    } }))).body;
    await must('extraction', call('POST', '/v1/ai/suggest/evidence-extraction', { token: t.finOwner, body: { documentId: doc.id, fields: [
      { name: 'period', description: 'the period the log covers' },
      { name: 'requests', description: 'how many change requests were received' },
      { name: 'callbacks', description: 'how many call-backs were completed before payment' },
      { name: 'reviewer', description: 'who reviewed the log' },
    ] } }));
    await must('evaluation', call('POST', '/v1/ai/evaluations', { token: c.admin }));
  }
  return { regChanges: 3, emergingRisks: 3, aiSystems: 3, aiSuggestions: ai ? 6 : 0 };
}

/**
 * Project, ESG and enterprise sample data (B10): a program of three projects with risk registers,
 * one risk escalated at the threshold and waiting for the risk team, one escalation already linked,
 * and a vendor risk that recurs across all three projects; two ESG reporting years, the earlier one
 * approved and locked, the current one part way through collection and review with a restatement and
 * a rejected figure; two climate risks; a customer key registered and verified, waiting for a second
 * administrator; and a sandbox copy whose configuration promotion waits in this tenant.
 */
async function seedEnterprise(
  must: Must,
  call: Call,
  c: {
    admin: string;
    tokens: Record<string, string>;
    users: SandboxResult['users'];
    units: Record<string, string>;
    riskIds: string[];
    cats: Record<string, string>;
    approve: (objectId: string, approver: string) => Promise<void>;
    tenantId: string;
    code: string;
    platformKey: string;
    tokFor: (tid: string, sub: string) => Promise<string>;
  },
) {
  const t = c.tokens;
  const u = (k: string) => c.users[k]!.id;
  // Projects (PRJ-01, PRJ-02)
  const program = (await must('program', call('POST', '/v1/programs', { token: t.projectMgr, body: { name: 'Finance systems renewal', description: 'Replaces the ledger, treasury and supplier systems by mid-2027.', orgUnitId: c.units.FIN, managerId: u('projectMgr') } }))).body;
  const projects: string[] = [];
  for (const [name, phase, budget] of [
    ['ERP migration', 'execution', 45_000_000],
    ['Treasury platform rollout', 'planning', 18_000_000],
    ['Supplier portal rebuild', 'initiation', 9_500_000],
  ] as const) {
    projects.push((await must(`project ${name}`, call('POST', '/v1/projects', { token: t.projectMgr, body: { name, programId: program.id, orgUnitId: c.units.FIN, managerId: u('projectMgr'), sponsorId: u('cro'), memberIds: [u('finOwner')], phase, budget, startDate: '2026-07-01', endDate: '2027-06-30' } }))).body.id);
  }
  const prisk = async (p: number, title: string, owner: string, l: number, i: number, cat: string, extra: Record<string, unknown> = {}) =>
    (await must(`project risk ${title}`, call('POST', `/v1/projects/${projects[p]}/risks`, { token: t[owner], body: { title, ownerId: u(owner), likelihood: l, impact: i, categoryId: c.cats[cat], ...extra } }))).body;
  const ledger = await prisk(0, 'Legacy ledger balances fail reconciliation', 'finOwner', 3, 4, 'TECHNOLOGY', { cause: 'Chart of accounts mapping is incomplete', consequence: 'Cut-over is delayed and the close slips', response: 'reduce', responsePlan: 'Three trial migrations with sign-off on each reconciliation' });
  await prisk(0, 'Cut-over weekend overruns', 'projectMgr', 2, 3, 'OP_EXECUTION', { response: 'reduce' });
  await prisk(1, 'Bank connectivity testing slips', 'projectMgr', 3, 3, 'TECHNOLOGY');
  const portal = await prisk(2, 'Supplier portal shows bank details to the wrong supplier', 'projectMgr', 2, 5, 'OP_EXTERNAL_FRAUD');
  // The same partner exposure in every project: systemic for the program, not yet escalated.
  for (const p of [0, 1, 2]) await prisk(p, 'Implementation partner staff leave mid-project', 'projectMgr', 3, 4, 'THIRD_PARTY', { response: 'transfer' });
  // Raising the ledger risk to 16 passes the threshold of 15: an escalation waits for the risk team.
  const raised = (await must('raise risk', call('PATCH', `/v1/project-risks/${ledger.id}`, { token: t.finOwner, ifMatch: `"${ledger.version}"`, body: { likelihood: 4 } }))).body;
  if (!raised.escalatedNow) throw new Error('ledger risk did not escalate');
  // An earlier escalation, linked to the enterprise payment fraud risk.
  const manual = (await must('escalate', call('POST', '/v1/project-escalations', { token: t.projectMgr, body: { projectRiskIds: [portal.id], reason: 'Wrong bank details on the portal would feed straight into vendor payments' } }))).body;
  await must('link escalation', call('POST', `/v1/project-escalations/${manual.id}/decision`, { token: t.riskManager, body: { decision: 'link', enterpriseRiskId: c.riskIds[1], comment: 'Covered by the payment fraud risk; its controls apply' } }));

  // ESG (ESG-01, ESG-02)
  const period = async (code: string, startsOn: string, endsOn: string, dueOn: string) => (await must(`esg period ${code}`, call('POST', '/v1/esg/periods', { token: t.esgMgr, body: { code, startsOn, endsOn, dueOn } }))).body.id as string;
  const fy26 = await period('FY2025-26', '2025-04-01', '2026-03-31', '2026-05-15');
  const fy27 = await period('FY2026-27', '2026-04-01', '2027-03-31', '2027-05-15');
  const plan: [owner: string, unit: string, values: Record<string, [number, number]>][] = [
    ['finOwner', 'FIN', { SCOPE1_EMISSIONS: [1310, 1240], SCOPE2_EMISSIONS: [905, 860], TURNOVER_CR: [588, 640], EMPLOYEES_TOTAL: [412, 436], EMPLOYEES_WOMEN: [118, 139] }],
    ['itOwner', 'IT', { SCOPE1_EMISSIONS: [290, 310], SCOPE2_EMISSIONS: [1520, 1420], EMPLOYEES_TOTAL: [188, 204], EMPLOYEES_WOMEN: [47, 58], WATER_CONSUMPTION: [6200, 5900] }],
  ];
  for (const [owner, unit, values] of plan) {
    for (const p of [fy26, fy27]) await must('esg request', call('POST', '/v1/esg/requests', { token: t.esgMgr, body: { periodId: p, metricCodes: Object.keys(values), orgUnitIds: [c.units[unit]], ownerId: u(owner) } }));
  }
  type Val = { id: string; metricCode: string; periodId: string; version: number };
  const mine = async (owner: string) => (await must('my esg values', call('GET', '/v1/me/esg-values', { token: t[owner] }))).body as Val[];
  const submit = async (owner: string, v: Val, value: number, extra: Record<string, unknown> = {}) =>
    (await must(`submit ${v.metricCode}`, call('POST', `/v1/esg/values/${v.id}/submit`, { token: t[owner], ifMatch: `"${v.version}"`, body: { value, method: 'Meter readings, fuel invoices and HR records', ...extra } }))).body as Val;
  const review = async (v: Val, decision: 'approve' | 'reject', comment?: string) =>
    (await must(`review ${v.metricCode}`, call('POST', `/v1/esg/values/${v.id}/review`, { token: t.esgMgr, ifMatch: `"${v.version}"`, body: { decision, comment } }))).body as Val;
  // Last year: everything approved, then the year is locked.
  for (const [owner, , values] of plan) for (const v of (await mine(owner)).filter((x) => x.periodId === fy26)) await review(await submit(owner, v, values[v.metricCode]![0]), 'approve');
  await must('lock year', call('POST', `/v1/esg/periods/${fy26}/lock`, { token: t.esgMgr }));
  // This year: finance submits everything with fuel invoices as Scope 1 evidence, and restates Scope 2 after approval.
  for (const v of (await mine('finOwner')).filter((x) => x.periodId === fy27)) {
    let evidenceIds: string[] = [];
    if (v.metricCode === 'SCOPE1_EMISSIONS') {
      const doc = (await must('esg evidence', call('POST', '/v1/documents', { token: t.finOwner, file: {
        fields: { objectType: 'ESG_VALUE', objectId: v.id, title: 'Diesel and LPG invoices, April to November 2026' },
        name: 'fuel-invoices-fy27.txt', type: 'text/plain',
        content: 'Sandbox sample written for testing.\nDiesel for generators: 182,400 litres.\nLPG for the canteen: 9,600 kg.\nEmission factors: India GHG Program, 2024 edition.',
      } }))).body;
      evidenceIds = [doc.id];
    }
    const done = await review(await submit('finOwner', v, plan[0]![2][v.metricCode]![1], { evidenceIds }), 'approve');
    if (v.metricCode === 'SCOPE2_EMISSIONS') await submit('finOwner', done, 884, { restatementReason: 'The November electricity bill for the Pune office arrived after approval' });
  }
  // Technology has sent four of five figures; one was sent back.
  for (const v of (await mine('itOwner')).filter((x) => x.periodId === fy27)) {
    const value = plan[1]![2][v.metricCode]![1];
    if (['SCOPE1_EMISSIONS', 'SCOPE2_EMISSIONS', 'EMPLOYEES_TOTAL'].includes(v.metricCode)) await review(await submit('itOwner', v, value), 'approve');
    if (v.metricCode === 'EMPLOYEES_WOMEN') await review(await submit('itOwner', v, 85), 'reject', 'This looks like the total for the whole of technology; give the women employees only');
  }
  for (const [metricCode, value] of [['WOMEN_SHARE', 33], ['SCOPE1_EMISSIONS', 1400]] as const) await must('esg target', call('PUT', '/v1/esg/targets', { token: t.esgMgr, body: { metricCode, periodId: fy27, value } }));
  // Climate risks on the register.
  for (const [title, cat, climateType, timeHorizon, scenario, financialImpact] of [
    ['Monsoon flooding at the Chennai warehouse', 'ESG_CLIMATE_PHYSICAL_ACUTE', 'physical_acute', 'medium', 'NGFS current policies', 120_000_000],
    ['Carbon pricing raises freight costs', 'ESG_CLIMATE_TRANSITION_POLICY', 'transition_policy', 'long', 'NGFS net zero 2050', 65_000_000],
  ] as const) {
    const r = (await must('climate risk', call('POST', '/v1/risks', { token: t.finOwner, body: { title, orgUnitId: c.units.FIN, categoryId: c.cats[cat], ownerId: u('finOwner') } }))).body;
    await must('submit climate risk', call('POST', `/v1/risks/${r.id}/submit`, { token: t.finOwner }));
    await c.approve(r.id, 'riskManager');
    await must('climate', call('PUT', `/v1/risks/${r.id}/climate`, { token: t.riskManager, body: { climateType, timeHorizon, scenario, financialImpact } }));
  }

  // Customer key (ENT-02): registered and verified, waiting for a second administrator. Skipped where KMS is off.
  let keys = 0;
  const key = await must('key', call('POST', '/v1/encryption/keys', { token: c.admin, body: { keyArn: 'arn:aws:kms:ap-south-1:111122223333:key/1b2c3d4e-0000-4000-8000-00000000f10a' } }), [201, 409]);
  // Registering needs no KMS; verifying does, so without it the key stays registered.
  if (key.status === 201) {
    const v = await must('verify key', call('POST', `/v1/encryption/keys/${key.body.id}/verify`, { token: c.admin }), [200, 409]);
    keys = v.status === 200 ? 1 : 0;
  }

  // Sandbox (ENT-04): a copy of this tenant proposes a new risk category.
  const sandbox = (await must('sandbox', call('POST', `/v1/platform/tenants/${c.tenantId}/sandboxes`, { platformKey: c.platformKey, body: { code: `${c.code}-sbx` } }))).body;
  const sbAdmin = await c.tokFor(sandbox.sandbox.id, `admin@${c.code}`);
  await must('sandbox category', call('POST', '/v1/risk-categories', { token: sbAdmin, body: { code: 'ESG_SUPPLY_CHAIN', name: 'Supply chain emissions' } }));
  await must('promotion', call('POST', '/v1/config/promotions', { token: sbAdmin, body: { parts: ['riskCategories'], note: 'Adds the supply chain emissions category for the 2027 taxonomy' } }));

  return { sandboxCode: sandbox.sandbox.code as string, sandboxTenantId: sandbox.sandbox.id as string, counts: { programs: 1, projects: 3, esgPeriods: 2, climateRisks: 2, keys, promotions: 1 } };
}
