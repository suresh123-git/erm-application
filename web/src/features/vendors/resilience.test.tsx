import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import type { QuestionnaireDefinition } from '../../api/models';
import { axeViolations, ME, mockApi, perm, renderWithApp, SETTINGS } from '../../test/helpers';
import { biaProblems, BiaPage, criticalityFrom, ContinuityOverview } from '../continuity/Continuity';
import { CyberOverview, FindingPage } from '../cyber/Cyber';
import { definitionProblems, QuestionnairePage, residualFor, VendorAssessmentPage } from './Assessments';
import { ContractPage, RegisterPage, VendorPage } from './Vendors';

const t = ((k: string, o?: Record<string, unknown>) => `${k}${o ? JSON.stringify(o) : ''}`) as never;
const ORG = [{ id: 'o1', parentId: null, code: 'ROOT', name: 'Acme Bank', type: 'root', path: '/o1/', entityTypes: [], validFrom: '2026-01-01', validTo: null, version: 1 }];
const PEOPLE = [
  { id: 'u1', name: 'Asha Rao', email: 'asha@acme.in', status: 'active' },
  { id: 'u2', name: 'Neha Gupta', email: 'neha@acme.in', status: 'active' },
];
const base = (perms: ReturnType<typeof perm>[]) => ({ '/v1/me': ME, '/v1/me/permissions': perms, '/v1/tenant/settings': SETTINGS, '/v1/org-units': ORG, '/v1/people': PEOPLE });
const DEF: QuestionnaireDefinition = {
  sections: [
    {
      id: 'gov',
      title: 'Governance',
      weight: 1,
      questions: [
        { id: 'iso', text: 'Do you hold ISO 27001?', type: 'yes_no', required: true, weight: 2, yesScore: 100 },
        { id: 'subs', text: 'Do you use subcontractors?', type: 'yes_no', required: true, weight: 0, yesScore: 100 },
        { id: 'list', text: 'List them.', type: 'text', required: true, weight: 0, yesScore: 100, showIf: { question: 'subs', equals: true } },
      ],
    },
  ],
};
const VENDOR = {
  id: 'v1', vendorNo: 'V-000001', name: 'Paytrail Payments', legalName: null, country: 'IN', website: 'https://paytrail.example', orgUnitId: 'o1', ownerId: 'u2', status: 'active',
  tier: 'high', tierBasis: { points: 5, basis: [{ factor: 'Material outsourcing', points: 3 }, { factor: 'Personal data', points: 2 }] }, tierOverride: 'critical', tierOverrideReason: 'Sole processor for all UPI payments',
  effectiveTier: 'critical', annualSpend: '18000000.00', residualRating: null, lastAssessedOn: null, nextReviewOn: null, version: 3, createdAt: '2026-12-01T00:00:00Z',
  services: [], contracts: [], assessments: [], risks: [],
};

describe('rules shown before saving', () => {
  it('works out the residual rating the way the API does', () => {
    expect(residualFor('critical', 90)).toBe('medium');
    expect(residualFor('critical', 72)).toBe('high');
    expect(residualFor('high', 55)).toBe('high');
    expect(residualFor('low', 20)).toBe('medium');
    expect(residualFor('critical', 10)).toBe('critical');
  });
  it('checks a questionnaire the way the API does', () => {
    expect(definitionProblems(DEF, t)).toEqual([]);
    const bad = structuredClone(DEF);
    bad.sections[0]!.questions.push({ id: 'pick', text: 'Pick', type: 'choice', required: true, weight: 1, yesScore: 100, options: [{ value: 'a', label: '', score: 1 }] });
    bad.sections[0]!.questions[0]!.showIf = { question: 'subs', equals: true };
    expect(definitionProblems(bad, t)).toEqual([expect.stringContaining('vd.showIfEarlier'), expect.stringContaining('vd.choiceNeedsOptions')]);
    bad.sections[0]!.questions[3]!.options!.push({ value: 'b', label: 'B', score: 0 });
    expect(definitionProblems(bad, t)).toContainEqual(expect.stringContaining('vd.optionNeedsLabel'));
  });
  it('checks a BIA the way the API does and predicts its criticality', () => {
    const impacts = [
      { afterHours: 4, financial: 2, regulatory: 2, customer: 2, reputation: 2 },
      { afterHours: 24, financial: 4, regulatory: 3, customer: 3, reputation: 3 },
    ];
    expect(biaProblems({ impacts, rto: 8, rpo: 1, mtpd: 24, rationale: 'A day without payouts hurts.' }, t)).toEqual([]);
    expect(biaProblems({ impacts, rto: 30, rpo: 1, mtpd: 48, rationale: 'short' }, t)).toEqual([expect.stringContaining('bc.mtpdTooLong'), expect.stringContaining('bc.rationaleShort')]);
    expect(biaProblems({ impacts, rto: 30, rpo: 1, mtpd: 24, rationale: 'Long enough reason.' }, t)).toEqual([expect.stringContaining('bc.rtoOverMtpd')]);
    expect(biaProblems({ impacts: [impacts[1]!, { ...impacts[0]!, afterHours: 48 }], rto: 8, rpo: 1, mtpd: 24, rationale: 'Ratings fall here, which is wrong.' }, t)).toContainEqual(expect.stringContaining('bc.cannotFall'));
    expect(criticalityFrom(impacts, 24)).toBe('high');
    expect(criticalityFrom(impacts, 4)).toBe('critical');
  });
});

describe('vendor screens', () => {
  it('explains the tier factor by factor and shows a manual override with its reason', async () => {
    mockApi({ ...base([perm('VENDOR', 'DISPLAY'), perm('VENDOR', 'CHANGE'), perm('VENDOR', 'ASSESS')]), '/v1/vendors/v1': VENDOR });
    const { container } = renderWithApp(<VendorPage />, { path: '/vendors/v1', route: '/vendors/:id' });
    expect(await screen.findByRole('heading', { level: 1, name: 'Paytrail Payments' })).toBeInTheDocument();
    expect(screen.getByText('Material outsourcing')).toBeInTheDocument();
    expect(screen.getByText('+3')).toBeInTheDocument();
    expect(screen.getByText(/Set by hand\. Worked out as High\. Reason: Sole processor/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Start an assessment' })).toBeInTheDocument();
    expect(await axeViolations(container)).toEqual([]);
  });

  it('lists a contract’s gaps and lets someone else approve a proposed subcontractor', async () => {
    let decided: unknown = null;
    mockApi({
      ...base([perm('VENDOR', 'DISPLAY'), perm('VENDOR', 'CHANGE')]),
      '/v1/vendors/v1': { ...VENDOR, services: [{ id: 's1', name: 'Payments', active: true }] },
      '/v1/contracts/c1': {
        id: 'c1', contractNo: 'CTR-000001', vendorId: 'v1', title: 'Payments agreement', serviceIds: ['s1'], startDate: '2026-01-01', endDate: '2027-01-01', renewalNoticeDays: 90, terminationNoticeDays: null,
        annualValue: null, currency: 'INR', slas: [], auditRights: true, regulatorAccess: false, dataLocalisation: true, subcontractingNeedsApproval: true, breachNoticeHours: 24, exitPlan: null, exitPlanTestedOn: null,
        status: 'active', version: 1, gaps: ['No regulator inspection rights', 'No exit plan'], subcontractors: [{ id: 'sc1', name: 'CallPoint', service: 'Calls', country: 'IN', status: 'proposed', decidedBy: null, decidedAt: null }],
      },
      'POST /v1/contracts/c1/subcontractors/sc1/decision': async (_u: URL, r: Request) => ((decided = await r.json()), {}),
    });
    const { container } = renderWithApp(<ContractPage />, { path: '/vendors/contracts/c1', route: '/vendors/contracts/:id' });
    expect(await screen.findByText('This contract is missing 2 things the outsourcing directions expect:')).toBeInTheDocument();
    expect(screen.getByText('Renewal reminder').nextSibling).toHaveTextContent('3 Oct 2026');
    await userEvent.click(screen.getByRole('button', { name: 'Approve CallPoint' }));
    await waitFor(() => expect(decided).toEqual({ decision: 'approved' }));
    expect(await axeViolations(container)).toEqual([]);
  });

  it('marks clause gaps and missing contracts in the outsourcing register', async () => {
    mockApi({
      ...base([perm('VENDOR', 'DISPLAY')]),
      '/v1/vendors/outsourcing-register': [
        { vendorNo: 'V-1', vendor: 'Paytrail', country: 'IN', service: 'Payments', itService: true, cloud: true, dataAccess: 'personal', dataLocation: 'IN', tier: 'critical', residualRating: null, lastAssessedOn: null, nextReviewOn: null, contractNo: 'CTR-1', startDate: '2026-01-01', endDate: null, auditRights: true, regulatorAccess: false, dataLocalisation: true, subcontractingNeedsApproval: false, breachNoticeHours: 6, exitPlan: false, exitPlanTestedOn: null, subcontractors: null },
        { vendorNo: 'V-2', vendor: 'Ledgerline', country: 'IN', service: 'Collections', itService: false, cloud: false, dataAccess: 'personal', dataLocation: 'IN', tier: 'high', residualRating: null, lastAssessedOn: null, nextReviewOn: null, contractNo: null, startDate: null, endDate: null, auditRights: null, regulatorAccess: null, dataLocalisation: null, subcontractingNeedsApproval: null, breachNoticeHours: null, exitPlan: null, exitPlanTestedOn: null, subcontractors: null },
      ],
    });
    const { container } = renderWithApp(<RegisterPage />, { path: '/vendors/outsourcing-register' });
    const ledger = await screen.findByRole('row', { name: /Ledgerline/ });
    expect(within(ledger).getAllByText('No contract').length).toBeGreaterThan(1);
    expect(screen.getByText('Without a contract').previousSibling).toHaveTextContent('1');
    expect(screen.getByText('With clause gaps').previousSibling).toHaveTextContent('1');
    expect(await axeViolations(container)).toEqual([]);
  });

  it('keeps the relationship owner from reviewing their own vendor', async () => {
    mockApi({
      ...base([perm('VENDOR', 'DISPLAY'), perm('VENDOR', 'ASSESS')]),
      '/v1/me': { ...ME, user: { ...ME.user, id: 'u2' } },
      '/v1/vendors/v1': VENDOR,
      '/v1/vendor-assessments/a1': { id: 'a1', assessmentNo: 'VA-000001', vendorId: 'v1', status: 'submitted', dueDate: '2027-01-17', answers: { iso: true, subs: false }, score: '72', sectionScores: { gov: 100 }, inherentRating: 'critical', residualRating: null, reviewerNote: null, requestedBy: 'u1', submittedAt: '2026-12-26T10:00:00Z', reviewedBy: null, reviewedAt: null, version: 4, questionnaireCode: 'BASE', questionnaireVersion: 1, definition: DEF, issues: [] },
    });
    renderWithApp(<VendorAssessmentPage />, { path: '/vendors/assessments/a1', route: '/vendors/assessments/:id' });
    expect(await screen.findByText('You own this vendor relationship, so someone else has to review its assessment.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Review' })).not.toBeInTheDocument();
    expect(screen.getByText('would be High')).toBeInTheDocument();
    // A question that depends on another answer is shown only when that answer was given.
    expect(screen.queryByText('List them.')).not.toBeInTheDocument();
  });

  it('builds a questionnaire draft and saves it with the API’s shape', async () => {
    let saved: { definition: QuestionnaireDefinition } | null = null;
    mockApi({
      ...base([perm('VENDOR', 'DISPLAY'), perm('VENDOR', 'ASSESS')]),
      '/v1/questionnaires/q1': { id: 'q1', code: 'BASE', version: 2, name: 'Baseline', status: 'draft', publishedAt: null, createdAt: '2026-12-01T00:00:00Z', definition: DEF },
      'PUT /v1/questionnaires/q1': async (_u: URL, r: Request) => ((saved = (await r.json()) as never), {}),
    });
    const { container } = renderWithApp(<QuestionnairePage />, { path: '/vendors/questionnaires/q1', route: '/vendors/questionnaires/:id' });
    await userEvent.click(await screen.findByRole('button', { name: 'Add a question' }));
    const q4 = screen.getByRole('group', { name: 'Question 4' });
    await userEvent.type(within(q4).getByRole('textbox', { name: /^Question/ }), 'How long are call recordings kept?');
    await userEvent.selectOptions(within(q4).getByRole('combobox', { name: /^Answer/ }), 'choice');
    await userEvent.type(within(q4).getByRole('textbox', { name: /Option 1/ }), '90 days');
    await userEvent.click(screen.getByRole('button', { name: 'Save draft' }));
    // The second option has no label yet, so it is refused before anything is sent.
    expect(await screen.findByText('Every option of “How long are call recordings kept?” needs a label.')).toBeInTheDocument();
    expect(saved).toBeNull();
    await userEvent.type(within(q4).getByRole('textbox', { name: /Option 2/ }), 'Not kept');
    await userEvent.click(screen.getByRole('button', { name: 'Save draft' }));
    await waitFor(() => expect(saved?.definition.sections[0]!.questions[3]).toMatchObject({ text: 'How long are call recordings kept?', type: 'choice', options: [{ label: '90 days', score: 100 }, { label: 'Not kept', score: 0 }] }));
    expect(await axeViolations(container)).toEqual([]);
  }, 15_000);
});

describe('continuity and cyber screens', () => {
  it('shows resilience as a regulator would ask for it', async () => {
    mockApi({
      ...base([perm('BCM', 'DISPLAY')]),
      '/v1/bcm/metrics': { processes: 3, withoutBia: 1, keyProcesses: 2, keyWithPlan: 1, keyExercised12m: 1, keyMetRtoLastExercise: 0, keyMissedRtoLastExercise: 1, keyBiaOlderThan12m: 0, plansOverdueReview: 1, exercisesOverdue: 0, openExerciseIssues: 1, pctKeyWithPlan: 50, pctKeyExercised12m: 50, pctKeyMetRtoLastExercise: 0 },
      '/v1/processes/resilience-summary': [{ processNo: 'BP-1', name: 'Customer payments', criticality: 'high', rtoHours: 8, rpoHours: 0.5, mtpdHours: 24, approvedPlans: null, lastExercisedOn: null, lastOutcome: null }],
    });
    const { container } = renderWithApp(<ContinuityOverview />, { path: '/continuity' });
    expect(await screen.findByText('Have an approved plan')).toBeInTheDocument();
    expect(screen.getAllByText('1 of 2 key processes')).toHaveLength(2);
    expect(screen.getByText('1 approved plan is past its review date.')).toBeInTheDocument();
    const row = screen.getByRole('row', { name: /Customer payments/ });
    expect(within(row).getByText('30 min')).toBeInTheDocument();
    expect(within(row).getByText('None')).toHaveClass('tag-late');
    expect(await axeViolations(container)).toEqual([]);
  });

  it('keeps a BIA’s preparer from approving it', async () => {
    mockApi({
      ...base([perm('BCM', 'DISPLAY'), perm('BCM', 'CHANGE'), perm('BCM', 'APPROVE')]),
      '/v1/bias/b1': { id: 'b1', processId: 'p1', version: 1, status: 'in_review', impacts: [{ afterHours: 4, financial: 2, regulatory: 2, customer: 3, reputation: 2 }, { afterHours: 24, financial: 4, regulatory: 3, customer: 4, reputation: 3 }], proposedRtoHours: 8, proposedRpoHours: 1, mtpdHours: 24, peakPeriods: null, minimumStaff: null, rationale: 'Payouts stop.', preparedBy: 'u1', approvedBy: null, approvedAt: null, createdAt: '2026-12-26T00:00:00Z' },
      '/v1/processes/p1': { id: 'p1', processNo: 'BP-1', name: 'Customer payments', description: null, orgUnitId: 'o1', ownerId: 'u2', rtoHours: null, rpoHours: null, mtpdHours: null, criticality: null, currentBiaId: null, status: 'active', version: 1, dependencies: [], plans: [], gaps: [] },
    });
    const { container } = renderWithApp(<BiaPage />, { path: '/continuity/bias/b1', route: '/continuity/bias/:id' });
    expect(await screen.findByText('You prepared this BIA, so someone else has to approve it.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Approve' })).not.toBeInTheDocument();
    expect(screen.getByRole('table', { name: /Impact if the process stops/ })).toBeInTheDocument();
    expect(screen.getAllByText('4 Severe').length).toBe(2);
    expect(await axeViolations(container)).toEqual([]);
  });

  it('asks for the risk before accepting a critical finding', async () => {
    let sent: unknown = null;
    mockApi({
      ...base([perm('SECURITY_FINDING', 'DISPLAY'), perm('SECURITY_FINDING', 'CHANGE'), perm('RISK', 'DISPLAY')]),
      '/v1/security-findings/f1': { id: 'f1', findingNo: 'SF-1', kind: 'vulnerability', source: 'scanner', assetId: 'a1', title: 'Remote code execution', detail: null, cve: 'CVE-2025-29927', cvss: 9.1, severity: 'critical', knownExploited: true, status: 'open', firstSeenAt: '2026-12-26T00:00:00Z', lastSeenAt: '2026-12-26T00:00:00Z', dueAt: '2026-12-29T00:00:00Z', closedAt: null, decisionNote: null, decidedBy: null, acceptedUntil: null, acceptedRiskId: null, issueId: null, version: 1, assetNo: 'AS-1', assetName: 'Customer portal', assetOrgUnitId: 'o1' },
      '/v1/risks': { items: [{ id: 'r1', riskNo: 'R-000004', title: 'Ransomware encrypts core systems' }], nextCursor: null },
      'POST /v1/security-findings/f1/decision': async (_u: URL, r: Request) => ((sent = await r.json()), {}),
    });
    renderWithApp(<FindingPage />, { path: '/cyber/findings/f1', route: '/cyber/findings/:id' });
    expect(await screen.findByText(/Attackers are known to exploit this vulnerability/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Decide' }));
    const d = screen.getByRole('dialog');
    await userEvent.click(within(d).getByLabelText('Accept the risk for now'));
    await userEvent.type(within(d).getByRole('textbox', { name: /^Note/ }), 'WAF rule blocks it until the patch.');
    await userEvent.click(within(d).getByRole('button', { name: 'Accept the risk for now' }));
    expect(await within(d).findByText('Choose the risk it is accepted under.')).toBeInTheDocument();
    expect(sent).toBeNull();
    await userEvent.type(within(d).getByRole('searchbox', { name: /^Find/ }), 'Ransom');
    await waitFor(() => expect(within(d).getByRole('option', { name: /R-000004/ })).toBeInTheDocument());
    await userEvent.selectOptions(within(d).getByRole('combobox', { name: /Accepted under the risk/ }), 'r1');
    await userEvent.click(within(d).getByRole('button', { name: 'Accept the risk for now' }));
    await waitFor(() => expect(sent).toMatchObject({ status: 'risk_accepted', riskId: 'r1', note: 'WAF rule blocks it until the patch.' }));
  }, 15_000);

  it('shows the CISO view by severity, with deadlines in days', async () => {
    mockApi({
      ...base([perm('SECURITY_FINDING', 'DISPLAY')]),
      '/v1/cyber/summary': {
        bySeverity: ['critical', 'high', 'medium', 'low', 'info'].map((s, i) => ({ severity: s, open: i === 0 ? 2 : 0, overdue: i === 0 ? 1 : 0, knownExploited: i === 0 ? 1 : 0, fixed90d: 0, medianDaysToFix: null, fixedWithinSlaPct: null })),
        exposure: { internetFacingAssetsWithCriticalOrHigh: 1, criticalAssetsWithOpenFindings: 1, findingsWithoutAsset: 0, openSiemAlerts: 0 },
        inventory: { assets: 3, withoutOwner: 1, notSeen30d: 0, keyAssetsWithoutRisk: 1 },
        riskAccepted: { open: 0, expiringIn30Days: 0 },
        sla: { critical: 72, high: 360, medium: 1080, low: 2160 },
        asOf: '2026-12-27T07:00:00Z',
      },
    });
    const { container } = renderWithApp(<CyberOverview />, { path: '/cyber' });
    const critical = (await screen.findAllByRole('row')).find((r) => r.textContent?.startsWith('Critical'))!;
    expect(within(critical).getByRole('link', { name: '1' })).toHaveAttribute('href', '/cyber/findings?severity=critical&overdue=true');
    expect(within(critical).getByText('3 days')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Change deadlines' })).not.toBeInTheDocument();
    expect(await axeViolations(container)).toEqual([]);
  });
});
