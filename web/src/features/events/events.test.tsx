import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { clockText, parseCsv } from '../../api/event-queries';
import { axeViolations, ME, mockApi, perm, renderWithApp, SETTINGS } from '../../test/helpers';
import { ImportWizard } from '../imports/ImportWizard';
import { HeatmapPage, PackPage } from '../reports/Reports';
import { IncidentPage, IssuePage, ReportPage } from './Events';

const ORG = [{ id: 'o1', parentId: null, code: 'ROOT', name: 'Acme Bank', type: 'root', path: '/o1/', entityTypes: [], validFrom: '2026-01-01', validTo: null, version: 1 }];
const PEOPLE = [
  { id: 'u1', name: 'Asha Rao', email: 'asha@acme.in', status: 'active' },
  { id: 'u2', name: 'Sanjay Pillai', email: 'sanjay@acme.in', status: 'active' },
];
const base = (perms: ReturnType<typeof perm>[]) => ({ '/v1/me': ME, '/v1/me/permissions': perms, '/v1/tenant/settings': SETTINGS, '/v1/org-units': ORG, '/v1/people': PEOPLE });

describe('helpers', () => {
  it('reads CSV with quotes, either separator and a BOM', () => {
    expect(parseCsv('\uFEFFTitle;Owner\n"Cash ""van"" robbed";a@b.in\r\n\n')).toEqual({ headers: ['Title', 'Owner'], rows: [{ Title: 'Cash "van" robbed', Owner: 'a@b.in' }] });
    expect(parseCsv('a,b\n1,"x,y"').rows).toEqual([{ a: '1', b: 'x,y' }]);
  });
  it('words clock time left and lateness', () => {
    expect(clockText(1.5)).toEqual({ late: false, span: '1 h 30 min' });
    expect(clockText(-0.25)).toEqual({ late: true, span: '15 min' });
    expect(clockText(72)).toEqual({ late: false, span: '3 d' });
  });
});

describe('incident intake', () => {
  it('refuses future times, then sends ISO times and shows which regulator deadlines started', async () => {
    let sent: Record<string, unknown> | null = null;
    mockApi({
      ...base([perm('INCIDENT', 'CREATE')]),
      'POST /v1/incidents/intake': async (_u: URL, r: Request) => {
        sent = (await r.json()) as Record<string, unknown>;
        return { id: 'i9', incidentNo: 'INC-000009', status: 'reported', regulatoryClocks: [{ regulator: 'CERT-In', dueAt: '2026-12-23T20:00:00Z' }] };
      },
    });
    const { container } = renderWithApp(<ReportPage />, { path: '/events/report' });
    await userEvent.type(await screen.findByRole('textbox', { name: /What happened/ }), 'Phishing email clicked');
    const noticed = screen.getByLabelText(/When it was noticed/);
    await userEvent.clear(noticed);
    await userEvent.type(noticed, '2099-01-01T10:00');
    await userEvent.click(screen.getByRole('button', { name: 'Send report' }));
    expect(screen.getByText("Times can't be in the future.")).toBeInTheDocument();
    expect(sent).toBeNull();
    expect(await axeViolations(container)).toEqual([]);
    await userEvent.clear(noticed);
    await userEvent.type(noticed, '2026-12-01T09:30');
    await userEvent.click(screen.getByRole('checkbox', { name: /cyber attack/ }));
    await userEvent.click(screen.getByRole('button', { name: 'Send report' }));
    expect(await screen.findByText(/Your report is INC-000009/)).toBeInTheDocument();
    expect(screen.getByText(/Regulator deadlines started for: CERT-In/)).toBeInTheDocument();
    expect(sent).toMatchObject({ title: 'Phishing email clicked', cyber: true, personalDataInvolved: false, detectedAt: new Date('2026-12-01T09:30').toISOString() });
  });
});

const INC = {
  incident: { id: 'i1', incidentNo: 'INC-000001', title: 'Phishing led to bank detail change', description: null, occurredAt: null, detectedAt: '2026-12-23T03:53:00Z', awareAt: '2026-12-23T03:53:00Z', reportedBy: 'u2', orgUnitId: 'o1', categoryId: null, severity: 'medium', cyber: true, personalDataInvolved: false, status: 'triaged', handlerId: null, rootCause: null, rootCauseCategory: null, closedAt: null, version: 3 },
  links: [],
  clocks: [{ id: 'k1', regulator: 'CERT-In', ruleCode: 'CERTIN_6H', description: 'Report within 6 hours', dueAt: new Date(Date.now() + 90 * 60000).toISOString(), submittedAt: null, submissionRef: null, reason: null, status: 'pending', hoursLeft: 1.5 }],
  losses: [],
  totals: [],
};

describe('incident page', () => {
  it('counts down a regulator deadline and records the submission', async () => {
    let body: unknown = null;
    mockApi({
      ...base([perm('INCIDENT', 'DISPLAY'), perm('INCIDENT', 'CHANGE'), perm('INCIDENT', 'REGULATORY'), perm('INCIDENT', 'LOSS')]),
      '/v1/incidents/i1': INC,
      'POST /v1/regulatory-clocks/k1/submission': async (_u: URL, r: Request) => {
        body = await r.json();
        return { late: false };
      },
      'POST /v1/incidents/i1/close': () => new Response(JSON.stringify({ code: 'root_cause_required', detail: 'Record a root cause before closing' }), { status: 400, headers: { 'content-type': 'application/problem+json' } }),
    });
    const { container } = renderWithApp(<IncidentPage />, { path: '/events/incidents/i1', route: '/events/incidents/:id' });
    expect(await screen.findByRole('timer')).toHaveTextContent(/1 h (29|30) min left/);
    expect(await axeViolations(container)).toEqual([]);
    await userEvent.click(screen.getByRole('button', { name: 'Close incident' }));
    expect(await screen.findByText('Record a root cause before closing')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Record report' }));
    const d = screen.getByRole('dialog');
    await userEvent.type(within(d).getByRole('textbox', { name: /Reference/ }), 'CERTIN-1201');
    await userEvent.click(within(d).getByRole('button', { name: 'Record report' }));
    expect(await screen.findByText('Report recorded in time')).toBeInTheDocument();
    expect(body).toMatchObject({ submissionRef: 'CERTIN-1201' });
  });
});

describe('issue page', () => {
  const ISSUE = {
    issue: { id: 's1', issueNo: 'I-000001', sourceType: 'control_test', sourceId: 't1', title: 'Control failed testing', description: null, severity: 'high', orgUnitId: 'o1', ownerId: 'u1', dueDate: '2027-01-22', status: 'pending_validation', validationRequestedBy: 'u1', validatedBy: null, validatedAt: null, closureNote: null, closedAt: null, version: 2, createdAt: '2026-12-01T00:00:00Z' },
    actions: [{ id: 'a1', actionNo: 'A-000001', title: 'Fix approvals', ownerId: 'u1', dueDate: '2027-01-10', status: 'done', pctDone: 100, evidenceRequired: true, completedAt: '2026-12-20T00:00:00Z' }],
    extensions: [],
  };
  it('does not let the owner validate their own fix', async () => {
    mockApi({ ...base([perm('ISSUE', 'DISPLAY'), perm('ISSUE', 'VALIDATE')]), '/v1/issues/s1': ISSUE });
    renderWithApp(<IssuePage />, { path: '/events/issues/s1', route: '/events/issues/:id' });
    expect(await screen.findByText('Waiting for someone independent to validate the fix.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Validate and close' })).not.toBeInTheDocument();
  });
  it('lets an independent validator close it with a note', async () => {
    let sent: unknown = null;
    mockApi({
      ...base([perm('ISSUE', 'DISPLAY'), perm('ISSUE', 'VALIDATE')]),
      '/v1/issues/s1': { ...ISSUE, issue: { ...ISSUE.issue, ownerId: 'u2', validationRequestedBy: 'u2' } },
      'POST /v1/issues/s1/validation': async (_u: URL, r: Request) => {
        sent = await r.json();
        return { ok: true };
      },
    });
    const { container } = renderWithApp(<IssuePage />, { path: '/events/issues/s1', route: '/events/issues/:id' });
    await userEvent.click(await screen.findByRole('button', { name: 'Validate and close' }));
    expect(await axeViolations(container)).toEqual([]);
    await userEvent.type(within(screen.getByRole('dialog')).getByRole('textbox', { name: /What you checked/ }), 'Re-performed 5 samples, all approved.');
    await userEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Validate and close' }));
    await waitFor(() => expect(sent).toEqual({ decision: 'close', note: 'Re-performed 5 samples, all approved.' }));
  });
});

describe('reports', () => {
  it('drills into a heat-map point', async () => {
    mockApi({
      ...base([perm('RISK', 'DISPLAY')]),
      '/v1/risk-categories': [],
      '/v1/reports/heatmap': { scoreType: 'residual', likelihoodLevels: 5, impactLevels: 5, bands: [{ code: 'LOW', label: 'Low', min: 1, max: 9, color: '' }, { code: 'HIGH', label: 'High', min: 10, max: 25, color: '' }], cells: [{ likelihood: 3, impact: 5, count: 2, maxScore: 15, band: 'HIGH' }], total: 2, unplotted: 0 },
      '/v1/reports/heatmap/cell': (u: URL) => (u.searchParams.get('likelihood') === '3' ? [{ id: 'r4', riskNo: 'R-000004', title: 'Ransomware', ownerId: 'u2', orgUnitId: 'o1', score: '15', bandCode: 'HIGH', likelihood: 3, impact: 5 }] : []),
    });
    const { container } = renderWithApp(<HeatmapPage />, { path: '/reports/heatmap?l=3&i=5' });
    expect(await screen.findByRole('heading', { name: 'Likelihood 3, impact 5' })).toBeInTheDocument();
    expect(await screen.findByRole('link', { name: /R-000004 Ransomware/ })).toHaveAttribute('href', '/risks/r4');
    expect(await axeViolations(container)).toEqual([]);
  });

  it('blocks sending a board pack until every section has commentary', async () => {
    const pack = {
      id: 'p1', reportType: 'board_pack', period: '2026-Q4', status: 'draft', contentSha256: 'ab'.repeat(32), frozenAt: '2026-12-23T00:00:00Z', preparedBy: 'u1', approvedBy: null, approvedAt: null, releasedAt: null, version: 1, integrity: 'verified',
      commentary: {},
      data: { from: '2026-10-01', to: '2026-12-31', period: '2026-Q4', risks: { top: [], newInPeriod: 2, byResidualBand: [] }, appetite: { openBreaches: [], openKriBreaches: [] }, kri: [], controls: { effective: 1, ineffective: 0 }, issues: { closedInPeriod: 0, openBySeverity: [] }, incidents: { inPeriod: [], losses: [], regulatoryLate: [] } },
    };
    mockApi({ ...base([perm('BOARD_PACK', 'PREPARE')]), '/v1/board-packs/p1': pack });
    const { container } = renderWithApp(<PackPage />, { path: '/reports/board-packs/p1', route: '/reports/board-packs/:id' });
    expect(await screen.findByRole('button', { name: 'Send for approval' })).toBeDisabled();
    expect(screen.getByText(/Write commentary for: Summary, Risks/)).toBeInTheDocument();
    expect(screen.getByText('Checked: unchanged since frozen')).toBeInTheDocument();
    expect(await axeViolations(container)).toEqual([]);
    // A PDF that can't be made says so on the page instead of failing silently.
    await userEvent.click(screen.getByRole('button', { name: 'Download PDF' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Not found');
  });
});

describe('import wizard', () => {
  it('guesses the column matching, then sends the rows and mapping for a dry run', async () => {
    let sent: Record<string, unknown> | null = null;
    mockApi({
      ...base([perm('IMPORT', 'RUN'), perm('IMPORT', 'DISPLAY')]),
      '/v1/imports': [],
      '/v1/imports/fields': { risk: { required: ['title', 'orgUnitCode', 'categoryCode', 'ownerEmail'], optional: ['description', 'legacyId'] }, control: { required: [], optional: [] } },
      'POST /v1/imports/json': async (_u: URL, r: Request) => {
        sent = (await r.json()) as Record<string, unknown>;
        return { job: { id: 'j1', target: 'risk', fileName: 'legacy.csv', status: 'validated', sourceRows: 1, validRows: 1, duplicateRows: 0, errorRows: 0, loadedRows: 0, createdBy: 'u1', createdAt: '' }, problems: [] };
      },
      '/v1/imports/j1': { job: { id: 'j1', target: 'risk', fileName: 'legacy.csv', status: 'validated', sourceRows: 1, validRows: 1, duplicateRows: 0, errorRows: 0, loadedRows: 0, createdBy: 'u1', createdAt: '' }, problems: [] },
    });
    const { container } = renderWithApp(<ImportWizard />, { path: '/import' });
    const csv = new File(['Risk,Department,Category,Owner\nCash van robbed,FIN,OPS,a@b.in\n'], 'legacy.csv', { type: 'text/csv' });
    await screen.findByRole('button', { name: 'Choose a CSV file' });
    await userEvent.upload(screen.getByTestId('import-file'), csv);
    expect(await screen.findByText('legacy.csv: 1 row, 4 columns.')).toBeInTheDocument();
    expect(screen.getByRole('combobox', { name: 'What column Risk becomes' })).toHaveValue('title');
    expect(screen.getByRole('combobox', { name: 'What column Category becomes' })).toHaveValue('categoryCode');
    expect(await axeViolations(container)).toEqual([]);
    await userEvent.click(screen.getByRole('button', { name: 'Check the file' }));
    expect(await screen.findByRole('button', { name: 'Load 1 row' })).toBeInTheDocument();
    expect(sent).toMatchObject({ target: 'risk', fileName: 'legacy.csv', rows: [{ Risk: 'Cash van robbed' }], mapping: { Risk: 'title', Department: 'orgUnitCode', Category: 'categoryCode', Owner: 'ownerEmail' } });
  });
});
