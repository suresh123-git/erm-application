import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { axeViolations, ME, mockApi, perm, renderWithApp, SETTINGS } from '../test/helpers';
import { KeysPage, PromotionPage } from './admin/Enterprise';
import { EsgValuePage } from './esg/Esg';
import { EscalationPage, ProjectPage, scoreLevel } from './projects/Projects';

const ORG = [{ id: 'o1', parentId: null, code: 'ROOT', name: 'Acme Bank', type: 'root', path: '/o1/', entityTypes: [], validFrom: '2026-01-01', validTo: null, version: 1 }];
const PEOPLE = [
  { id: 'u1', name: 'Asha Rao', email: 'asha@acme.in', status: 'active' },
  { id: 'u2', name: 'Rohan Mehta', email: 'rohan@acme.in', status: 'active' },
];
const base = (perms: ReturnType<typeof perm>[], me: unknown = ME) => ({
  '/v1/me': me,
  '/v1/me/permissions': perms,
  '/v1/tenant/settings': SETTINGS,
  '/v1/org-units': ORG,
  '/v1/people': PEOPLE,
  '/v1/risk-categories': [],
  '/v1/programs': [],
});
const bodyOf = async (api: ReturnType<typeof mockApi>, method: string, path: string) =>
  api.calls
    .find((c) => c.method === method && new URL(c.url).pathname === path)!
    .clone()
    .json();

const PROJECT = {
  id: 'p1',
  projectNo: 'PRJ-000001',
  programId: null,
  name: 'ERP migration',
  description: null,
  orgUnitId: 'o1',
  managerId: 'u1',
  sponsorId: null,
  phase: 'execution',
  status: 'active',
  startDate: '2026-07-01',
  endDate: '2027-06-30',
  budget: 45_000_000,
  currency: 'INR',
  escalationScore: null,
  closedNote: null,
  version: 1,
  createdAt: '2026-12-28T06:00:00Z',
  updatedAt: '2026-12-28T06:00:00Z',
  members: [],
  risks: [],
  escalationThreshold: 15,
};

describe('project risk scoring', () => {
  it('marks a score at the project threshold as critical, whatever the threshold', () => {
    expect([4, 5, 10, 14, 15, 25].map((s) => scoreLevel(s))).toEqual(['low', 'medium', 'high', 'high', 'critical', 'critical']);
    expect(scoreLevel(12, 12)).toBe('critical');
  });

  it('warns before saving a risk that will go to the risk team, and sends the ratings', async () => {
    const api = mockApi({ ...base([perm('PROJECT', 'DISPLAY')]), '/v1/projects/p1': PROJECT, 'POST /v1/projects/p1/risks': { id: 'r9', escalatedNow: 'e1' } });
    const { container } = renderWithApp(<ProjectPage />, { path: '/projects/p1', route: '/projects/:id' });
    await userEvent.click(await screen.findByRole('button', { name: 'Add a risk' }));
    const d = await screen.findByRole('dialog');
    await userEvent.type(within(d).getByRole('textbox', { name: /^What could go wrong/ }), 'Ledger balances fail reconciliation');
    await userEvent.selectOptions(within(d).getByRole('combobox', { name: /^Likelihood/ }), '4');
    await userEvent.selectOptions(within(d).getByRole('combobox', { name: /^Impact/ }), '4');
    expect(within(d).getByText('This will send the risk to the risk team.')).toBeInTheDocument();
    await userEvent.click(within(d).getByRole('button', { name: 'Add a risk' }));
    expect(await bodyOf(api, 'POST', '/v1/projects/p1/risks')).toMatchObject({ title: 'Ledger balances fail reconciliation', likelihood: 4, impact: 4, ownerId: 'u1' });
    expect(await axeViolations(container)).toEqual([]);
  });
});

const ESCALATION = {
  id: 'e1',
  escalationNo: 'ESC-000001',
  triggerKind: 'threshold',
  reason: 'Score 16 reached the escalation threshold of 15',
  orgUnitId: 'o1',
  requestedBy: null,
  status: 'pending',
  decision: null,
  enterpriseRiskId: null,
  decidedBy: null,
  decidedAt: null,
  comment: null,
  createdAt: '2026-12-28T06:00:00Z',
  items: [
    {
      projectRiskId: 'r1',
      scoreAtEscalation: 16,
      riskNo: 'PR-000001',
      title: 'Ledger balances fail reconciliation',
      score: 16,
      categoryId: null,
      status: 'open',
      projectId: 'p1',
      projectNo: 'PRJ-000001',
      projectName: 'ERP migration',
    },
  ],
};

describe('escalation decisions', () => {
  it('are offered only to the risk team, and a rejection needs a reason', async () => {
    const api = mockApi({ ...base([perm('PROJECT', 'ESCALATE')]), '/v1/project-escalations/e1': ESCALATION, 'POST /v1/project-escalations/e1/decision': { ...ESCALATION, status: 'rejected' } });
    const { container } = renderWithApp(<EscalationPage />, { path: '/projects/escalations/e1', route: '/projects/escalations/:id' });
    await userEvent.click(await screen.findByRole('button', { name: 'Decide' }));
    const d = await screen.findByRole('dialog');
    await userEvent.click(within(d).getByRole('radio', { name: /^Rejected/ }));
    await userEvent.type(within(d).getByRole('textbox', { name: /^Why it stays/ }), 'Too small');
    await userEvent.click(within(d).getByRole('button', { name: 'Reject' }));
    expect(within(d).getByText('Say why in at least 10 characters.')).toBeInTheDocument();
    expect(api.calls.some((c) => c.method === 'POST')).toBe(false);
    await userEvent.type(within(d).getByRole('textbox', { name: /^Why it stays/ }), ' for an enterprise risk');
    await userEvent.click(within(d).getByRole('button', { name: 'Reject' }));
    expect(await bodyOf(api, 'POST', '/v1/project-escalations/e1/decision')).toEqual({ decision: 'reject', comment: 'Too small for an enterprise risk' });
    expect(await axeViolations(container)).toEqual([]);
  });

  it('leave a project manager waiting with no decision button', async () => {
    mockApi({ ...base([perm('PROJECT', 'CHANGE')]), '/v1/project-escalations/e1': ESCALATION });
    renderWithApp(<EscalationPage />, { path: '/projects/escalations/e1', route: '/projects/escalations/:id' });
    expect(await screen.findByText('Waiting for the risk team to decide.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Decide' })).not.toBeInTheDocument();
  });
});

const VALUE = {
  id: 'v1',
  periodId: 'y1',
  metricId: 'm1',
  orgUnitId: 'o1',
  ownerId: 'u1',
  value: '860',
  method: 'Electricity bills',
  evidenceIds: [],
  comment: null,
  status: 'approved',
  submittedBy: 'u1',
  submittedAt: '2026-12-28T06:00:00Z',
  reviewedBy: 'u2',
  reviewedAt: '2026-12-28T07:00:00Z',
  reviewComment: null,
  restatements: 0,
  version: 3,
  metricCode: 'SCOPE2_EMISSIONS',
  metricName: 'Scope 2 emissions',
  unit: 'tCO2e',
  orgUnit: 'Finance',
  period: 'FY2026-27',
  dueOn: '2027-05-15',
  periodStatus: 'open',
  history: [
    { event: 'submitted', value: '860', evidenceIds: [], actorId: 'u1', comment: null, at: '2026-12-28T06:00:00Z' },
    { event: 'approved', value: '860', evidenceIds: [], actorId: 'u2', comment: null, at: '2026-12-28T07:00:00Z' },
  ],
};

describe('ESG figures', () => {
  it('need a reason to restate an approved figure', async () => {
    const api = mockApi({ ...base([perm('ESG', 'DISPLAY')]), '/v1/esg/values/v1': VALUE, '/v1/documents': [], 'POST /v1/esg/values/v1/submit': { ...VALUE, status: 'submitted', restatements: 1 } });
    const { container } = renderWithApp(<EsgValuePage />, { path: '/esg/values/v1', route: '/esg/values/:id' });
    await userEvent.click(await screen.findByRole('button', { name: 'Restate' }));
    const d = await screen.findByRole('dialog');
    const figure = within(d).getByRole('textbox', { name: /^Figure/ });
    await userEvent.clear(figure);
    await userEvent.type(figure, '884');
    await userEvent.click(within(d).getByRole('button', { name: 'Send the restatement' }));
    expect(within(d).getByText('Give the reason in at least 10 characters.')).toBeInTheDocument();
    await userEvent.type(within(d).getByRole('textbox', { name: /^Reason for the restatement/ }), 'The November bill arrived late');
    await userEvent.click(within(d).getByRole('button', { name: 'Send the restatement' }));
    expect(await bodyOf(api, 'POST', '/v1/esg/values/v1/submit')).toEqual({ value: 884, evidenceIds: [], method: 'Electricity bills', restatementReason: 'The November bill arrived late' });
    expect(await axeViolations(container)).toEqual([]);
  });

  it('are never reviewed by the person who sent them', async () => {
    mockApi({
      ...base([perm('ESG', 'DISPLAY'), perm('ESG', 'APPROVE')]),
      '/v1/esg/values/v1': { ...VALUE, ownerId: 'u2', status: 'submitted', reviewedBy: null, reviewedAt: null },
      '/v1/documents': [],
    });
    renderWithApp(<EsgValuePage />, { path: '/esg/values/v1', route: '/esg/values/:id' });
    expect(await screen.findByText('You sent this figure, so someone else reviews it.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Review' })).not.toBeInTheDocument();
  });

  it('cannot change in a locked year', async () => {
    mockApi({ ...base([perm('ESG', 'DISPLAY')]), '/v1/esg/values/v1': { ...VALUE, periodStatus: 'locked' }, '/v1/documents': [] });
    renderWithApp(<EsgValuePage />, { path: '/esg/values/v1', route: '/esg/values/:id' });
    expect(await screen.findByText('This reporting year is locked. The figure can no longer change.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Restate' })).not.toBeInTheDocument();
  });
});

const KEYS = (registeredBy: string) => ({
  current: null,
  keys: [
    {
      id: 'k1',
      keyArn: 'arn:aws:kms:ap-south-1:111122223333:key/1b2c3d4e-0000-4000-8000-00000000f10a',
      managedBy: 'customer',
      status: 'verified',
      registeredBy,
      verifiedAt: '2026-12-28T06:00:00Z',
      activatedBy: null,
      activatedAt: null,
      retiredAt: null,
      lastCheckAt: '2026-12-28T06:00:00Z',
      lastError: null,
      rekeyed: 0,
      rekeyDoneAt: null,
      createdAt: '2026-12-28T06:00:00Z',
    },
  ],
  policy: { principal: 'arn:aws:iam::<platform-account>:role/<api-task-role>', statements: [], requirements: ['Symmetric key'] },
});

describe('customer keys', () => {
  it('offer Verify on a newly registered key', async () => {
    mockApi({ ...base([perm('TENANT_KEY', 'DISPLAY'), perm('TENANT_KEY', 'CHANGE')]), '/v1/encryption/keys': { ...KEYS('u2'), keys: [{ ...KEYS('u2').keys[0], status: 'pending', verifiedAt: null }] } });
    renderWithApp(<KeysPage />);
    expect(await screen.findByRole('button', { name: 'Verify' })).toBeInTheDocument();
    expect(screen.getByText('Registered')).toBeInTheDocument();
  });

  it('are activated by a second administrator, never the one who registered them', async () => {
    const perms = [perm('TENANT_KEY', 'DISPLAY'), perm('TENANT_KEY', 'CHANGE')];
    mockApi({ ...base(perms), '/v1/encryption/keys': KEYS('u1') });
    const first = renderWithApp(<KeysPage />);
    expect(await screen.findByText('Another administrator activates it, not the person who registered it.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Activate' })).not.toBeInTheDocument();
    expect(await axeViolations(first.container)).toEqual([]);
    first.unmount();
    const api = mockApi({ ...base(perms), '/v1/encryption/keys': KEYS('u2'), 'POST /v1/encryption/keys/k1/activate': { ...KEYS('u2').keys[0], status: 'active' } });
    renderWithApp(<KeysPage />);
    await userEvent.click(await screen.findByRole('button', { name: 'Activate' }));
    expect(api.calls.some((c) => c.method === 'POST' && c.url.endsWith('/v1/encryption/keys/k1/activate'))).toBe(true);
  });
});

const PROMOTION = {
  id: 'cp1',
  promotionNo: 'CP-000001',
  sourceTenantId: 't2',
  sourceCode: 'acme-sbx',
  requestedBySubject: 'admin@acme',
  requestedByName: 'Sandbox admin',
  note: 'Adds the supply chain emissions category',
  parts: ['riskCategories'],
  bundleHash: '59997f1044e7093d30df97c58fd',
  preview: { changes: [{ key: 'ESG_SUPPLY_CHAIN', part: 'riskCategories', action: 'create' }], summary: { create: 1, update: 0, unchanged: 0, skipped: 0 } },
  status: 'pending',
  decidedBy: null,
  decidedAt: null,
  decisionComment: null,
  result: null,
  expiresAt: '2027-01-11T06:00:00Z',
  createdAt: '2026-12-28T06:00:00Z',
  changedSinceRequest: false,
};

describe('sandbox promotions', () => {
  it('need the applying administrator to confirm a preview that changed', async () => {
    const api = mockApi({
      ...base([perm('CONFIG', 'TRANSPORT')]),
      '/v1/config/promotions/cp1': {
        ...PROMOTION,
        changedSinceRequest: true,
        current: { changes: [{ key: 'ESG_SUPPLY_CHAIN', part: 'riskCategories', action: 'update' }], summary: { create: 0, update: 1 } },
      },
      'POST /v1/config/promotions/cp1/decision': { ...PROMOTION, status: 'applied' },
    });
    const { container } = renderWithApp(<PromotionPage />, { path: '/admin/promotions/cp1', route: '/admin/promotions/:id' });
    expect(await screen.findByText(/Production has changed since the request/)).toBeInTheDocument();
    expect(screen.getByRole('cell', { name: 'Changed' })).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Apply' }));
    const d = await screen.findByRole('dialog');
    await userEvent.click(within(d).getByRole('button', { name: 'Apply' }));
    expect(within(d).getByText('Confirm that you have checked the current preview.')).toBeInTheDocument();
    await userEvent.click(within(d).getByRole('checkbox', { name: 'I have checked the current preview' }));
    await userEvent.click(within(d).getByRole('button', { name: 'Apply' }));
    expect(await bodyOf(api, 'POST', '/v1/config/promotions/cp1/decision')).toEqual({ decision: 'apply', acknowledgeChanges: true });
    expect(await axeViolations(container)).toEqual([]);
  });

  it('cannot be decided by the person who requested them', async () => {
    mockApi({ ...base([perm('CONFIG', 'TRANSPORT')], { ...ME, user: { ...ME.user, idpSubject: 'admin@acme' } }), '/v1/config/promotions/cp1': PROMOTION });
    renderWithApp(<PromotionPage />, { path: '/admin/promotions/cp1', route: '/admin/promotions/:id' });
    expect(await screen.findByText('You made this request in the sandbox, so another administrator decides.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Apply' })).not.toBeInTheDocument();
  });
});
