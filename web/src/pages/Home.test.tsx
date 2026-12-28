import { screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { axeViolations, ME, mockApi, perm, renderWithApp, SETTINGS } from '../test/helpers';
import { HomePage } from './Home';

const today = new Date();
const iso = (days: number) => new Date(today.getTime() + days * 86_400_000).toISOString().slice(0, 10);

const DASH = {
  risks: [
    { id: 'r1', riskNo: 'R-1', title: 'Core banking outage', status: 'active', residualScore: '16', residualBand: 'HIGH', appetiteBreached: true },
    { id: 'r2', riskNo: 'R-2', title: 'Vendor concentration', status: 'active', residualScore: '9', residualBand: 'MEDIUM', appetiteBreached: false },
  ],
  actions: [
    { id: 'a1', actionNo: 'A-1', title: 'Second data centre failover test', dueDate: iso(-3), status: 'open', pctDone: 40, overdue: true },
    { id: 'a2', actionNo: 'A-2', title: 'Automate change approvals', dueDate: iso(60), status: 'open', pctDone: 0, overdue: false },
  ],
  indicators: [{ id: 'k1', code: 'KRI-1', name: 'Failed UPI payments', value: '0.8', status: 'red', periodEnd: iso(-20) }],
  issues: [],
  approvalsWaiting: 1,
};

const INBOX = {
  approvals: [
    { stepId: 's1', stepCode: 'residual_approval', slaDueAt: `${iso(0)}T10:00:00Z`, escalatedAt: null, createdAt: '', instanceId: 'i', objectType: 'RISK_ASSESSMENT', objectId: 'x', state: 'pending', orgUnitId: 'o1', startedBy: 'u2', onBehalfOf: null },
  ],
  myRequests: [],
};

const HEAT = {
  scoreType: 'residual',
  likelihoodLevels: 5,
  impactLevels: 5,
  bands: [
    { code: 'LOW', label: 'Low', min: 1, max: 4, color: '' },
    { code: 'MEDIUM', label: 'Medium', min: 5, max: 9, color: '' },
    { code: 'HIGH', label: 'High', min: 10, max: 16, color: '' },
    { code: 'CRITICAL', label: 'Critical', min: 17, max: 25, color: '' },
  ],
  cells: [
    { likelihood: 4, impact: 4, count: 2, maxScore: 16, band: 'HIGH' },
    { likelihood: 2, impact: 3, count: 1, maxScore: 6, band: 'MEDIUM' },
  ],
  total: 4,
  unplotted: 1,
};

function api(perms = [perm('RISK', 'DISPLAY')]) {
  return mockApi({
    '/v1/me': ME,
    '/v1/me/permissions': perms,
    '/v1/tenant/settings': SETTINGS,
    '/v1/dashboards/risk-owner': DASH,
    '/v1/inbox': INBOX,
    '/v1/reports/heatmap': HEAT,
  });
}

describe('Home', () => {
  it('greets the user and summarises what is waiting', async () => {
    api();
    renderWithApp(<HomePage />);
    expect(await screen.findByRole('heading', { level: 1, name: /Asha$/ })).toBeInTheDocument();
    expect(await screen.findByText(/3 things are waiting for you\. One of your risks sits above the appetite\./)).toBeInTheDocument();
  });

  it('lists what needs the user, most urgent first', async () => {
    api();
    renderWithApp(<HomePage />);
    await screen.findByText('Second data centre failover test');
    const table = screen.getByRole('table', { name: 'Needs you' });
    const rows = within(table).getAllByRole('row').slice(1);
    // Overdue action and red indicator are urgent; the approval due today follows; the action due in 60 days is left out.
    expect(rows.map((r) => r.textContent)).toEqual([
      expect.stringMatching(/Second data centre failover test.*3 days late/),
      expect.stringMatching(/Enter a value: Failed UPI payments/),
      expect.stringMatching(/Approve: Residual approval.*Today/),
    ]);
    expect(within(table).getByRole('link', { name: 'Update: Second data centre failover test' })).toBeInTheDocument();
  });

  it('places the risks the user can see on the terrain, and says what is unplaced', async () => {
    api();
    renderWithApp(<HomePage />);
    expect(await screen.findByRole('img', { name: /placed by residual likelihood and impact/ })).toBeInTheDocument();
    expect(screen.getByText(/1 risk has a score but no likelihood and impact/)).toBeInTheDocument();
  });

  it('hides the terrain from people who cannot see risks', async () => {
    api([]);
    renderWithApp(<HomePage />);
    await screen.findByRole('table', { name: 'Needs you' });
    expect(screen.queryByRole('heading', { name: 'Risks in your area' })).toBeNull();
  });

  it('has no accessibility violations once loaded', async () => {
    api();
    const { container } = renderWithApp(<HomePage />);
    await screen.findByRole('img', { name: /placed by residual/ });
    await screen.findByText('Second data centre failover test');
    expect(await axeViolations(container)).toEqual([]);
  });

  it('explains a failure and offers to try again', async () => {
    mockApi({
      '/v1/me': ME,
      '/v1/me/permissions': [],
      '/v1/tenant/settings': SETTINGS,
      '/v1/inbox': INBOX,
      '/v1/dashboards/risk-owner': () => new Response(JSON.stringify({ code: 'internal_error', detail: 'An unexpected error occurred', requestId: 'abc' }), { status: 500, headers: { 'content-type': 'application/problem+json' } }),
    });
    renderWithApp(<HomePage />);
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('An unexpected error occurred');
    expect(alert).toHaveTextContent('abc');
    expect(within(alert).getByRole('button', { name: 'Try again' })).toBeInTheDocument();
  });
});
