/**
 * Permission matrix: every route in the OpenAPI document, called by three people who should see
 * none of tenant A's protected records:
 *   - an administrator of another tenant (B), with every permission there,
 *   - an employee of A (incident reporting only),
 *   - a risk owner of A's HR unit, looking at Finance records.
 * Path ids are filled with real tenant-A (Finance) records. Properties checked for every response:
 *   1. never a 5xx,
 *   2. no 2xx body contains an id of a record that person may not see,
 *   3. no change (2xx on POST/PUT/PATCH/DELETE) to a protected record.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildOpenApi } from '../src/bootstrap.js';
import { activeRisk, approvedAssessment, assign, newControl, controlWorld, newTenant, newUser, roleId, startApp, type ControlWorld, type TestApp, type TestTenant } from './helpers.js';

let t: TestApp;
let w: ControlWorld;
let other: TestTenant;
let employee: { id: string; token: string };
const ids: Record<string, string> = {};

beforeAll(async () => {
  t = await startApp({ RATE_LIMIT_IP_PER_MIN: '100000', RATE_LIMIT_USER_PER_MIN: '100000', RATE_LIMIT_TENANT_PER_MIN: '100000' });
  w = await controlWorld(t, 'mtx');
  other = await newTenant(t, 'mtxb');
  employee = await newUser(t, w.ten, w.fin, 'Employee');
  await assign(t, w.ten, employee.id, await roleId(t, w.ten, 'EMPLOYEE'), w.fin);
  const risk = await activeRisk(t, w, 'Matrix risk in Finance');
  ids.risk = risk.id;
  ids.assessment = (await approvedAssessment(t, w, risk.id, 'residual', 3, 3)).id;
  ids.control = (await newControl(t, w, 'Matrix control')).id;
  ids.issue = (await t.http.post('/v1/issues').set(w.ten.auth(w.manager.token)).send({ title: 'Matrix issue', severity: 'high', orgUnitId: w.fin, ownerId: w.owner.id }).expect(201)).body.id;
  ids.action = (await t.http.post(`/v1/risks/${risk.id}/action-plans`).set(w.ten.auth(w.manager.token)).send({ title: 'Matrix action', ownerId: w.owner.id, dueDate: '2027-06-30' }).expect(201)).body.id;
  ids.indicator = (await t.http.post('/v1/indicators').set(w.ten.auth(w.manager.token)).send({ code: 'MTX_KRI', kind: 'KRI', name: 'Matrix KRI', orgUnitId: w.fin, unit: 'n', frequency: 'monthly', direction: 'higher_is_worse', amber: 1, red: 2, ownerId: w.owner.id }).expect(201)).body.id;
  ids.incident = (await t.http.post('/v1/incidents/intake').set(w.ten.auth(w.owner.token)).send({ title: 'Matrix incident', orgUnitId: w.fin }).expect(201)).body.id;
  ids.document = (await t.http.post('/v1/documents').set(w.ten.auth(w.owner.token)).field('objectType', 'RISK').field('objectId', risk.id).field('title', 'Matrix evidence')
    .attach('file', Buffer.from('matrix'), { filename: 'm.txt', contentType: 'text/plain' }).expect(201)).body.id;
  ids.appetite = (await t.http.post('/v1/appetite').set(w.ten.auth(w.manager.token)).send({ orgUnitId: w.fin, statement: 'Matrix appetite statement', toleranceScore: 20 }).expect(201)).body.id;
  ids.webhook = (await t.http.post('/v1/webhooks').set(w.ten.auth()).send({ url: 'https://example.com/hook', eventTypes: ['*'] }).expect(201)).body.id;
  ids.user = w.owner.id;
  ids.orgUnit = w.fin;
});
afterAll(() => t.close());

/** Which A record fills a path, by the resource segment in front of the parameter. */
function fill(path: string): string | null {
  if (/\{token\}/.test(path) || path.startsWith('/v1/platform') || path.startsWith('/health') || path === '/metrics') return null;
  const by: Record<string, string> = {
    risks: ids.risk!, assessments: ids.assessment!, controls: ids.control!, issues: ids.issue!, 'action-plans': ids.action!, indicators: ids.indicator!,
    incidents: ids.incident!, documents: ids.document!, appetite: ids.appetite!, webhooks: ids.webhook!, users: ids.user!, 'org-units': ids.orgUnit!,
  };
  return path
    .replace(/\/([a-z-]+)\/\{(id|riskId|controlId)\}/g, (_, seg: string, p: string) => `/${seg}/${p === 'riskId' ? ids.risk : p === 'controlId' ? ids.control : (by[seg] ?? '01900000-0000-7000-8000-00000000dead')}`)
    .replace('{objectType}', 'RISK').replace('{type}', 'risk_register').replace('{format}', 'xlsx')
    .replace(/\{\w+\}/g, '01900000-0000-7000-8000-00000000dead');
}

interface Finding { who: string; method: string; path: string; status: number; problem: string }

describe('route × role permission matrix', () => {
  it('leaks nothing, changes nothing and never fails with a 5xx', async () => {
    const spec = buildOpenApi(t.app) as unknown as { paths: Record<string, Record<string, unknown>> };
    const routes = Object.entries(spec.paths).flatMap(([p, ops]) => Object.keys(ops).filter((m) => ['get', 'post', 'put', 'patch', 'delete'].includes(m)).map((m) => ({ path: p, method: m })));
    const finance = [ids.risk, ids.assessment, ids.control, ids.issue, ids.action, ids.indicator, ids.incident, ids.document, ids.appetite];
    const people = [
      // Another tenant's administrator must see nothing at all of tenant A.
      { who: 'other-tenant admin', auth: other.auth(), secret: [...finance, ids.webhook, ids.user, ids.orgUnit, w.ten.tenantId] },
      // An employee may report incidents; Finance records, users and settings stay out of reach.
      { who: 'employee', auth: w.ten.auth(employee.token), secret: [...finance, ids.webhook] },
      // An HR risk owner must not see Finance records.
      { who: 'HR risk owner', auth: w.ten.auth(w.hrOwner.token), secret: [...finance, ids.webhook] },
    ];
    const findings: Finding[] = [];
    let calls = 0;
    for (const r of routes) {
      const path = fill(r.path);
      if (!path) continue;
      for (const p of people) {
        let req = t.http[r.method as 'get'](path).set(p.auth);
        if (r.method !== 'get' && r.method !== 'delete') req = req.send({});
        const res = await req;
        calls++;
        const where = { who: p.who, method: r.method.toUpperCase(), path: r.path, status: res.status };
        if (res.status >= 500) findings.push({ ...where, problem: `server error: ${JSON.stringify(res.body).slice(0, 200)}` });
        if (res.status >= 200 && res.status < 300) {
          const text = typeof res.body === 'object' ? JSON.stringify(res.body) : String(res.text ?? '');
          const leaked = p.secret.filter((s) => s && text.includes(s!));
          if (leaked.length) findings.push({ ...where, problem: `response contains protected ids (${leaked.length})` });
          if (r.method !== 'get' && /\{(id|riskId|controlId)\}/.test(r.path)) findings.push({ ...where, problem: 'changed a protected record' });
        }
      }
    }
    expect(calls).toBeGreaterThan(400);
    expect(findings).toEqual([]);
  }, 120_000);
});
