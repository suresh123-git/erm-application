import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { ME, mockApi, perm, SETTINGS } from '../test/helpers';
import { App } from './App';
import type { AppConfig } from '../auth/config';
import { serviceState } from '../api/service-state';

const DEV: AppConfig = { authMode: 'dev', oidc: { authority: '', clientId: 'erm-web', scope: 'openid' }, operator: { authority: '', clientId: 'erm-operator-console', scope: 'openid' }, productName: 'Meridian' };
const b64 = (o: object) => btoa(JSON.stringify(o)).replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');
const token = (exp: number) => `${b64({ alg: 'HS256' })}.${b64({ sub: 's', tid: 't1', exp })}.sig`;

function backend(perms = [perm('RISK', 'DISPLAY'), perm('VENDOR', 'DISPLAY')]) {
  return mockApi({
    '/v1/me': ME,
    '/v1/me/permissions': perms,
    '/v1/tenant/settings': SETTINGS,
    '/v1/dashboards/risk-owner': { risks: [], actions: [], indicators: [], issues: [], approvalsWaiting: 0 },
    '/v1/inbox': { approvals: [], myRequests: [] },
    '/v1/reports/heatmap': { scoreType: 'residual', likelihoodLevels: 5, impactLevels: 5, bands: [], cells: [], total: 0, unplotted: 0 },
  });
}

describe('app shell and sign-in', () => {
  it('sends signed-out visitors to sign-in and back after a development token', async () => {
    backend();
    window.history.pushState({}, '', '/projects');
    render(<App config={DEV} />);
    expect(await screen.findByRole('heading', { name: 'Development sign-in' })).toBeInTheDocument();

    await userEvent.type(screen.getByRole('textbox', { name: /Development token/ }), 'not a token');
    await userEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    expect(screen.getByText(/doesn’t look like a token/)).toBeInTheDocument();

    await userEvent.clear(screen.getByRole('textbox', { name: /Development token/ }));
    await userEvent.type(screen.getByRole('textbox', { name: /Development token/ }), token(Math.floor(Date.now() / 1000) + 3600));
    await userEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    expect(await screen.findByRole('heading', { level: 1, name: 'Projects' })).toBeInTheDocument();
  });

  it('says why a signed-in account can’t open the workspace', async () => {
    const problem = (status: number, code: string) => () =>
      new Response(JSON.stringify({ code, detail: 'refused' }), { status, headers: { 'content-type': 'application/problem+json' } });
    for (const [status, code, heading, button] of [
      [403, 'user_not_provisioned', 'You don’t have access to this workspace yet', 'Sign out'],
      [403, 'user_inactive', 'Your access has been turned off', 'Sign out'],
      [401, 'mfa_required', 'A second factor is needed', 'Sign in again'],
    ] as const) {
      mockApi({ '/v1/me': problem(status, code), '/v1/me/permissions': problem(status, code) });
      sessionStorage.setItem('erm.devToken', token(Math.floor(Date.now() / 1000) + 3600));
      window.history.pushState({}, '', '/');
      const view = render(<App config={DEV} />);
      expect(await screen.findByRole('heading', { level: 1, name: heading })).toBeInTheDocument();
      expect(screen.getByRole('button', { name: button })).toBeInTheDocument();
      expect(screen.queryByRole('navigation', { name: 'Main' })).not.toBeInTheDocument();
      view.unmount();
      sessionStorage.clear();
    }
  });

  it('names the workspace and provider before handing over to it', async () => {
    mockApi({});
    window.history.pushState({}, '', '/signin?reason=expired');
    const config: AppConfig = {
      ...DEV,
      authMode: 'oidc',
      oidc: { authority: 'https://login.example.com', clientId: 'erm-web', scope: 'openid' },
      workspace: { name: 'Acme Financial', provider: 'Microsoft Entra ID', help: 'it-help@acme.example' },
    };
    render(<App config={config} />);
    expect(await screen.findByRole('heading', { level: 1, name: 'Sign in to Acme Financial' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Continue with Microsoft Entra ID' })).toBeInTheDocument();
    expect(screen.getByText(/Your session ended/).closest('[role=status]')).toBeInTheDocument();
    expect(screen.getByText(/Meridian never sees them/)).toBeInTheDocument();
    expect(screen.getByText(/it-help@acme.example/)).toBeInTheDocument();
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
  });

  it('rejects an expired development token', async () => {
    backend();
    window.history.pushState({}, '', '/');
    render(<App config={DEV} />);
    await userEvent.type(await screen.findByRole('textbox', { name: /Development token/ }), token(1000));
    await userEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    expect(screen.getByText(/has expired/)).toBeInTheDocument();
  });

  it('shows only the areas the user may open', async () => {
    backend([perm('RISK', 'DISPLAY'), perm('VENDOR', 'DISPLAY')]);
    sessionStorage.setItem('erm.devToken', token(Math.floor(Date.now() / 1000) + 3600));
    window.history.pushState({}, '', '/');
    render(<App config={DEV} />);
    const nav = await screen.findByRole('navigation', { name: 'Main' });
    expect(await screen.findByRole('link', { name: 'Risks' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Vendors' })).toBeInTheDocument();
    expect(nav).not.toHaveTextContent('Controls');
    expect(nav).not.toHaveTextContent('Administration');
    expect(screen.getByRole('link', { name: 'Home' })).toHaveAttribute('aria-current', 'page');
  });

  it('switches theme from the account menu and keeps it per user', async () => {
    backend();
    sessionStorage.setItem('erm.devToken', token(Math.floor(Date.now() / 1000) + 3600));
    window.history.pushState({}, '', '/');
    render(<App config={DEV} />);
    await userEvent.click(await screen.findByRole('button', { name: 'Account and settings for Asha Rao Acme Bank' }));
    await userEvent.click(screen.getByRole('button', { name: 'Dark' }));
    expect(document.documentElement.dataset.theme).toBe('dark');
    expect(localStorage.getItem('erm.theme.u1')).toBe('dark');
    expect(screen.getByRole('button', { name: 'Dark' })).toHaveAttribute('aria-pressed', 'true');
  });

  it('shows a service banner and clears it on retry', async () => {
    backend();
    sessionStorage.setItem('erm.devToken', token(Math.floor(Date.now() / 1000) + 3600));
    window.history.pushState({}, '', '/');
    render(<App config={DEV} />);
    await screen.findByRole('navigation', { name: 'Main' });
    act(() => serviceState.raise('moving'));
    expect(await screen.findByText(/moving to its own database/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Try now' }));
    expect(screen.queryByText(/moving to its own database/)).toBeNull();
  });

  it('unknown paths show a not-found page inside the shell', async () => {
    backend();
    sessionStorage.setItem('erm.devToken', token(Math.floor(Date.now() / 1000) + 3600));
    window.history.pushState({}, '', '/nowhere');
    render(<App config={DEV} />);
    expect(await screen.findByText('This page doesn’t exist')).toBeInTheDocument();
  });
});
