import { SignJWT } from 'jose';

/** Minimal HTTP client so the same seeder runs against a live server (fetch) or in tests (supertest). */
export type Call = (method: 'GET' | 'POST' | 'PATCH' | 'PUT', path: string, opts?: { token?: string; platformKey?: string; body?: unknown; ifMatch?: string }) => Promise<{ status: number; body: any; etag?: string }>;

export interface SandboxResult {
  tenantId: string;
  code: string;
  users: Record<string, { id: string; idpSubject: string; email: string; role: string }>;
  counts: Record<string, number>;
  /** One-time vendor portal invite for the sandbox's sample vendor contact (sandbox only). */
  vendorInvite?: string;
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

  const b6 = await seedResilience(must, call, { tokens, users, units, riskIds, code });

  return { tenantId, code, users, counts: { risks: riskIds.length, controls: 1, incidents: inc?.id ? 1 : 0, indicators: 1, boardPacks: 1, vendors: 2, processes: 2, assets: 3 }, vendorInvite: b6.invite };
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

function plusDays(n: number) {
  return new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);
}
