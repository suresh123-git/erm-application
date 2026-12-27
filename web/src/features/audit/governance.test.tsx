import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { axeViolations, ME, mockApi, perm, renderWithApp, SETTINGS } from '../../test/helpers';
import { campaignProblems, ConfirmPage, paragraphDiff, PolicyVersionPage } from '../policies/Policies';
import { AuditFindingPage, EngagementPage, grantProblems, planItemProblems, PlanPage, prepareProblems, responseProblems, UniversePage, WorkpaperPage } from './Audit';

const t = ((k: string, o?: Record<string, unknown>) => `${k}${o ? JSON.stringify(o) : ''}`) as never;
const ORG = [{ id: 'o1', parentId: null, code: 'ROOT', name: 'Acme Bank', type: 'root', path: '/o1/', entityTypes: [], validFrom: '2026-01-01', validTo: null, version: 1 }];
const PEOPLE = [
  { id: 'u1', name: 'Asha Rao', email: 'asha@acme.in', status: 'active' },
  { id: 'u2', name: 'Rohan Mehta', email: 'rohan@acme.in', status: 'active' },
  { id: 'u3', name: 'Neha Gupta', email: 'neha@acme.in', status: 'active' },
];
const base = (perms: ReturnType<typeof perm>[]) => ({ '/v1/me': ME, '/v1/me/permissions': perms, '/v1/tenant/settings': SETTINGS, '/v1/org-units': ORG, '/v1/people': PEOPLE });
const future = (days: number) => new Date(Date.now() + days * 864e5).toISOString().slice(0, 10);

const ENGAGEMENT = {
  id: 'e1',
  engagementNo: 'AE-000001',
  title: 'Vendor payment controls',
  kind: 'assurance',
  entityId: 'a1',
  planId: 'p1',
  orgUnitId: 'o1',
  scope: 'Bank detail changes.',
  objectives: 'Confirm call-backs happen.',
  plannedStart: '2026-12-17',
  plannedEnd: '2027-01-21',
  status: 'fieldwork',
  leadId: 'u1',
  reviewerId: 'u2',
  opinion: null,
  reportSummary: null,
  reportSha256: null,
  issuedBy: null,
  issuedAt: null,
  version: 2,
  createdBy: 'u2',
  team: [
    { userId: 'u1', name: 'Asha Rao', role: 'lead' },
    { userId: 'u2', name: 'Rohan Mehta', role: 'reviewer' },
  ],
  workpapers: [
    { id: 'w1', ref: 'WP-01', title: 'Walkthrough', status: 'reviewed', conclusion: 'effective', preparerId: 'u1', reviewerId: 'u2', version: 4, openNotes: 0 },
    { id: 'w2', ref: 'WP-02', title: 'Sample test', status: 'draft', conclusion: 'exception', preparerId: 'u1', reviewerId: null, version: 4, openNotes: 1 },
  ],
  findings: [{ id: 'f1', findingNo: 'AF-000001', title: 'Urgent changes paid without a call-back', rating: 'high', status: 'awaiting_response', response: null, responderId: 'u3', issueId: null }],
  readiness: { ready: false, blockers: ['1 workpaper(s) not signed off by the reviewer', '1 review note(s) not cleared', '1 finding(s) awaiting management response'] },
};
const WORKPAPER = {
  id: 'w2',
  engagementId: 'e1',
  ref: 'WP-02',
  title: 'Sample test',
  procedure: 'Test 40 changes.',
  controlId: null,
  sampleSize: 40,
  exceptions: 3,
  results: 'Three were paid the same day.',
  conclusion: 'exception',
  status: 'draft',
  preparerId: 'u1',
  preparedAt: null,
  reviewerId: null,
  reviewedAt: null,
  version: 4,
  reviewNotes: [{ id: 'n1', note: 'Attach the change requests.', raisedBy: 'u2', raisedAt: '2026-12-27T08:00:00Z', response: null, clearedBy: null, clearedAt: null }],
  documents: [],
};
const FINDING = {
  id: 'f1',
  findingNo: 'AF-000001',
  engagementId: 'e1',
  title: 'Urgent changes paid without a call-back',
  rating: 'high',
  condition: 'Three of 40 paid the same day.',
  criteria: 'Call-back before first payment.',
  cause: null,
  effect: 'A payment could be diverted.',
  recommendation: 'Block payment until the call-back is recorded.',
  workpaperIds: ['w2'],
  responderId: 'u1',
  status: 'awaiting_response',
  response: null,
  responseText: null,
  actionPlan: null,
  actionOwnerId: null,
  targetDate: null,
  respondedBy: null,
  respondedAt: null,
  issueId: null,
  createdBy: 'u2',
  version: 2,
};

describe('rules shown before saving', () => {
  it('lists what a workpaper needs before it is signed as prepared', () => {
    expect(prepareProblems({ results: 'Done', conclusion: 'effective', reviewNotes: [] }, t)).toEqual([]);
    expect(prepareProblems({ results: ' ', conclusion: null, reviewNotes: WORKPAPER.reviewNotes }, t)).toEqual(['au.needResults', 'au.needConclusion', 'au.needNoteAnswers']);
    expect(prepareProblems({ results: 'Done', conclusion: 'effective', reviewNotes: [{ ...WORKPAPER.reviewNotes[0]!, response: 'Attached.' }] }, t)).toEqual([]);
  });
  it('asks an agreed response for an action, an owner and a future date, but not a disagreement', () => {
    const r = { response: 'agree' as const, text: 'We agree.', actionPlan: '', ownerId: null, targetDate: '2020-01-01' };
    expect(responseProblems(r, t)).toEqual(['au.needActionPlan', 'au.needActionOwner', 'au.targetInFuture']);
    expect(responseProblems({ ...r, response: 'disagree' }, t)).toEqual([]);
    expect(responseProblems({ ...r, actionPlan: 'Block the payment run.', ownerId: 'u3', targetDate: future(30) }, t)).toEqual([]);
    expect(responseProblems({ ...r, response: '', text: '' }, t)).toEqual(['au.chooseResponse', 'au.explainResponse']);
  });
  it('checks plan items and auditor access the way the API does', () => {
    const item = { entityId: 'a1', entityNo: 'AU-1', name: 'Vendor payments', quarter: '1', plannedDays: '25', rationale: 'Due for audit.', priorityScore: 64, engagementId: null };
    expect(planItemProblems([item], t)).toEqual([]);
    expect(planItemProblems([{ ...item, plannedDays: '0', rationale: 'Due' }], t)).toEqual([expect.stringContaining('au.itemDays'), expect.stringContaining('au.itemRationale')]);
    const g = { from: future(0), to: future(90), reason: 'Statutory audit fieldwork', userId: 'u3', orgUnitId: 'o1' };
    expect(grantProblems(g, t)).toEqual([]);
    expect(grantProblems({ ...g, to: future(200) }, t)).toEqual(['au.within180']);
    expect(grantProblems({ ...g, reason: 'Audit', userId: null }, t)).toEqual([expect.stringContaining('field.required'), 'au.reasonTen']);
  });
  it('checks a campaign the way the API does', () => {
    expect(campaignProblems({ title: 'Annual confirmation', policyIds: ['p1'], units: ['o1'], dueDate: future(30) }, t)).toEqual([]);
    expect(campaignProblems({ title: 'An', policyIds: [], units: [], dueDate: future(0) }, t)).toHaveLength(4);
  });
  it('compares policy versions paragraph by paragraph', () => {
    const before = 'Purpose.\n\nCall-backs are made by a second person.\n\nPayment runs wait for the call-back.';
    const after = 'Purpose.\n\nCall-backs are made by a second person, on a number already on file.\n\nPayment runs wait for the call-back.\n\nUrgent requests are no exception.';
    expect(paragraphDiff(before, after)).toEqual([
      { kind: 'same', text: 'Purpose.' },
      { kind: 'removed', text: 'Call-backs are made by a second person.' },
      { kind: 'added', text: 'Call-backs are made by a second person, on a number already on file.' },
      { kind: 'same', text: 'Payment runs wait for the call-back.' },
      { kind: 'added', text: 'Urgent requests are no exception.' },
    ]);
    expect(paragraphDiff(before, before).every((d) => d.kind === 'same')).toBe(true);
  });
});

describe('internal audit screens', () => {
  it('ranks the universe with each score’s main reasons', async () => {
    mockApi({
      ...base([perm('AUDIT', 'DISPLAY'), perm('AUDIT', 'PLAN')]),
      '/v1/audit-universe': [
        {
          id: 'a1',
          entityNo: 'AU-000001',
          name: 'Vendor payments',
          kind: 'process',
          description: null,
          orgUnitId: 'o1',
          auditeeId: 'u3',
          inherentRisk: 5,
          controlEnvironment: 2,
          regulatory: true,
          frequencyMonths: 24,
          lastAuditedOn: null,
          lastOpinion: null,
          status: 'active',
          version: 1,
          priority: {
            score: 64,
            due: true,
            basis: [
              { factor: 'Inherent risk 5 of 5', points: 20 },
              { factor: 'Never audited', points: 20 },
              { factor: 'Regulatory requirement to audit', points: 10 },
            ],
          },
        },
      ],
    });
    const { container } = renderWithApp(<UniversePage />);
    expect(await screen.findByRole('link', { name: 'Vendor payments' })).toBeInTheDocument();
    expect(screen.getByText('Inherent risk 5 of 5; Never audited')).toBeInTheDocument();
    expect(screen.getByText('Due')).toBeInTheDocument();
    expect(await axeViolations(container)).toEqual([]);
  });

  it('shows the lead what still blocks the report, in plain words', async () => {
    mockApi({ ...base([perm('AUDIT', 'DISPLAY'), perm('AUDIT', 'EXECUTE')]), '/v1/audit-engagements/e1': ENGAGEMENT, '/v1/audit-universe/a1': { id: 'a1', name: 'Vendor payments' } });
    const { container } = renderWithApp(<EngagementPage />, { path: '/audit/engagements/e1', route: '/audit/engagements/:id' });
    expect(await screen.findByRole('heading', { level: 1, name: 'Vendor payment controls' })).toBeInTheDocument();
    const before = screen.getByRole('region', { name: 'Before the report can be issued' });
    expect(within(before).getByText('1 workpaper isn’t signed off by the reviewer.')).toBeInTheDocument();
    expect(within(before).getByText('1 finding is waiting for management’s response.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Move to reporting' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Issue the report' })).not.toBeInTheDocument();
    expect(await screen.findByRole('link', { name: 'Vendor payments' })).toBeInTheDocument();
    expect(await axeViolations(container)).toEqual([]);
  });

  it('stops the preparer signing a workpaper with an unanswered review note, without calling the API', async () => {
    const api = mockApi({ ...base([perm('AUDIT', 'DISPLAY'), perm('AUDIT', 'EXECUTE')]), '/v1/audit-workpapers/w2': WORKPAPER, '/v1/audit-engagements/e1': ENGAGEMENT });
    renderWithApp(<WorkpaperPage />, { path: '/audit/workpapers/w2', route: '/audit/workpapers/:id' });
    await userEvent.click(await screen.findByRole('button', { name: 'Sign as prepared' }));
    expect(screen.getByText('Answer every open review note.')).toBeInTheDocument();
    expect(api.calls.some((c) => c.method === 'POST')).toBe(false);
    expect(screen.queryByRole('button', { name: 'Sign off' })).not.toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: /Your answer/ })).toBeInTheDocument();
  });

  it('lets the reviewer, not the preparer, sign off a prepared workpaper', async () => {
    mockApi({
      ...base([perm('AUDIT', 'DISPLAY'), perm('AUDIT', 'REVIEW')]),
      '/v1/audit-workpapers/w2': { ...WORKPAPER, status: 'prepared', preparerId: 'u2', reviewNotes: [] },
      '/v1/audit-engagements/e1': {
        ...ENGAGEMENT,
        leadId: 'u2',
        reviewerId: 'u1',
        team: [
          { userId: 'u2', name: 'Rohan Mehta', role: 'lead' },
          { userId: 'u1', name: 'Asha Rao', role: 'reviewer' },
        ],
      },
    });
    renderWithApp(<WorkpaperPage />, { path: '/audit/workpapers/w2', route: '/audit/workpapers/:id' });
    expect(await screen.findByRole('button', { name: 'Sign off' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Send back with a note' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Sign as prepared' })).not.toBeInTheDocument();
  });

  it('asks the responder for an action when they agree, and sends a disagreement without one', async () => {
    const api = mockApi({ ...base([]), '/v1/audit-findings/f1': FINDING, 'POST /v1/audit-findings/f1/response': { ...FINDING, status: 'responded' } });
    const { container } = renderWithApp(<AuditFindingPage />, { path: '/audit/findings/f1', route: '/audit/findings/:id' });
    expect(await screen.findByRole('heading', { level: 1, name: FINDING.title })).toBeInTheDocument();
    expect(api.calls.some((c) => c.url.includes('/v1/audit-engagements/'))).toBe(false);
    await userEvent.click(screen.getByRole('radio', { name: 'Agreed' }));
    await userEvent.type(screen.getByRole('textbox', { name: /Your response/ }), 'We agree with the finding.');
    await userEvent.clear(screen.getByLabelText(/Target date/));
    await userEvent.click(screen.getByRole('button', { name: 'Send response' }));
    expect(screen.getByRole('alert')).toHaveTextContent('Describe the action you will take. Choose who owns the action. Give a target date.');
    expect(api.calls.some((c) => c.method === 'POST')).toBe(false);
    await userEvent.click(screen.getByRole('radio', { name: 'Not agreed' }));
    await userEvent.click(screen.getByRole('button', { name: 'Send response' }));
    const post = api.calls.find((c) => c.method === 'POST')!;
    expect(await post.clone().json()).toEqual({ response: 'disagree', text: 'We agree with the finding.' });
    expect(await axeViolations(container)).toEqual([]);
  });

  it('doesn’t offer approval to the person who prepared the plan', async () => {
    mockApi({
      ...base([perm('AUDIT', 'DISPLAY'), perm('AUDIT', 'PLAN'), perm('AUDIT', 'APPROVE')]),
      '/v1/audit-universe': [],
      '/v1/audit-plans/p1': {
        id: 'p1',
        periodLabel: 'FY 2027-28',
        periodStart: '2027-04-01',
        periodEnd: '2028-03-31',
        version: 1,
        status: 'in_review',
        capacityDays: 40,
        notes: null,
        createdBy: 'u1',
        approvedBy: null,
        approvedAt: null,
        createdAt: '2026-12-27T00:00:00Z',
        plannedDays: 45,
        overCapacity: true,
        items: [{ entityId: 'a1', entityNo: 'AU-000001', name: 'Vendor payments', quarter: 1, plannedDays: 45, priorityScore: 64, rationale: 'Due for audit.', engagementId: null }],
      },
    });
    renderWithApp(<PlanPage />, { path: '/audit/plans/p1', route: '/audit/plans/:id' });
    expect(await screen.findByText('You prepared this plan, so someone else records the approval.')).toBeInTheDocument();
    expect(screen.getByText('The plan is 5 days over capacity.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Approve' })).not.toBeInTheDocument();
  });
});

describe('policy screens', () => {
  const POLICY = {
    id: 'p1',
    policyNo: 'POL-000002',
    title: 'Vendor payment controls policy',
    category: 'finance',
    ownerId: 'u3',
    orgUnitId: 'o1',
    reviewMonths: 12,
    currentVersionId: 'v1',
    nextReviewOn: '2027-12-27',
    status: 'active',
    version: 2,
    current: {
      id: 'v1',
      policyId: 'p1',
      versionNo: 1,
      content: 'Purpose.\n\nCall-backs are made by a second person.',
      contentSha256: 'a'.repeat(64),
      changeSummary: 'First version',
      changeKind: 'material',
      status: 'published',
      effectiveFrom: '2026-12-27',
      authorId: 'u2',
      approvedBy: 'u1',
      approvedAt: '2026-12-27T00:00:00Z',
      publishedAt: '2026-12-27T00:00:00Z',
      decisionNote: null,
      createdAt: '2026-12-27T00:00:00Z',
    },
    versions: [],
    mappings: [],
    reviews: [],
  };
  const V2 = {
    ...POLICY.current,
    id: 'v2',
    versionNo: 2,
    content: `${POLICY.current.content}\n\nUrgent requests are no exception.`,
    contentSha256: 'b'.repeat(64),
    changeSummary: 'Closes the urgent-request gap.',
    status: 'in_review',
    approvedBy: null,
    approvedAt: null,
    publishedAt: null,
    effectiveFrom: null,
  };

  it('shows an approver exactly what a new version changes', async () => {
    const { container } =
      (mockApi({ ...base([perm('POLICY', 'DISPLAY'), perm('POLICY', 'APPROVE')]), '/v1/policy-versions/v2': V2, '/v1/policies/p1': POLICY }),
      renderWithApp(<PolicyVersionPage />, { path: '/policies/versions/v2', route: '/policies/versions/:id' }));
    expect(await screen.findByRole('heading', { name: 'Changes from version 1' })).toBeInTheDocument();
    expect(container.querySelector('ins')?.textContent).toBe('Added: Urgent requests are no exception.');
    expect(screen.getByRole('button', { name: 'Approve' })).toBeInTheDocument();
    expect(await axeViolations(container)).toEqual([]);
  });

  it('doesn’t offer approval to the version’s author', async () => {
    mockApi({ ...base([perm('POLICY', 'DISPLAY'), perm('POLICY', 'APPROVE')]), '/v1/policy-versions/v2': { ...V2, authorId: 'u1' }, '/v1/policies/p1': POLICY });
    renderWithApp(<PolicyVersionPage />, { path: '/policies/versions/v2', route: '/policies/versions/:id' });
    expect(await screen.findByText('You wrote this version, so someone else approves it.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Approve' })).not.toBeInTheDocument();
  });

  it('records a confirmation only once each policy is ticked as read, against the texts shown', async () => {
    const api = mockApi({
      ...base([perm('POLICY', 'DISPLAY')]),
      '/v1/me/attestations': [
        {
          campaignId: 'c1',
          campaignNo: 'AC-000001',
          title: 'Annual policy confirmation',
          dueDate: future(30),
          status: 'pending',
          policies: [
            { policyNo: 'POL-000001', title: 'Information security policy', versionId: 'v9', versionNo: 1, content: 'Protect information.', contentSha256: 'c'.repeat(64) },
            { policyNo: 'POL-000003', title: 'Acceptable use', versionId: 'v8', versionNo: 1, content: 'Use tools well.', contentSha256: 'd'.repeat(64) },
          ],
        },
      ],
      'POST /v1/me/attestations/c1': { status: 'attested' },
    });
    const { container } = renderWithApp(<ConfirmPage />);
    await userEvent.click(await screen.findByRole('button', { name: 'Confirm' }));
    expect(screen.getByText('Tick each policy to show you have read it.')).toBeInTheDocument();
    expect(api.calls.some((c) => c.method === 'POST')).toBe(false);
    await userEvent.click(screen.getByRole('checkbox', { name: 'I have read Information security policy and will follow it' }));
    await userEvent.click(screen.getByRole('checkbox', { name: 'I have read Acceptable use and will follow it' }));
    await userEvent.click(screen.getByRole('button', { name: 'Confirm' }));
    const post = api.calls.find((c) => c.method === 'POST')!;
    expect(await post.clone().json()).toEqual({ decision: 'attest', contentHashes: ['c'.repeat(64), 'd'.repeat(64)] });
    expect(await axeViolations(container)).toEqual([]);
  });
});
