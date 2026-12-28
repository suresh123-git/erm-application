import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { axeViolations, ME, mockApi, perm, renderWithApp, SETTINGS } from '../../test/helpers';
import { niceMax, spreadLabels } from '../../ui/Charts';
import { DesignerPage, TrendsPage } from '../analytics/Analytics';
import { camel, checkDefinition, filterValue, outputColumns, toCsv } from '../analytics/rules';
import { BowtieTab, GraphPage } from '../graph/Graph';
import { forceLayout, hhiBand } from '../graph/layout';
import { PortfoliosPage, ScenarioPage, ScenariosPage } from './Quant';
import { correlationMatrix, isPositiveDefinite, pairs, scenarioBody, validateScenario, type ScenarioForm } from './rules';

const ORG = [{ id: 'o1', parentId: null, code: 'ROOT', name: 'Acme Bank', type: 'root', path: '/o1/', entityTypes: [], validFrom: '2026-01-01', validTo: null, version: 1 }];
const PEOPLE = [
  { id: 'u1', name: 'Asha Rao', email: 'asha@acme.in', status: 'active' },
  { id: 'u2', name: 'Rohan Mehta', email: 'rohan@acme.in', status: 'active' },
];
const base = (perms: ReturnType<typeof perm>[]) => ({ '/v1/me': ME, '/v1/me/permissions': perms, '/v1/tenant/settings': SETTINGS, '/v1/org-units': ORG, '/v1/people': PEOPLE });

const FORM: ScenarioForm = {
  name: 'Payment diverted',
  kind: 'residual',
  currency: 'INR',
  fMin: '0.2',
  fMl: '0.5',
  fMax: '2',
  distribution: 'lognormal',
  p05: '500000',
  p95: '20000000',
  mMin: '',
  mMl: '',
  mMax: '',
  cap: '',
  rationale: 'Two attempts a year reach the team.',
  dataSources: '',
};

const SUMMARY = {
  iterations: 20000,
  mean: 4_080_000,
  stdDev: 9e6,
  probabilityOfAnyLoss: 0.48,
  percentiles: { p50: 0, p75: 3e6, p90: 1e7, p95: 1.9e7, p99: 4.1e7, p995: 5.4e7, p999: 9e7 },
  tailMean99: 6.4e7,
  exceedance: [1e5, 1e6, 1e7, 4e7, 1e8].map((loss, i) => ({ loss, probability: [0.48, 0.4, 0.1, 0.01, 0.001][i]! })),
};
const SCENARIO = {
  id: 's1',
  scenarioNo: 'QS-000001',
  riskId: 'r1',
  name: 'Payment diverted through a false bank detail change',
  kind: 'residual',
  currency: 'INR',
  frequency: { min: 0.2, mostLikely: 0.5, max: 2 },
  magnitude: { distribution: 'lognormal', p05: 5e5, p95: 2e7 },
  rationale: 'Two attempts a year reach the payments team.',
  dataSources: null,
  status: 'draft',
  ownerId: 'u1',
  createdBy: 'u1',
  approvedBy: null,
  approvedAt: null,
  version: 2,
  createdAt: '2026-12-27T08:00:00Z',
  updatedAt: '2026-12-27T08:00:00Z',
  risk: { riskNo: 'R-000002', title: 'Payment fraud', orgUnitId: 'o1' },
  lastRun: { id: 'run1', iterations: 20000, seed: '42', engineVersion: 'qnt-1.0.0', results: { summary: SUMMARY, currency: 'INR' }, createdAt: '2026-12-27T08:05:00Z' },
};
const RUNS = [
  {
    id: 'run1',
    iterations: 20000,
    seed: '42',
    engineVersion: 'qnt-1.0.0',
    inputsSha256: 'x',
    durationMs: 21,
    percentiles: SUMMARY.percentiles,
    mean: SUMMARY.mean,
    createdBy: 'u1',
    createdAt: '2026-12-27T08:05:00Z',
  },
];
const ROWS = [
  {
    id: 's1',
    scenarioNo: 'QS-000001',
    riskId: 'r1',
    riskNo: 'R-000002',
    name: 'Payment diverted',
    kind: 'residual',
    currency: 'INR',
    status: 'approved',
    updatedAt: '2026-12-27T08:00:00Z',
    lastMean: 4e6,
    lastP99: 4e7,
  },
  {
    id: 's2',
    scenarioNo: 'QS-000002',
    riskId: 'r2',
    riskNo: 'R-000004',
    name: 'Ransomware outage',
    kind: 'residual',
    currency: 'INR',
    status: 'draft',
    updatedAt: '2026-12-27T08:00:00Z',
    lastMean: 2e7,
    lastP99: 3e8,
  },
  {
    id: 's3',
    scenarioNo: 'QS-000003',
    riskId: 'r3',
    riskNo: 'R-000006',
    name: 'Data exposed',
    kind: 'residual',
    currency: 'INR',
    status: 'approved',
    updatedAt: '2026-12-27T08:00:00Z',
    lastMean: 4e6,
    lastP99: 4e7,
  },
];

describe('quantification rules', () => {
  it('checks a scenario the way the engine does', () => {
    expect(validateScenario(FORM)).toEqual({});
    expect(validateScenario({ ...FORM, fMin: '3', fMax: '20000', p95: '100', rationale: 'short' })).toEqual({ fMl: 'order', fMax: 'frequencyMax', p95: 'p95AboveP05', rationale: 'rationale' });
    expect(validateScenario({ ...FORM, distribution: 'pert', mMin: '10', mMl: '5', mMax: '50', cap: '-1' })).toEqual({ mMl: 'order', cap: 'positive' });
    expect(validateScenario({ ...FORM, distribution: 'pert', mMin: '10', mMl: '10', mMax: '10' })).toEqual({});
    expect(scenarioBody({ ...FORM, cap: '5,00,00,000' }).magnitude).toEqual({ distribution: 'lognormal', p05: 500000, p95: 20000000, cap: 50000000 });
  });
  it('spots correlations that cannot all hold at once', () => {
    const ids = ['a', 'b', 'c'];
    expect(pairs(ids)).toEqual([
      ['a', 'b'],
      ['a', 'c'],
      ['b', 'c'],
    ]);
    const ok = correlationMatrix(ids, [{ a: 'a', b: 'b', rho: 0.6 }]);
    expect(ok[1]![0]).toBe(0.6);
    expect(isPositiveDefinite(ok)).toBe(true);
    const bad = correlationMatrix(ids, [
      { a: 'a', b: 'b', rho: 0.9 },
      { a: 'a', b: 'c', rho: 0.9 },
      { a: 'b', b: 'c', rho: -0.9 },
    ]);
    expect(isPositiveDefinite(bad)).toBe(false);
  });
});

describe('analytics rules', () => {
  const fields = [
    { name: 'risk_no', type: 'text' as const, label: 'Risk number' },
    { name: 'residual_score', type: 'number' as const, label: 'Residual score' },
  ];
  const def = {
    dataset: 'risks',
    columns: [],
    filters: [],
    groupBy: ['risk_no'],
    measures: [{ fn: 'sum' as const, field: 'residual_score' }],
    orderBy: [{ field: 'sum_residual_score', dir: 'desc' as const }],
    limit: 100,
  };
  it('names output columns as the API does and checks a definition before sending it', () => {
    expect(outputColumns(def).map((c) => c.name)).toEqual(['risk_no', 'sum_residual_score']);
    expect(camel('sum_residual_score')).toBe('sumResidualScore');
    expect(checkDefinition(def, fields)).toEqual([]);
    expect(checkDefinition({ ...def, measures: [{ fn: 'sum', field: 'risk_no' }], orderBy: [{ field: 'nope', dir: 'asc' }] }, fields)).toEqual(['measureNumber', 'orderBy']);
    expect(checkDefinition({ ...def, groupBy: [], measures: [], orderBy: [] }, fields)).toEqual(['noColumns']);
    expect(checkDefinition({ ...def, groupBy: [], measures: [], orderBy: [] }, fields, 'summary')).toEqual(['noMeasures']);
    expect(filterValue('number', 'in', '1, 2,3')).toEqual([1, 2, 3]);
    expect(filterValue('text', 'is_null', 'x')).toBeUndefined();
  });
  it('writes CSV that spreadsheets cannot run as formulas', () => {
    expect(
      toCsv(
        ['Name', 'Score'],
        [
          ['=HYPERLINK("x")', -3],
          ['Plain "quoted"', null],
        ],
      ),
    ).toBe('"Name","Score"\r\n"\'=HYPERLINK(""x"")","-3"\r\n"Plain ""quoted""",""\r\n');
  });
  it('lays out the network the same way every time, inside the frame', () => {
    const a = forceLayout(['r1', 'r2', 'r3'], [{ a: 'r1', b: 'r2' }], 760, 460);
    const b = forceLayout(['r3', 'r1', 'r2'], [{ a: 'r1', b: 'r2' }], 760, 460);
    expect([...a.entries()].sort()).toEqual([...b.entries()].sort());
    for (const p of a.values()) expect(p.x >= 0 && p.x <= 760 && p.y >= 0 && p.y <= 460).toBe(true);
    expect(hhiBand(10000)).toBe('high');
    expect(hhiBand(1200)).toBe('low');
  });
  it('picks round axis steps and keeps line labels apart', () => {
    expect(niceMax(3)).toBe(4);
    expect(niceMax(37)).toBe(40);
    expect(spreadLabels([100, 100, 200])).toEqual([100, 114, 200]);
  });
});

describe('quantification screens', () => {
  it('lists scenarios with their expected and 1-in-100-year losses', async () => {
    mockApi({ ...base([perm('QUANT', 'DISPLAY'), perm('QUANT', 'CHANGE')]), '/v1/quant/scenarios': ROWS });
    const { container } = renderWithApp(<ScenariosPage />);
    const row = (await screen.findByRole('link', { name: 'Payment diverted' })).closest('tr')!;
    expect(within(row).getByText('₹40 lakh')).toBeInTheDocument();
    expect(within(row).getByText('₹4 cr')).toBeInTheDocument();
    expect(await axeViolations(container)).toEqual([]);
  });

  it('does not let the person who built a scenario approve it', async () => {
    mockApi({ ...base([perm('QUANT', 'DISPLAY'), perm('QUANT', 'APPROVE'), perm('QUANT', 'RUN')]), '/v1/quant/scenarios/s1': SCENARIO, '/v1/quant/scenarios/s1/runs': RUNS });
    const { container } = renderWithApp(<ScenarioPage />, { path: '/quantification/scenarios/s1', route: '/quantification/scenarios/:id' });
    expect(await screen.findByText('You built this scenario, so someone else with approval rights must approve it.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Approve' })).not.toBeInTheDocument();
    expect(screen.getByText('₹1.9 cr')).toBeInTheDocument();
    expect(screen.getByRole('img', { name: /Loss exceedance curve/ })).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Show as table' }));
    expect(screen.getByRole('cell', { name: '100 years' })).toBeInTheDocument();
    expect(await axeViolations(container)).toEqual([]);
  });

  it('lets another approver approve once the scenario has been run', async () => {
    const api = mockApi({
      ...base([perm('QUANT', 'DISPLAY'), perm('QUANT', 'APPROVE')]),
      '/v1/quant/scenarios/s1': { ...SCENARIO, createdBy: 'u2' },
      '/v1/quant/scenarios/s1/runs': RUNS,
      'POST /v1/quant/scenarios/s1/approve': { ...SCENARIO, status: 'approved' },
    });
    renderWithApp(<ScenarioPage />, { path: '/quantification/scenarios/s1', route: '/quantification/scenarios/:id' });
    await userEvent.click(await screen.findByRole('button', { name: 'Approve' }));
    const dialog = await screen.findByRole('dialog');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Approve' }));
    expect(api.calls.some((c) => c.method === 'POST' && c.url.endsWith('/approve'))).toBe(true);
  });

  it('explains scenario mistakes beside the fields without calling the API', async () => {
    const api = mockApi({ ...base([perm('QUANT', 'DISPLAY'), perm('QUANT', 'CHANGE')]), '/v1/quant/scenarios': ROWS });
    renderWithApp(<ScenariosPage />);
    await userEvent.click(await screen.findByRole('button', { name: 'New scenario' }));
    const dialog = await screen.findByRole('dialog');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Create scenario' }));
    expect(within(dialog).getByText('Choose the risk this scenario is for.')).toBeInTheDocument();
    expect(within(dialog).getAllByText('Enter a number.').length).toBeGreaterThan(2);
    expect(api.calls.some((c) => c.method === 'POST')).toBe(false);
  });

  it('refuses correlations that cannot all hold at once before sending the portfolio', async () => {
    const api = mockApi({ ...base([perm('QUANT', 'DISPLAY'), perm('QUANT', 'CHANGE')]), '/v1/quant/portfolios': [], '/v1/quant/scenarios': ROWS });
    renderWithApp(<PortfoliosPage />);
    await userEvent.click(await screen.findByRole('button', { name: 'New portfolio' }));
    const dialog = await screen.findByRole('dialog');
    await userEvent.type(within(dialog).getByRole('textbox', { name: /^Name/ }), 'Cyber and fraud');
    for (const n of ['QS-000001 Payment diverted', 'QS-000002 Ransomware outage', 'QS-000003 Data exposed']) await userEvent.click(within(dialog).getByRole('checkbox', { name: n }));
    const rhos = within(dialog).getAllByRole('textbox', { name: /^Correlation/ });
    for (const [i, v] of ['0.9', '0.9', '-0.9'].entries()) await userEvent.type(rhos[i]!, v);
    for (const box of within(dialog).getAllByRole('textbox', { name: /^Why/ })) await userEvent.type(box, 'Shared cause');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Create portfolio' }));
    expect(within(dialog).getByRole('alert')).toHaveTextContent('These correlations can’t all hold at once.');
    expect(api.calls.some((c) => c.method === 'POST')).toBe(false);
  });
});

const GRAPH = {
  centre: null,
  nodes: [
    { id: 'r4', riskNo: 'R-000004', title: 'Ransomware encrypts core systems', status: 'active', orgUnitId: 'o1', residualBand: 'HIGH', residualScore: 12, influence: 3 },
    { id: 'r6', riskNo: 'R-000006', title: 'Personal data exposed', status: 'active', orgUnitId: 'o1', residualBand: 'MEDIUM', residualScore: 8, influence: 0 },
  ],
  edges: [{ fromRiskId: 'r4', toRiskId: 'r6', kind: 'causes', strength: 'strong', note: 'Data is copied first.', directed: true }],
  hiddenNodes: 1,
};
const BOWTIE = {
  risk: { id: 'r2', riskNo: 'R-000002', title: 'Payment fraud' },
  causes: [
    {
      id: 'b1',
      side: 'cause',
      title: 'Fake bank detail change request',
      description: null,
      sortOrder: 1,
      barriers: [{ controlId: 'c1', controlNo: 'C-000001', title: 'Call-back check', type: 'preventive', designRating: 'effective', lastResult: null }],
      gap: null,
    },
    { id: 'b2', side: 'cause', title: 'Vendor mailbox taken over', description: null, sortOrder: 2, barriers: [], gap: 'no_barrier' },
  ],
  consequences: [{ id: 'b3', side: 'consequence', title: 'Payment sent to a fraudster', description: null, sortOrder: 1, barriers: [], gap: 'no_barrier' }],
  upstreamRisks: [],
  downstreamRisks: [],
  unplacedControls: [],
  indicators: [{ id: 'k1', code: 'VENDOR_CHG', name: 'Changes without call-back', kind: 'kri', latestStatus: 'red' }],
  gaps: [
    { itemId: 'b2', side: 'cause', title: 'Vendor mailbox taken over', gap: 'no_barrier' },
    { itemId: 'b3', side: 'consequence', title: 'Payment sent to a fraudster', gap: 'no_barrier' },
  ],
};

describe('risk graph screens', () => {
  it('shows the network as links to each risk and lists every link in words', async () => {
    mockApi({ ...base([perm('RISK', 'DISPLAY'), perm('RISK', 'CHANGE')]), '/v1/risk-graph': GRAPH });
    const { container } = renderWithApp(<GraphPage />);
    expect(await screen.findByRole('link', { name: 'R-000004 Ransomware encrypts core systems, High, knock-on weight 3' })).toHaveAttribute('href', '/risks/r4');
    expect(screen.getByText('1 linked risk is outside what you can see and is left out.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Remove the link from R-000004 to R-000006' })).toBeInTheDocument();
    expect(await axeViolations(container)).toEqual([]);
  });

  it('marks causes and consequences that have no barrier', async () => {
    mockApi({ ...base([perm('RISK', 'DISPLAY'), perm('RISK', 'CHANGE')]), '/v1/risks/r2/bowtie': BOWTIE });
    const { container } = renderWithApp(<BowtieTab risk={{ id: 'r2', riskNo: 'R-000002', title: 'Payment fraud', residualBand: 'MEDIUM' }} />);
    expect(await screen.findByText('2 causes or consequences have no working barrier.')).toBeInTheDocument();
    expect(screen.getAllByText('No barrier')).toHaveLength(2);
    expect(screen.getByRole('link', { name: 'C-000001 Call-back check' })).toBeInTheDocument();
    expect(await axeViolations(container)).toEqual([]);
  });
});

const DATASETS = [
  {
    key: 'risks',
    label: 'Risks',
    available: true,
    fields: [
      { name: 'risk_no', type: 'text', label: 'Risk number' },
      { name: 'residual_band', type: 'text', label: 'Residual band' },
      { name: 'residual_score', type: 'number', label: 'Residual score' },
    ],
  },
];

describe('analytics screens', () => {
  it('runs a report built in the designer and shows it as a table', async () => {
    const api = mockApi({
      ...base([perm('REPORT', 'DISPLAY')]),
      '/v1/analytics/datasets': DATASETS,
      'POST /v1/analytics/query': {
        dataset: 'risks',
        rows: [{ riskNo: 'R-000004', residualScore: 12 }],
        truncated: false,
        ms: 3,
        asOf: { dataset: 'risks', rows: 6, lastRefreshed: '2026-12-27T08:00:00Z' },
      },
    });
    const { container } = renderWithApp(<DesignerPage />, { path: '/reports/designer' });
    await userEvent.click(await screen.findByRole('button', { name: 'Run' }));
    expect(screen.getByText('Choose at least one column.')).toBeInTheDocument();
    expect(api.calls.some((c) => c.method === 'POST')).toBe(false);
    await userEvent.click(screen.getByRole('checkbox', { name: 'Risk number' }));
    await userEvent.click(screen.getByRole('checkbox', { name: 'Residual score' }));
    await userEvent.click(screen.getByRole('button', { name: 'Run' }));
    expect(await screen.findByRole('cell', { name: 'R-000004' })).toBeInTheDocument();
    const sent = await api.calls
      .find((c) => c.method === 'POST')!
      .clone()
      .json();
    expect(sent).toMatchObject({ dataset: 'risks', columns: ['risk_no', 'residual_score'], groupBy: [], measures: [] });
    expect(screen.queryByRole('button', { name: 'Save as report' })).not.toBeInTheDocument();
    expect(await axeViolations(container)).toEqual([]);
  });

  it('draws a trend with a legend and the same numbers as a table', async () => {
    mockApi({
      ...base([perm('REPORT', 'DISPLAY')]),
      '/v1/analytics/datasets': DATASETS,
      'POST /v1/analytics/trends': {
        dataset: 'risks',
        measure: { fn: 'count' },
        groupBy: 'residual_band',
        periods: ['2026-10-31', '2026-11-30'],
        series: [
          {
            key: 'HIGH',
            points: [
              { period: '2026-10-31', value: 2, change: null, changePct: null },
              { period: '2026-11-30', value: 3, change: 1, changePct: 50 },
            ],
          },
          { key: 'MEDIUM', points: [{ period: '2026-11-30', value: 4, change: null, changePct: null }] },
        ],
      },
    });
    const { container } = renderWithApp(<TrendsPage />);
    const legend = await screen.findByRole('list', { name: 'Lines on this chart' });
    expect(
      within(legend)
        .getAllByRole('listitem')
        .map((l) => l.textContent),
    ).toEqual(['HIGH', 'MEDIUM']);
    await userEvent.click(screen.getByRole('button', { name: 'Show as table' }));
    const row = screen.getByRole('rowheader', { name: 'MEDIUM' }).closest('tr')!;
    expect(
      within(row)
        .getAllByRole('cell')
        .map((c) => c.textContent),
    ).toEqual(['0', '4']);
    expect(await axeViolations(container)).toEqual([]);
  });
});
