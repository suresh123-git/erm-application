import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { appetiteFor, categoryLabel } from '../../api/risk-queries';
import { axeViolations, ME, mockApi, perm, renderWithApp, SETTINGS } from '../../test/helpers';
import { AssessmentPage } from './Assessments';
import { ActionsPage, AppetitePage, IndicatorsPage } from './Monitoring';
import { RegisterPage } from './Register';
import { RiskDetailPage } from './RiskDetail';
import { NewRiskPage } from './RiskForm';

const ORG = [
  { id: 'o1', parentId: null, code: 'ROOT', name: 'Acme Bank', type: 'root', path: '/o1/', entityTypes: [], validFrom: '2026-01-01', validTo: null, version: 1 },
  { id: 'it', parentId: 'o1', code: 'IT', name: 'Technology', type: 'business_unit', path: '/o1/it/', entityTypes: [], validFrom: '2026-01-01', validTo: null, version: 1 },
];
const CATS = [
  { id: 'c1', parentId: null, code: 'OPERATIONAL', name: 'Operational', description: null, source: 'basel', active: true, version: 1, depth: 0, path: ['OPERATIONAL'] },
  { id: 'c2', parentId: 'c1', code: 'OP_DISRUPTION', name: 'Business disruption', description: null, source: 'basel', active: true, version: 1, depth: 1, path: ['OPERATIONAL', 'OP_DISRUPTION'] },
];
const PEOPLE = [
  { id: 'u1', name: 'Asha Rao', email: 'asha@acme.in', status: 'active' },
  { id: 'u2', name: 'Sanjay Pillai', email: 'sanjay@acme.in', status: 'active' },
];
const row = (id: string, title: string, residual: [string, string] | null, extra = {}) => ({
  id,
  riskNo: `R-00000${id.slice(1)}`,
  title,
  description: null,
  orgUnitId: 'it',
  categoryId: 'c2',
  ownerId: 'u2',
  templateId: null,
  status: 'active',
  treatment: null,
  ext: {},
  version: 3,
  updatedAt: '2026-12-20T10:00:00Z',
  orgUnitName: 'Technology',
  categoryCode: 'OP_DISRUPTION',
  inherentScore: '20',
  inherentBand: 'CRITICAL',
  residualScore: residual?.[0] ?? null,
  residualBand: residual?.[1] ?? null,
  ...extra,
});
const RISKS = [row('r4', 'Ransomware encrypts core systems', ['15', 'HIGH']), row('r5', 'Privileged access not reviewed', ['9', 'MEDIUM']), row('r7', 'API outage stops UPI payments', null)];
const PROFILE = {
  id: 'p1',
  code: 'DEFAULT',
  version: 1,
  name: 'Default',
  status: 'active',
  effectiveFrom: null,
  activatedAt: null,
  createdAt: '',
  definition: {
    method: 'product',
    scoredDimensions: ['likelihood', 'impact'],
    dimensions: [
      { key: 'likelihood', label: 'Likelihood', levels: [1, 2, 3, 4, 5].map((level) => ({ level, label: `L${level}`, description: `Likelihood level ${level}` })) },
      { key: 'impact', label: 'Impact', levels: [1, 2, 3, 4, 5].map((level) => ({ level, label: `I${level}` })) },
    ],
    bands: [
      { code: 'LOW', label: 'Low', min: 1, max: 4, color: '#0a0' },
      { code: 'MEDIUM', label: 'Medium', min: 5, max: 9, color: '#aa0' },
      { code: 'HIGH', label: 'High', min: 10, max: 16, color: '#a50' },
      { code: 'CRITICAL', label: 'Critical', min: 17, max: 25, color: '#a00' },
    ],
  },
};
const STATUS = [{ id: 'ap1', orgUnitId: 'o1', orgUnitName: 'Acme Bank', categoryId: null, categoryCode: null, toleranceScore: '12', statement: 'We accept no more than moderate residual risk.', openBreaches: 1, openKriBreaches: 0, kriLimits: 0, worstResidual: '15' }];
const BREACH = { id: 'b1', riskId: 'r4', riskNo: 'R-000004', title: 'Ransomware encrypts core systems', indicatorId: null, indicatorCode: null, indicatorName: null, value: null, appetiteId: 'ap1', score: '15', bandCode: 'HIGH', status: 'open', detectedAt: '2026-12-22T10:00:00Z', resolvedAt: null };

const riskPerms = [perm('RISK', 'DISPLAY'), perm('RISK', 'CHANGE'), perm('RISK', 'CREATE'), perm('RISK_ASSESSMENT', 'CREATE'), perm('ACTION_PLAN', 'CREATE'), perm('APPETITE', 'DISPLAY'), perm('APPETITE', 'APPROVE')];
const base = (perms = riskPerms) => ({
  '/v1/me': ME,
  '/v1/me/permissions': perms,
  '/v1/tenant/settings': SETTINGS,
  '/v1/org-units': ORG,
  '/v1/risk-categories': CATS,
  '/v1/people': PEOPLE,
  '/v1/saved-views': [],
  '/v1/appetite/breaches': [BREACH],
  '/v1/appetite/status': STATUS,
});

describe('risk register', () => {
  it('lists risks worst first, marks the one above appetite, and filters through the URL', async () => {
    const api = mockApi({ ...base(), '/v1/risks': (u: URL) => ({ items: u.searchParams.get('band') === 'MEDIUM' ? [RISKS[1]] : RISKS, nextCursor: null }) });
    const { container } = renderWithApp(<RegisterPage />, { path: '/risks' });
    const first = (await screen.findByRole('link', { name: 'Ransomware encrypts core systems' })).closest('tr')!;
    expect(within(first).getByText('Above')).toBeInTheDocument();
    expect(within(first).getByText('Sanjay Pillai')).toBeInTheDocument();
    expect(screen.getByText(/One is above the appetite/)).toBeInTheDocument();
    expect(within(screen.getByRole('link', { name: 'API outage stops UPI payments' }).closest('tr')!).getByText('Not assessed')).toBeInTheDocument();
    expect(await axeViolations(container)).toEqual([]);

    const list = api.calls.find((c) => c.url.includes('/v1/risks?'))!;
    expect(new URL(list.url).searchParams.get('sort')).toBe('residualScore');
    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Residual band' }), 'MEDIUM');
    await waitFor(() => expect(screen.queryByText('Ransomware encrypts core systems')).not.toBeInTheDocument());
    expect(screen.getByText('Privileged access not reviewed')).toBeInTheDocument();
  });

  it('changes the owner of the selected risks and reports skipped ones', async () => {
    let sent: unknown = null;
    mockApi({
      ...base(),
      '/v1/risks': { items: RISKS, nextCursor: null },
      'POST /v1/risks/bulk-update': async (_u: URL, r: Request) => {
        sent = await r.json();
        return { updated: ['r4'], failed: [{ id: 'r5', reason: 'forbidden' }] };
      },
    });
    renderWithApp(<RegisterPage />, { path: '/risks' });
    await userEvent.click(await screen.findByRole('checkbox', { name: 'Select Ransomware encrypts core systems' }));
    await userEvent.click(screen.getByRole('checkbox', { name: 'Select Privileged access not reviewed' }));
    expect(screen.getByText('2 selected')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Change owner' }));
    const dialog = screen.getByRole('dialog', { name: 'Change the owner of 2 risks' });
    await userEvent.type(within(dialog).getByRole('combobox', { name: /New owner/ }), 'Asha');
    await userEvent.click(await screen.findByRole('option', { name: /Asha Rao/ }));
    await userEvent.click(within(dialog).getByRole('button', { name: 'Change owner' }));
    expect(await screen.findByText(/1 changed, 1 skipped/)).toBeInTheDocument();
    expect(sent).toEqual({ ids: ['r4', 'r5'], changes: { ownerId: 'u1' } });
  });

  it('offers more pages with the cursor', async () => {
    mockApi({ ...base(), '/v1/risks': (u: URL) => (u.searchParams.get('cursor') ? { items: [RISKS[2]], nextCursor: null } : { items: RISKS.slice(0, 2), nextCursor: 'abc' }) });
    renderWithApp(<RegisterPage />, { path: '/risks' });
    await userEvent.click(await screen.findByRole('button', { name: 'Show more' }));
    expect(await screen.findByText('API outage stops UPI payments')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Show more' })).not.toBeInTheDocument();
  });
});

describe('new risk', () => {
  it('warns about similar risks, checks required fields and sends drivers and impacts', async () => {
    let sent: Record<string, unknown> | null = null;
    mockApi({
      ...base(),
      '/v1/risk-templates': [],
      '/v1/driver-categories': [{ id: 'd1', code: 'PEOPLE', name: 'People', active: true }],
      '/v1/impact-categories': [{ id: 'i1', code: 'FIN', name: 'Financial', active: true }],
      '/v1/objectives': [],
      '/v1/metadata/RISK': { customFields: [] },
      '/v1/risks/duplicates': [{ id: 'r4', riskNo: 'R-000004', title: 'Ransomware encrypts core systems', similarity: 0.8 }],
      'POST /v1/risks': async (_u: URL, r: Request) => {
        sent = (await r.json()) as Record<string, unknown>;
        return { ...RISKS[0], id: 'r9' };
      },
    });
    const { container } = renderWithApp(<NewRiskPage />, { path: '/risks/new' });
    await userEvent.type(await screen.findByRole('textbox', { name: /^Title/ }), 'Ransomware encrypts payments');
    expect(await screen.findByText('Similar risks already exist', {}, { timeout: 2000 })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /R-000004/ })).toHaveAttribute('href', '/risks/r4');

    await userEvent.click(screen.getByRole('button', { name: 'Save draft' }));
    expect(await screen.findAllByText('This is needed.')).toHaveLength(1); // category; unit and owner default to the person
    expect(sent).toBeNull();

    await userEvent.selectOptions(screen.getByRole('combobox', { name: /Category/ }), 'c2');
    await userEvent.click(screen.getByRole('button', { name: 'Add a cause' }));
    await userEvent.selectOptions(screen.getByRole('combobox', { name: /Kind for line 1/ }), 'd1');
    await userEvent.type(screen.getByRole('textbox', { name: /Line 1/ }), 'Unpatched VPN');
    expect(await axeViolations(container)).toEqual([]);
    await userEvent.click(screen.getByRole('button', { name: 'Save draft' }));
    await waitFor(() => expect(sent).not.toBeNull());
    expect(sent).toMatchObject({ title: 'Ransomware encrypts payments', orgUnitId: 'o1', categoryId: 'c2', ownerId: 'u1', drivers: [{ driverCategoryId: 'd1', description: 'Unpatched VPN' }], impacts: [] });
  });
});

const AGG = {
  risk: { ...RISKS[0], description: 'Attackers lock core banking and payments.' },
  drivers: [{ id: 'dr1', description: 'Unpatched VPN appliance', category: 'Technology' }],
  impacts: [],
  objectives: [{ id: 'ob1', code: 'OBJ-01', name: 'Grow digital payments' }],
  currentScores: [
    { scoreType: 'inherent', score: '20', bandCode: 'CRITICAL', exposure: null, currency: null, postedAt: '' },
    { scoreType: 'residual', score: '15', bandCode: 'HIGH', exposure: '25000000', currency: 'INR', postedAt: '' },
  ],
  assessments: [],
  actions: [{ id: 'a1', actionNo: 'A-000001', title: 'Restore drill', ownerId: 'u2', dueDate: '2026-12-01', status: 'open', pctDone: 20 }],
  controls: [],
  indicators: [{ id: 'k1', code: 'KRI_UPI', name: 'Failed UPI payments', kind: 'KRI', lastValue: '1.4', lastStatus: 'red', lastPeriod: '2026-11-30' }],
  openBreaches: [{ id: 'b1', score: '15', bandCode: 'HIGH', detectedAt: '' }],
  treatment: { id: 't1', decision: 'mitigate', rationale: 'Backups and EDR by March.', status: 'in_review', proposedBy: 'u2', proposedAt: '2026-12-22T10:00:00Z' },
  workflow: null,
  history: [{ id: 'h1', seq: '7', action: 'update', actorId: 'u2', occurredAt: '2026-12-22T10:00:00Z', requestId: null, items: [{ fieldName: 'ownerId', oldValue: 'u1', newValue: 'u2' }] }],
};

describe('risk detail', () => {
  it('shows the score track against appetite, the pending treatment and tabs with history', async () => {
    mockApi({
      ...base(),
      '/v1/risks/r4/aggregate': AGG,
      '/v1/risks/r4/assessments': [],
      '/v1/risks/r4/control-effectiveness': { riskId: 'r4', overall: 'not_rated', controls: [] },
      '/v1/scoring-profiles/active': PROFILE,
      '/v1/indicators/k1/values': [
        { periodEnd: '2026-10-31', value: '0.4', status: 'green' },
        { periodEnd: '2026-11-30', value: '1.4', status: 'red' },
      ],
    });
    const { container } = renderWithApp(<RiskDetailPage />, { path: '/risks/r4', route: '/risks/:id' });
    expect(await screen.findByRole('heading', { level: 1, name: 'Ransomware encrypts core systems' })).toBeInTheDocument();
    expect(screen.getByText(/Operational › Business disruption/)).toBeInTheDocument();
    expect(screen.getByText('This risk is above the appetite.')).toBeInTheDocument();
    expect(screen.getByText('Residual: 15 (HIGH)')).toBeInTheDocument();
    expect(await screen.findByText('Appetite tolerance: 12')).toBeInTheDocument();
    expect(screen.getByText('₹2.5 cr')).toBeInTheDocument();
    expect(screen.getByText('Waiting for approval')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Propose/ })).not.toBeInTheDocument();
    expect(await axeViolations(container)).toEqual([]);

    await userEvent.click(screen.getByRole('tab', { name: 'Indicators (1)' }));
    expect(await screen.findByRole('img', { name: 'Trend over 2 periods' })).toBeInTheDocument();
    await userEvent.click(screen.getByRole('tab', { name: 'Actions (1)' }));
    expect(screen.getByText('overdue since 1 Dec')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('tab', { name: 'History' }));
    expect(screen.getByText('ownerId')).toBeInTheDocument();
  });
});

describe('assessment form', () => {
  it('previews the score as levels are chosen, insists on a reason for an override, then saves and submits', async () => {
    const calls: string[] = [];
    const A = { id: 'as1', riskId: 'r4', profileId: 'p1', kind: 'residual', campaignId: null, status: 'draft', assessorId: 'u1', computedScore: null, computedBand: null, overrideBand: null, overrideReason: null, finalScore: null, finalBand: null, exposure: null, currency: null, comment: null, dueDate: '2027-01-10', submittedAt: null, decidedAt: null, version: 2, scores: [] };
    let patched: Record<string, unknown> | null = null;
    mockApi({
      ...base(),
      '/v1/assessments/as1': A,
      '/v1/scoring-profiles/p1': PROFILE,
      '/v1/risks/r4': RISKS[0],
      'POST /v1/scoring-profiles/preview': async (_u: URL, r: Request) => {
        const { ratings } = (await r.json()) as { ratings: Record<string, number> };
        const score = ratings.likelihood! * ratings.impact!;
        return { score, band: { code: score >= 10 ? 'HIGH' : 'MEDIUM', label: '' } };
      },
      'PATCH /v1/assessments/as1': async (_u: URL, r: Request) => {
        calls.push(`PATCH ${r.headers.get('if-match')}`);
        patched = (await r.json()) as Record<string, unknown>;
        return { ...A, version: 3 };
      },
      'POST /v1/assessments/as1/submit': () => {
        calls.push('SUBMIT');
        return { ok: true };
      },
    });
    const { container } = renderWithApp(<AssessmentPage />, { path: '/risks/assessments/as1', route: '/risks/assessments/:id' });
    expect(await screen.findByText('Rate 2 more dimensions to see the score.')).toBeInTheDocument();
    const [likelihood, impact] = screen.getAllByRole('radiogroup');
    await userEvent.click(within(likelihood!).getByRole('radio', { name: /L3/ }));
    expect(screen.getByText('Rate 1 more dimension to see the score.')).toBeInTheDocument();
    await userEvent.click(within(impact!).getByRole('radio', { name: /I4/ }));
    expect(await screen.findByText('12')).toBeInTheDocument();
    expect(await axeViolations(container)).toEqual([]);

    await userEvent.type(screen.getByRole('textbox', { name: /Exposure in rupees/ }), '2500000');
    expect(screen.getByText('₹25 lakh')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('checkbox', { name: 'Override the band' }));
    await userEvent.click(screen.getByRole('button', { name: 'Submit for review' }));
    expect(screen.getByText(/Choose a band and give a reason/)).toBeInTheDocument();
    expect(calls).toEqual([]);

    await userEvent.selectOptions(screen.getByRole('combobox', { name: /Band/ }), 'CRITICAL');
    await userEvent.type(screen.getByRole('textbox', { name: /Reason for the override/ }), 'Two near misses this quarter.');
    await userEvent.click(screen.getByRole('button', { name: 'Submit for review' }));
    await waitFor(() => expect(calls).toEqual(['PATCH "2"', 'SUBMIT']));
    expect(patched).toMatchObject({ ratings: { likelihood: { level: 3 }, impact: { level: 4 } }, overrideBand: 'CRITICAL', exposure: 2500000, currency: 'INR' });
  });
});

describe('appetite, actions and indicators', () => {
  it('meters each statement against its worst residual and lets an approver approve drafts', async () => {
    let approved = false;
    mockApi({
      ...base(),
      '/v1/appetite': [{ id: 'ap2', orgUnitId: 'it', categoryId: null, statement: 'Low tolerance for outages in payments.', toleranceScore: '8', status: 'draft', version: 1 }],
      'POST /v1/appetite/ap2/approve': () => {
        approved = true;
        return { ok: true };
      },
    });
    const { container } = renderWithApp(<AppetitePage />, { path: '/risks/appetite' });
    expect(await screen.findByRole('meter', { name: 'Worst residual 15 against tolerance 12' })).toBeInTheDocument();
    expect(screen.getByText('1 open breach')).toBeInTheDocument();
    expect(await axeViolations(container)).toEqual([]);
    await userEvent.click(screen.getByRole('button', { name: 'Approve' }));
    await waitFor(() => expect(approved).toBe(true));
  });

  it('shows actions as a board and updates progress with If-Match', async () => {
    let header: string | null = null;
    mockApi({
      ...base(),
      '/v1/action-plans': [
        { id: 'a1', actionNo: 'A-000001', parentType: 'RISK', parentId: 'r4', orgUnitId: 'it', title: 'Restore drill', description: null, ownerId: 'u1', dueDate: '2026-12-01', status: 'open', pctDone: 0, evidenceRequired: false, completionNote: null, completedAt: null, version: 5, overdue: true },
        { id: 'a2', actionNo: 'A-000002', parentType: 'RISK', parentId: 'r4', orgUnitId: 'it', title: 'Block public buckets', description: null, ownerId: 'u1', dueDate: '2027-01-04', status: 'in_progress', pctDone: 50, evidenceRequired: false, completionNote: null, completedAt: null, version: 2, overdue: false },
      ],
      'PATCH /v1/action-plans/a1': (_u: URL, r: Request) => {
        header = r.headers.get('if-match');
        return { ok: true };
      },
    });
    const { container } = renderWithApp(<ActionsPage />, { path: '/risks/actions' });
    const todo = await screen.findByRole('region', { name: /To do/ });
    expect(within(todo).getByText('overdue since 1 Dec')).toBeInTheDocument();
    expect(within(screen.getByRole('region', { name: /Under way/ })).getByText('Block public buckets')).toBeInTheDocument();
    expect(await axeViolations(container)).toEqual([]);
    await userEvent.click(within(todo).getByRole('button', { name: 'Update A-000001' }));
    await userEvent.selectOptions(screen.getByRole('combobox', { name: /Status/ }), 'in_progress');
    await userEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(header).toBe('"5"'));
  });

  it('captures an indicator value and reports its status', async () => {
    mockApi({
      ...base(),
      '/v1/indicators': [{ id: 'k1', code: 'KRI_UPI', kind: 'KRI', name: 'Failed UPI payments', description: null, riskId: 'r4', orgUnitId: 'it', unit: '%', frequency: 'monthly', direction: 'higher_is_worse', amber: '0.5', red: '1', ownerId: 'u1', source: 'manual', active: true, version: 1, lastValue: '1.4', lastStatus: 'red', lastPeriod: '2026-11-30' }],
      '/v1/indicators/k1/values': [],
      'POST /v1/indicators/k1/values': { status: 'green' },
    });
    const { container } = renderWithApp(<IndicatorsPage />, { path: '/risks/indicators' });
    expect(await screen.findByText('1 indicator, 1 outside limits.')).toBeInTheDocument();
    expect(await axeViolations(container)).toEqual([]);
    await userEvent.click(screen.getByRole('button', { name: 'Capture a value for Failed UPI payments' }));
    await userEvent.type(screen.getByRole('textbox', { name: /Value/ }), '0.3');
    await userEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Capture value' }));
    expect(await screen.findByText('Value saved: Within limits')).toBeInTheDocument();
  });
});

describe('appetite rules', () => {
  it('uses the nearest unit up the tree, then the nearest category, then the all-categories statement', () => {
    const s = (id: string, orgUnitId: string, categoryId: string | null) => ({ id, orgUnitId, categoryId });
    const risk = { orgUnitId: 'it', categoryId: 'c2' };
    expect(appetiteFor([s('a', 'o1', null)], ORG, CATS, risk)?.id).toBe('a');
    expect(appetiteFor([s('a', 'o1', null), s('b', 'it', null)], ORG, CATS, risk)?.id).toBe('b');
    expect(appetiteFor([s('b', 'it', null), s('c', 'it', 'c1')], ORG, CATS, risk)?.id).toBe('c');
    expect(appetiteFor([s('c', 'it', 'c1'), s('d', 'it', 'c2')], ORG, CATS, risk)?.id).toBe('d');
    expect(appetiteFor([], ORG, CATS, risk)).toBeUndefined();
    expect(categoryLabel(CATS, 'c2')).toBe('Operational › Business disruption');
  });
});
