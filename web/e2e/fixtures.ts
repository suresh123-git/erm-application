import { readFileSync } from 'node:fs';
import { test as base, expect, type Page } from '@playwright/test';
import { AUTH_FILE } from './global-setup';

export type Person = 'admin' | 'cro' | 'riskManager' | 'compliance' | 'auditor' | 'board' | 'finOwner' | 'itOwner' | 'tester' | 'employee' | 'tprm' | 'bcm' | 'opsHead' | 'security' | 'cae' | 'intAuditor' | 'policyMgr' | 'auditChair' | 'extAuditor' | 'projectMgr' | 'esgMgr' | 'admin2' | 'sbxAdmin';
export type OperatorPerson = 'opAdmin' | 'opOperator' | 'opViewer';
interface Sandbox {
  tenantId: string;
  code: string;
  users: Record<string, { id: string; email: string }>;
  tokens: Record<Person, string>;
  vendorInvite?: string;
}
export const sandbox = (): Sandbox => JSON.parse(readFileSync(AUTH_FILE, 'utf8')) as Sandbox;

/** Signs the page in as one sandbox person (development sign-in), and fails the test on any page error. */
export const test = base.extend<{ as: (who: Person) => Promise<Page>; asOperator: (who: OperatorPerson) => Promise<Page>; problems: string[] }>({
  problems: async ({}, use) => {
    await use([]);
  },
  as: async ({ browser, problems }, use) => {
    const opened: { close: () => Promise<void> }[] = [];
    await use(async (who) => {
      const ctx = await browser.newContext();
      opened.push(ctx);
      const token = sandbox().tokens[who];
      await ctx.addInitScript((t) => {
        try {
          sessionStorage.setItem('erm.devToken', t);
        } catch {
          /* storage blocked: the app falls back to memory */
        }
      }, token);
      const page = await ctx.newPage();
      page.on('pageerror', (e) => problems.push(`${who}: ${e.message}`));
      // A blocked script, style or request under the content security policy is a failure too.
      page.on('console', (m) => {
        if (m.type() === 'error' && /Content Security Policy|Refused to/.test(m.text())) problems.push(`${who}: ${m.text()}`);
      });
      page.on('response', (r) => {
        if (r.status() >= 500 && r.url().includes('/v1/')) problems.push(`${who}: ${r.status()} ${r.request().method()} ${new URL(r.url()).pathname}`);
      });
      return page;
    });
    for (const c of opened) await c.close();
    expect(problems, 'page errors or server errors').toEqual([]);
  },
  /** Signs the page in to the operator console only: no staff token, so nothing can lean on one. */
  asOperator: async ({ browser, problems }, use) => {
    const opened: { close: () => Promise<void> }[] = [];
    await use(async (who) => {
      const ctx = await browser.newContext();
      opened.push(ctx);
      await ctx.addInitScript((t) => {
        try {
          sessionStorage.setItem('erm.operator.dev-token', t);
        } catch {
          /* storage blocked */
        }
      }, (sandbox().tokens as Record<string, string>)[who]!);
      const page = await ctx.newPage();
      page.on('pageerror', (e) => problems.push(`${who}: ${e.message}`));
      page.on('response', (r) => {
        if (r.status() >= 500 && r.url().includes('/v1/')) problems.push(`${who}: ${r.status()} ${r.request().method()} ${new URL(r.url()).pathname}`);
        // The console must never call staff routes.
        if (r.url().includes('/v1/') && !new URL(r.url()).pathname.startsWith('/v1/platform/')) problems.push(`${who}: called ${new URL(r.url()).pathname}`);
      });
      return page;
    });
    for (const c of opened) await c.close();
    expect(problems, 'page errors, server errors or staff calls').toEqual([]);
  },
});
export { expect };

/** Calls the API directly as a person, for setup the test isn't about. */
export async function apiAs(who: Person, method: string, path: string, body?: unknown) {
  const base = process.env.E2E_API_URL ?? 'http://localhost:3000';
  const res = await fetch(new URL(path, base), {
    method,
    headers: { authorization: `Bearer ${sandbox().tokens[who]}`, 'content-type': 'application/json', 'idempotency-key': crypto.randomUUID() },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null, etag: res.headers.get('etag') };
}
