// Performance test: seeds a large tenant (ops/perf/seed.sql) and times the heaviest read paths through
// the API. Usage (API running in AUTH_MODE=dev):
//   BASE_URL=... PLATFORM_API_KEY=... AUTH_DEV_SECRET=... DATABASE_OWNER_URL=... node --experimental-strip-types ops/perf/run.ts
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { SignJWT } from 'jose';

const base = process.env.BASE_URL ?? 'http://localhost:3000';
const { PLATFORM_API_KEY: pk, AUTH_DEV_SECRET: secret, DATABASE_OWNER_URL: ownerUrl } = process.env;
if (!pk || !secret || !ownerUrl) throw new Error('PLATFORM_API_KEY, AUTH_DEV_SECRET and DATABASE_OWNER_URL are required');
const code = `perf-${Date.now().toString(36)}`;
// The server closes idle keep-alive sockets after 5 s (longer than the seed takes): retry once on a dropped socket.
const call = async (url: URL, init: RequestInit) => {
  try {
    return await fetch(url, init);
  } catch {
    return fetch(url, init);
  }
};
const j = async (method: string, path: string, h: Record<string, string>, body?: unknown) => {
  const r = await call(new URL(path, base), { method, headers: { 'content-type': 'application/json', ...h }, body: body ? JSON.stringify(body) : undefined });
  if (!r.ok) throw new Error(`${method} ${path}: ${r.status} ${await r.text()}`);
  return r.json();
};
const t = await j('POST', '/v1/platform/tenants', { 'x-platform-key': pk }, { code, name: code, admin: { idpSubject: `admin@${code}`, email: `admin@${code}.example`, name: 'Perf admin' } });
const tok = (sub: string) => new SignJWT({ tid: t.tenant.id }).setProtectedHeader({ alg: 'HS256' }).setSubject(sub).setIssuer('erm-dev').setAudience('erm-api').setIssuedAt().setExpirationTime('2h').sign(new TextEncoder().encode(secret));
const admin = { authorization: `Bearer ${await tok(`admin@${code}`)}` };

let s = Date.now();
execFileSync('psql', [ownerUrl, '-q', '-v', `tenant=${t.tenant.id}`, '-v', `owner=${t.adminUserId}`, '-v', `root=${t.rootOrgUnitId}`, '-f', new URL('./seed.sql', import.meta.url).pathname], { stdio: 'inherit' });
const seedSeconds = (Date.now() - s) / 1000;

// A unit-scoped risk owner: sees one of the 20 units.
const units = (await j('GET', '/v1/org-units', admin)) as { items?: { id: string; code: string }[] } | { id: string; code: string }[];
const list = Array.isArray(units) ? units : (units.items ?? []);
const unit = list.find((u) => u.code === 'PERF01')!;
const roles = (await j('GET', '/v1/roles', admin)) as { id: string; code: string }[];
const owner = await j('POST', '/v1/users', admin, { idpSubject: `owner@${code}`, email: `owner@${code}.example`, name: 'Unit owner', orgUnitId: unit.id });
await j('POST', '/v1/role-assignments', admin, { userId: owner.id, roleId: roles.find((r) => r.code === 'RISK_OWNER')!.id, scopeOrgId: unit.id, includeChildren: true });
const unitOwner = { authorization: `Bearer ${await tok(`owner@${code}`)}` };

async function time(name: string, path: string, h: Record<string, string>, n = 20, method = 'GET', body?: unknown) {
  const ms: number[] = [];
  let bytes = 0;
  for (let i = 0; i < n + 2; i++) {
    const t0 = performance.now();
    const r = await call(new URL(path, base), { method, headers: { 'content-type': 'application/json', ...h }, body: body ? JSON.stringify(body) : undefined });
    const buf = await r.arrayBuffer();
    if (!r.ok) throw new Error(`${name}: ${r.status} ${Buffer.from(buf).toString().slice(0, 200)}`);
    if (i >= 2) ms.push(performance.now() - t0); // first two are warm-up
    bytes = buf.byteLength;
  }
  ms.sort((a, b) => a - b);
  const q = (p: number) => ms[Math.min(ms.length - 1, Math.floor(p * ms.length))]!;
  return { name, n, p50: Math.round(q(0.5)), p95: Math.round(q(0.95)), max: Math.round(ms.at(-1)!), kb: Math.round(bytes / 1024) };
}

const rows = [
  await time('Risk list, first page (tenant-wide)', '/v1/risks?limit=50', admin),
  await time('Risk list, first page (one unit)', '/v1/risks?limit=50', unitOwner),
  await time('Heatmap, residual (tenant-wide)', '/v1/reports/heatmap', admin),
  await time('Heatmap, residual (one unit)', '/v1/reports/heatmap', unitOwner),
  await time('Heatmap cell drill-down', '/v1/reports/heatmap/cell?likelihood=5&impact=5', admin),
  await time('CRO dashboard', '/v1/dashboards/cro', admin),
  await time('Risk-owner dashboard', '/v1/dashboards/risk-owner', unitOwner),
  await time('Issue ageing', '/v1/issues/ageing', admin),
  await time('Risk register export, XLSX (10k rows)', '/v1/reports/exports/risk_register/xlsx', admin, 3),
  await time('Board pack assembly (freeze)', '/v1/board-packs', admin, 1, 'POST', { period: `${new Date().getUTCFullYear()}-FY` }),
];
const counts = execFileSync('psql', [ownerUrl, '-At', '-c', `SELECT (SELECT count(*) FROM risk WHERE tenant_id = '${t.tenant.id}') || ' risks, ' || (SELECT count(*) FROM risk_score_ledger WHERE tenant_id = '${t.tenant.id}') || ' ledger rows'`]).toString().trim();
const md = [
  `# Performance run ${new Date().toISOString().slice(0, 16)}Z`, '',
  `Tenant ${code}: ${counts}. Seeded in ${seedSeconds.toFixed(0)} s.`, '',
  '| Request | Runs | p50 ms | p95 ms | max ms | Size KB |', '|---|---|---|---|---|---|',
  ...rows.map((r) => `| ${r.name} | ${r.n} | ${r.p50} | ${r.p95} | ${r.max} | ${r.kb} |`),
].join('\n');
writeFileSync(new URL(`./results-${new Date().toISOString().slice(0, 10)}.md`, import.meta.url), `${md}\n`);
console.log(md);
