import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';
import type { AppConfig } from '../../auth/config';
import { axeViolations, mockApi, renderWithApp } from '../../test/helpers';
import { AuditPage, OperatorRoot, OperatorsPage, TenantPage } from './Operator';

const DEV: AppConfig = {
  authMode: 'dev',
  oidc: { authority: '', clientId: 'erm-web', scope: 'openid' },
  operator: { authority: '', clientId: 'erm-operator-console', scope: 'openid' },
  productName: 'Meridian',
};
const me = (role: 'viewer' | 'operator' | 'admin') => ({ kind: 'operator', id: `op-${role}`, name: `Asha (${role})`, email: 'asha@ops.example', role });
const TENANT = {
  id: 't1',
  code: 'acme',
  name: 'Acme Bank',
  region: 'in',
  tier: 'pooled',
  dbCluster: 'shared',
  moveState: null,
  kind: 'production',
  parentTenantId: null,
  status: 'active',
  statusReason: null as string | null,
  timeZone: 'Asia/Kolkata',
  fiscalYearStartMonth: 4,
  limits: {},
  createdAt: '2026-12-01T06:00:00Z',
};
const tenantRoutes = (role: 'viewer' | 'operator' | 'admin', tenant = TENANT) => ({
  '/v1/platform/me': me(role),
  '/v1/platform/tenants': [tenant],
  '/v1/platform/tenants/t1/moves': { dbCluster: 'shared', tier: 'pooled', moveState: null, moves: [] },
  '/v1/platform/audit': [],
});
const bodyOf = async (api: ReturnType<typeof mockApi>, method: string, path: string) =>
  api.calls
    .find((c) => c.method === method && new URL(c.url).pathname === path)!
    .clone()
    .json();

afterEach(() => sessionStorage.clear());

describe('operator console sign-in', () => {
  it('explains a refusal for a token without a second factor, and never shows the console', async () => {
    sessionStorage.setItem('erm.operator.dev-token', 'x.e30.y');
    mockApi({
      '/v1/platform/me': new Response(JSON.stringify({ status: 401, code: 'mfa_required', title: 'Unauthorized', detail: 'Operators must sign in with a second factor' }), {
        status: 401,
        headers: { 'content-type': 'application/problem+json' },
      }),
    });
    const { container } = renderWithApp(<OperatorRoot config={DEV} />, { path: '/operator', withPermissions: false });
    expect(await screen.findByRole('heading', { name: 'A second factor is needed' })).toBeInTheDocument();
    expect(screen.queryByRole('navigation', { name: 'Operations' })).not.toBeInTheDocument();
    expect(await axeViolations(container)).toEqual([]);
  });

  it('asks for an operator sign-in when there is no operator session, whatever the staff session', async () => {
    mockApi({});
    renderWithApp(<OperatorRoot config={DEV} />, { path: '/operator', withPermissions: false });
    expect(await screen.findByRole('heading', { name: 'Operator sign-in' })).toBeInTheDocument();
  });
});

describe('tenant actions follow the operator role', () => {
  it('shows a viewer no changes at all', async () => {
    mockApi(tenantRoutes('viewer'));
    renderWithApp(<TenantPage />, { path: '/operator/tenants/t1', route: '/operator/tenants/:id', withPermissions: false });
    expect(await screen.findByText('You have the viewer role, so you can see but not change this tenant.')).toBeInTheDocument();
    for (const name of ['Suspend', 'Change limits', 'Close', 'New sandbox']) expect(screen.queryByRole('button', { name })).not.toBeInTheDocument();
  });

  it('lets an operator suspend with a reason but not close', async () => {
    const api = mockApi({ ...tenantRoutes('operator'), 'POST /v1/platform/tenants/t1/status': { ...TENANT, status: 'suspended' } });
    const { container } = renderWithApp(<TenantPage />, { path: '/operator/tenants/t1', route: '/operator/tenants/:id', withPermissions: false });
    await userEvent.click(await screen.findByRole('button', { name: 'Suspend' }));
    expect(screen.queryByRole('button', { name: 'Close' })).not.toBeInTheDocument();
    const d = await screen.findByRole('dialog');
    await userEvent.click(within(d).getByRole('button', { name: 'Suspend' }));
    expect(within(d).getByText('Give a reason of at least 5 characters.')).toBeInTheDocument();
    await userEvent.type(within(d).getByRole('textbox', { name: /^Reason/ }), 'Ticket OPS-2291');
    await userEvent.click(within(d).getByRole('button', { name: 'Suspend' }));
    expect(await bodyOf(api, 'POST', '/v1/platform/tenants/t1/status')).toEqual({ status: 'suspended', reason: 'Ticket OPS-2291' });
    expect(await axeViolations(container)).toEqual([]);
  });

  it('makes an admin type the code before purging a closed tenant', async () => {
    const api = mockApi({ ...tenantRoutes('admin', { ...TENANT, status: 'closed', statusReason: 'Contract ended' }), 'POST /v1/platform/tenants/t1/purge': { purged: true } });
    renderWithApp(<TenantPage />, { path: '/operator/tenants/t1', route: '/operator/tenants/:id', withPermissions: false });
    await userEvent.click(await screen.findByRole('button', { name: 'Purge' }));
    const d = await screen.findByRole('dialog');
    await userEvent.type(within(d).getByRole('textbox', { name: /^Type acme/ }), 'acm');
    await userEvent.click(within(d).getByRole('button', { name: 'Purge for good' }));
    expect(within(d).getByText('Type acme exactly.')).toBeInTheDocument();
    expect(api.calls.some((c) => c.method === 'POST')).toBe(false);
    await userEvent.type(within(d).getByRole('textbox', { name: /^Type acme/ }), 'e');
    await userEvent.click(within(d).getByRole('button', { name: 'Purge for good' }));
    expect(await bodyOf(api, 'POST', '/v1/platform/tenants/t1/purge')).toEqual({ confirmCode: 'acme' });
  });
});

describe('operator accounts and the trail', () => {
  it('never offers a change to your own account', async () => {
    mockApi({
      '/v1/platform/me': me('admin'),
      '/v1/platform/operators': [
        {
          id: 'op-admin',
          subject: 's1',
          email: 'asha@ops.example',
          name: 'Asha (admin)',
          role: 'admin',
          status: 'active',
          createdBy: 'platform key',
          createdAt: '2026-12-01T06:00:00Z',
          updatedAt: '2026-12-01T06:00:00Z',
          disabledAt: null,
          lastSeenAt: null,
          version: 1,
        },
        {
          id: 'op-2',
          subject: 's2',
          email: 'ravi@ops.example',
          name: 'Ravi Iyer',
          role: 'viewer',
          status: 'active',
          createdBy: 'asha@ops.example',
          createdAt: '2026-12-01T06:00:00Z',
          updatedAt: '2026-12-01T06:00:00Z',
          disabledAt: null,
          lastSeenAt: null,
          version: 1,
        },
      ],
    });
    const { container } = renderWithApp(<OperatorsPage />, { withPermissions: false });
    expect(await screen.findByRole('button', { name: 'Change Ravi Iyer' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Change Asha (admin)' })).not.toBeInTheDocument();
    expect(await axeViolations(container)).toEqual([]);
  });

  it('says a refused attempt was only tried, and which role it needed', async () => {
    mockApi({
      '/v1/platform/me': me('viewer'),
      '/v1/platform/audit': [
        {
          seq: 2,
          id: 'a2',
          at: '2026-12-28T07:00:00Z',
          actorKind: 'operator',
          actorId: 'op-1',
          actorName: 'Ravi Iyer',
          action: 'POST /v1/platform/tenants/:id/status',
          outcome: 'refused',
          targetId: 't1',
          detail: { need: 'admin', status: 'closed' },
          requestId: null,
        },
        {
          seq: 1,
          id: 'a1',
          at: '2026-12-28T06:00:00Z',
          actorKind: 'platform_key',
          actorId: null,
          actorName: 'Platform key',
          action: 'POST /v1/platform/tenants',
          outcome: 'done',
          targetId: null,
          detail: { body: { code: 'acme' } },
          requestId: null,
        },
      ],
    });
    renderWithApp(<AuditPage />, { withPermissions: false });
    expect(await screen.findByText('Tried to close the tenant (needs the admin role)')).toBeInTheDocument();
    expect(screen.getByText('Created tenant acme')).toBeInTheDocument();
    expect(screen.getByText(/Platform key · automation/)).toBeInTheDocument();
  });
});
