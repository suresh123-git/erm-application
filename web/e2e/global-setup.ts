import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
export const AUTH_FILE = resolve(dirname(fileURLToPath(import.meta.url)), '.auth/sandbox.json');
const PEOPLE = ['admin', 'cro', 'riskManager', 'compliance', 'auditor', 'board', 'finOwner', 'itOwner', 'tester', 'employee', 'tprm', 'bcm', 'opsHead', 'security', 'cae', 'intAuditor', 'policyMgr', 'auditChair', 'extAuditor', 'projectMgr', 'esgMgr', 'admin2'];

/**
 * Seeds a fresh sandbox tenant on the running API and mints a short-lived dev token for each person.
 * Keys come from the git-ignored .env (or the CI environment); tokens are written to a git-ignored file.
 */
export default async function globalSetup() {
  const env = { ...process.env };
  const node = (args: string[]) => execFileSync('node', ['--env-file-if-exists=.env', ...args], { cwd: root, env, encoding: 'utf8' });
  const code = `e2e-${Date.now().toString(36)}`;
  const seed = JSON.parse(node(['dist/scripts/seed-sandbox.js', code])) as { tenantId: string; code: string; users: Record<string, { id: string; email: string }>; vendorInvite?: string; sandboxTenantId?: string };
  const tokens: Record<string, string> = {};
  for (const p of PEOPLE) tokens[p] = node(['--experimental-strip-types', '--no-warnings', 'scripts/dev-token.ts', seed.tenantId, `${p}@${seed.code}`]).trim();
  // The sandbox copy's administrator is the production administrator's sign-in in the other tenant.
  if (seed.sandboxTenantId) tokens.sbxAdmin = node(['--experimental-strip-types', '--no-warnings', 'scripts/dev-token.ts', seed.sandboxTenantId, `admin@${seed.code}`]).trim();
  // Operators for the console (ADR-128): created with the shared key, then signed in as themselves.
  const envFile = resolve(root, '.env');
  const key = process.env.PLATFORM_API_KEY ?? (existsSync(envFile) ? /^PLATFORM_API_KEY=(.*)$/m.exec(readFileSync(envFile, 'utf8'))?.[1]?.trim() : undefined);
  const api = process.env.E2E_API_URL ?? 'http://localhost:3000';
  for (const [p, role, name] of [['opAdmin', 'admin', 'Priya Natarajan'], ['opOperator', 'operator', 'Arjun Mehra'], ['opViewer', 'viewer', 'Leela Thomas']] as const) {
    const subject = `${p}@${seed.code}.ops`;
    const res = await fetch(`${api}/v1/platform/operators`, { method: 'POST', headers: { 'x-platform-key': key ?? '', 'content-type': 'application/json' }, body: JSON.stringify({ subject, email: subject, name, role }) });
    if (res.status !== 201) throw new Error(`could not create operator ${p}: ${res.status}`);
    tokens[p] = node(['--experimental-strip-types', '--no-warnings', 'scripts/operator-token.ts', subject]).trim();
  }
  mkdirSync(dirname(AUTH_FILE), { recursive: true });
  writeFileSync(AUTH_FILE, JSON.stringify({ ...seed, tokens }), { mode: 0o600 });
}
