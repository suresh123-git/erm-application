import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { axeViolations, ME, mockApi, perm, renderWithApp, SETTINGS } from '../../test/helpers';
import { AiAssessmentPage } from '../aigov/AiGovernance';
import { RegChangePage } from '../regulatory/Regulatory';
import { AiSettingsPage } from './AiAdmin';
import { fieldName, highlight } from './Assist';
import { itemsOf, SuggestionCard } from './Suggestions';

const ORG = [{ id: 'o1', parentId: null, code: 'ROOT', name: 'Acme Bank', type: 'root', path: '/o1/', entityTypes: [], validFrom: '2026-01-01', validTo: null, version: 1 }];
const PEOPLE = [
  { id: 'u1', name: 'Asha Rao', email: 'asha@acme.in', status: 'active' },
  { id: 'u2', name: 'Rohan Mehta', email: 'rohan@acme.in', status: 'active' },
];
const AI_ON = {
  platform: { provider: 'stub', region: 'ap-south-1', models: { standard: 's', fast: 'f' }, allowedRegions: ['ap-south-1'] },
  enabled: true,
  monthlyTokenLimit: 1_000_000,
  disabledTasks: [],
  tokensUsedThisMonth: 1200,
};
const base = (perms: ReturnType<typeof perm>[], ai: unknown = AI_ON) => ({
  '/v1/me': ME,
  '/v1/me/permissions': perms,
  '/v1/tenant/settings': SETTINGS,
  '/v1/org-units': ORG,
  '/v1/people': PEOPLE,
  '/v1/ai/settings': ai,
  '/v1/risk-categories': [],
});

const IMPACT = {
  id: 's1',
  kind: 'reg_impact',
  targetType: 'REG_CHANGE',
  targetId: 'c1',
  payload: {
    impacts: [
      { requirementId: 'q1', ref: 'CERTIN-2', title: 'Keep ICT logs for 180 days', framework: 'IN_CERTIN_2022', reason: 'Mentions log retention.' },
      { requirementId: 'q2', ref: 'DPDP-LOG', title: 'Keep processing logs a year', framework: 'IN_DPDP_2023', reason: 'Mentions logs.' },
    ],
  },
  rationale: null,
  confidence: 0.5,
  status: 'pending',
  requestedBy: 'u1',
  decidedBy: null,
  createdAt: '2026-12-28T06:00:00Z',
} as const;

describe('AI assistance rules', () => {
  it('marks only quotes that really are at their positions', () => {
    const text = 'Period covered: Q3.\nReviewed by Head of Finance.';
    const out = highlight(text, [
      { start: 0, end: 19, quote: 'Period covered: Q3.', label: 'period' },
      { start: 20, end: 30, quote: 'not there', label: 'reviewer' },
      { start: 5, end: 10, quote: text.slice(5, 10), label: 'overlap' },
    ]);
    expect(out.filter((p) => p.mark).map((p) => p.text)).toEqual(['Period covered: Q3.']);
    expect(out.map((p) => p.text).join('')).toBe(text);
  });
  it('turns a label into a field name the API accepts', () => {
    expect(fieldName('Completed on')).toBe('completed_on');
    expect(fieldName('2nd reviewer')).toBe('nd_reviewer');
    expect(fieldName('  Café  owner ')).toBe('cafe_owner');
  });
  it('lists the items of a list suggestion by their keys', () => {
    expect(itemsOf(IMPACT as never).map((i) => i.key)).toEqual(['q1', 'q2']);
    expect(itemsOf({ kind: 'risk_category', payload: {} } as never)).toEqual([]);
  });
});

describe('suggestion card', () => {
  it('is marked as AI, and accepting sends only the items left ticked', async () => {
    const api = mockApi({ ...base([perm('REG_CHANGE', 'REVIEW'), perm('REG_CHANGE', 'DISPLAY')]), 'POST /v1/ai/suggestions/s1/decision': { ...IMPACT, status: 'accepted' } });
    const { container } = renderWithApp(<SuggestionCard s={IMPACT as never} />);
    expect(screen.getByText('Suggested by AI')).toBeInTheDocument();
    await userEvent.click(await screen.findByRole('checkbox', { name: 'Include DPDP-LOG' }));
    await userEvent.click(screen.getByRole('button', { name: 'Accept 1 selected' }));
    const call = api.calls.find((c) => c.method === 'POST')!;
    expect(await call.clone().json()).toEqual({ decision: 'accept', selected: ['q1'] });
    expect(await axeViolations(container)).toEqual([]);
  });

  it('offers no decision to people who couldn’t make the change by hand', async () => {
    mockApi(base([perm('REG_CHANGE', 'DISPLAY')]));
    renderWithApp(<SuggestionCard s={IMPACT as never} />);
    expect(await screen.findByText('Keep ICT logs for 180 days', { exact: false })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Accept/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
  });

  it('keeps a person’s edits to a drafted summary', async () => {
    const draft = {
      ...IMPACT,
      id: 'n1',
      kind: 'narrative',
      targetType: 'REPORT',
      targetId: null,
      payload: { kind: 'risk_profile_summary', text: 'Six active risks, three high.', facts: { activeRisks: 6 }, audience: 'the board' },
    };
    const api = mockApi({ ...base([perm('REPORT', 'DISPLAY')]), 'POST /v1/ai/suggestions/n1/decision': { ...draft, status: 'accepted' } });
    renderWithApp(<SuggestionCard s={draft as never} />);
    const box = screen.getByRole('textbox', { name: /^Draft/ });
    await userEvent.clear(box);
    await userEvent.type(box, 'Our risk profile is steady; nothing needs escalation.');
    await userEvent.click(screen.getByRole('button', { name: 'Accept' }));
    expect(
      await api.calls
        .find((c) => c.method === 'POST')!
        .clone()
        .json(),
    ).toEqual({ decision: 'accept', editedText: 'Our risk profile is steady; nothing needs escalation.' });
  });
});

const CHANGE = {
  id: 'c1',
  changeNo: 'RC-000002',
  feedId: 'f1',
  regulator: 'CERT-In',
  title: 'Sample advisory: patch VPN appliances',
  url: null,
  publishedAt: null,
  excerpt: 'Organisations must patch VPN appliances.',
  status: 'in_review',
  reviewerId: 'u1',
  summary: null,
  decisionNote: null,
  decidedBy: null,
  decidedAt: null,
  version: 3,
  createdAt: '2026-12-28T06:00:00Z',
  impacts: [],
  issues: [],
  suggestions: [],
};

describe('regulatory change', () => {
  it('won’t record “changes needed” before an affected requirement is added', async () => {
    const api = mockApi({ ...base([perm('REG_CHANGE', 'DISPLAY'), perm('REG_CHANGE', 'REVIEW')]), '/v1/reg-changes/c1': CHANGE, '/v1/ai/suggestions': [] });
    const { container } = renderWithApp(<RegChangePage />, { path: '/regulatory/c1', route: '/regulatory/:id' });
    await userEvent.click(await screen.findByRole('button', { name: 'Record the decision' }));
    const d = await screen.findByRole('dialog');
    await userEvent.click(within(d).getByRole('radio', { name: /Changes are needed/ }));
    await userEvent.type(within(d).getByRole('textbox', { name: /^Why/ }), 'Changes our patching window.');
    await userEvent.click(within(d).getByRole('button', { name: 'Save decision' }));
    expect(within(d).getByRole('alert')).toHaveTextContent('Add at least one affected requirement first.');
    expect(api.calls.some((c) => c.method === 'POST')).toBe(false);
    expect(await axeViolations(container)).toEqual([]);
  });
});

const ITEMS = [
  { id: 'GOVERN-1', fn: 'GOVERN', iso: 'A.2', text: 'Policies for managing AI risk are in place.' },
  { id: 'MAP-1', fn: 'MAP', iso: 'A.5', text: 'The intended purpose is written down.' },
];
const ASSESSMENT = {
  id: 'a1',
  systemId: 'sys1',
  version: 1,
  status: 'submitted',
  answers: { 'GOVERN-1': { status: 'partial', evidence: 'Policy v3' }, 'MAP-1': { status: 'implemented' } },
  scores: null,
  live: { overall: 75, iso42001: { 'A.2': 50, 'A.5': 100 }, functions: { GOVERN: { score: 50, gaps: ['GOVERN-1'] }, MAP: { score: 100, gaps: [] } } },
  assessorId: 'u1',
  approverId: null,
  approvedAt: null,
  note: null,
  createdAt: '2026-12-28T06:00:00Z',
  rowVersion: 3,
  items: ITEMS,
};
const SYSTEM = { id: 'sys1', systemNo: 'AIS-000002', name: 'Retail credit scoring model', orgUnitId: 'o1', assessments: [], risks: [] };

describe('AI governance', () => {
  it('doesn’t let the assessor approve their own assessment, and shows answers as text', async () => {
    mockApi({ ...base([perm('AI_SYSTEM', 'DISPLAY'), perm('AI_SYSTEM', 'APPROVE')]), '/v1/ai-assessments/a1': ASSESSMENT, '/v1/ai-systems/sys1': SYSTEM });
    const { container } = renderWithApp(<AiAssessmentPage />, { path: '/ai-governance/assessments/a1', route: '/ai-governance/assessments/:id' });
    expect(await screen.findByText('You filled in this assessment, so someone else with approval rights must decide on it.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Approve or return' })).not.toBeInTheDocument();
    expect(screen.getByText('Partly')).toBeInTheDocument();
    expect(screen.queryByRole('radio')).not.toBeInTheDocument();
    expect(await axeViolations(container)).toEqual([]);
  });

  it('lets another approver decide', async () => {
    mockApi({ ...base([perm('AI_SYSTEM', 'DISPLAY'), perm('AI_SYSTEM', 'APPROVE')]), '/v1/ai-assessments/a1': { ...ASSESSMENT, assessorId: 'u2' }, '/v1/ai-systems/sys1': SYSTEM });
    renderWithApp(<AiAssessmentPage />, { path: '/ai-governance/assessments/a1', route: '/ai-governance/assessments/:id' });
    expect(await screen.findByRole('button', { name: 'Approve or return' })).toBeInTheDocument();
  });
});

describe('AI settings', () => {
  it('explains why AI can’t be turned on when no model is set up', async () => {
    const off = { ...AI_ON, platform: { provider: null, region: 'ap-south-1', models: null, allowedRegions: ['ap-south-1'] }, enabled: false };
    mockApi(base([perm('AI', 'CONFIGURE')], off));
    const { container } = renderWithApp(<AiSettingsPage />);
    expect(await screen.findByText(/No AI model is set up for this installation/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Turn AI on' })).not.toBeInTheDocument();
    expect(await axeViolations(container)).toEqual([]);
  });

  it('asks for confirmation, with what it promises, before turning AI on', async () => {
    const api = mockApi({ ...base([perm('AI', 'CONFIGURE')], { ...AI_ON, enabled: false }), 'PUT /v1/ai/settings': AI_ON });
    renderWithApp(<AiSettingsPage />);
    await userEvent.click(await screen.findByRole('button', { name: 'Turn AI on' }));
    const d = await screen.findByRole('dialog');
    expect(within(d).getByText(/replaced before anything is sent/)).toBeInTheDocument();
    await userEvent.click(within(d).getByRole('button', { name: 'Turn AI on' }));
    expect(
      await api.calls
        .find((c) => c.method === 'PUT')!
        .clone()
        .json(),
    ).toEqual({ enabled: true });
  });
});
