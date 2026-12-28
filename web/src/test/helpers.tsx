import { QueryClientProvider } from '@tanstack/react-query';
import { render } from '@testing-library/react';
import axe from 'axe-core';
import type { ReactNode } from 'react';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { vi } from 'vitest';
import { makeQueryClient } from '../app/App';
import { configureAuth } from '../api/client';
import { PermissionProvider } from '../perm/permissions';
import { ThemeProvider } from '../theme/theme';
import { ToastProvider } from '../ui/Misc';

export type Route = (url: URL, init: Request) => unknown | Response | Promise<unknown | Response>;

/** Stubs fetch with a table of path → JSON body (or Response). Unknown paths answer 404 problem details. */
export function mockApi(routes: Record<string, Route | unknown>) {
  const calls: Request[] = [];
  const fn = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const req = input instanceof Request ? input : new Request(String(input), init);
    calls.push(req);
    const url = new URL(req.url);
    // A method-specific route ("POST /v1/x") wins over a plain path, which answers GET only.
    const key = Object.keys(routes).find((k) => k === `${req.method} ${url.pathname}`) ?? (req.method === 'GET' ? Object.keys(routes).find((k) => k === url.pathname) : undefined);
    if (!key) return new Response(JSON.stringify({ code: 'not_found', detail: 'Not found' }), { status: 404, headers: { 'content-type': 'application/problem+json' } });
    const r = routes[key];
    const out = typeof r === 'function' ? await (r as Route)(url, req) : r;
    return out instanceof Response ? out : new Response(JSON.stringify(out), { status: 200, headers: { 'content-type': 'application/json' } });
  });
  vi.stubGlobal('fetch', fn);
  configureAuth(async () => 'test-token', () => {});
  return { fn, calls };
}

export function renderWithApp(ui: ReactNode, { path = '/', withPermissions = true, route = '*' } = {}) {
  const client = makeQueryClient();
  client.setDefaultOptions({ queries: { retry: false, staleTime: Infinity } });
  const router = createMemoryRouter([{ path: route, element: withPermissions ? <PermissionProvider>{ui}</PermissionProvider> : ui }], { initialEntries: [path] });
  return render(
    <ThemeProvider>
      <QueryClientProvider client={client}>
        <ToastProvider>
          <RouterProvider router={router} />
        </ToastProvider>
      </QueryClientProvider>
    </ThemeProvider>,
  );
}

/** Runs axe on a container and returns readable violations. Colour contrast is checked separately (jsdom can't compute styles). */
export async function axeViolations(container: Element) {
  const r = await axe.run(container, { rules: { 'color-contrast': { enabled: false }, region: { enabled: false } } });
  return r.violations.map((v) => `${v.id}: ${v.help} (${v.nodes.map((n) => n.target.join(' ')).join(', ')})`);
}

export const ME = {
  user: { id: 'u1', idpSubject: 's', email: 'asha@acme.example', name: 'Asha Rao', orgUnitId: 'o1', status: 'active', version: 1 },
  tenant: { id: 't1', code: 'acme', name: 'Acme Bank', region: 'in' },
};

export const SETTINGS = {
  id: 't1',
  code: 'acme',
  name: 'Acme Bank',
  region: 'in',
  timeZone: 'Asia/Kolkata',
  fiscalYearStartMonth: 4,
  status: 'active',
  calendar: { today: '2026-12-23', timeZone: 'Asia/Kolkata', quarter: '2026-Q3', half: '2026-H2', year: '2026-FY', fiscalYearStartMonth: 4 },
};

export const perm = (object: string, activity: string, tenantWide = true) => ({ object, activity, scopeOrgId: 'o1', includeChildren: true, tenantWide });
