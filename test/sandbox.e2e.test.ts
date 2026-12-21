import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Call, seedSandbox } from '../src/sandbox/sandbox.js';
import { env } from './env.js';
import { startApp, token, type TestApp } from './helpers.js';

let t: TestApp;
beforeAll(async () => {
  t = await startApp();
});
afterAll(() => t.close());

const call: Call = async (method, path, o = {}) => {
  let r = t.http[method.toLowerCase() as 'get'](path);
  if (o.token) r = r.set('authorization', `Bearer ${o.token}`);
  if (o.platformKey) r = r.set('x-platform-key', o.platformKey);
  if (o.ifMatch) r = r.set('if-match', o.ifMatch);
  const res = o.body === undefined ? await r : await r.send(o.body as object);
  return { status: res.status, body: res.body, etag: res.headers.etag };
};

describe('sandbox tenant for the frontend team', () => {
  it('seeds every role with realistic data reachable through the API', async () => {
    const s = await seedSandbox(call, { platformKey: env.platformKey, devSecret: env.devSecret });
    expect(Object.keys(s.users)).toHaveLength(9);
    const as = async (k: string) => ({ authorization: `Bearer ${await token(s.tenantId, s.users[k]!.idpSubject)}` });
    const cro = await t.http.get('/v1/dashboards/cro').set(await as('cro')).expect(200);
    expect(cro.body.topRisks).toHaveLength(6);
    expect(cro.body.pendingRegulatoryClocks.length).toBeGreaterThanOrEqual(1);
    const heat = await t.http.get('/v1/reports/heatmap').set(await as('riskManager')).expect(200);
    expect(heat.body.total).toBe(6);
    const packs = await t.http.get('/v1/board-packs').set(await as('board')).expect(200);
    expect(packs.body).toEqual([expect.objectContaining({ status: 'released' })]);
    const issues = await t.http.get('/v1/issues').set(await as('finOwner')).expect(200);
    expect(issues.body).toEqual([expect.objectContaining({ title: 'Call-back check skipped for urgent requests', status: 'open' })]);
  });
});
