import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Db } from '../src/database/db.service.js';
import { IntegrationDispatcher } from '../src/integration/integration.module.js';
import { JobRunner } from '../src/ops/jobs.js';
import { env } from './env.js';
import { activeRisk, riskWorld, startApp, type RiskWorld, type TestApp } from './helpers.js';

// Two API servers on one database, with tight limits so failure modes are quick to reach.
let a: TestApp;
let b: TestApp;
let w: RiskWorld;
const METRICS_TOKEN = 'metrics-token-for-tests-0001';

beforeAll(async () => {
  const cfg = { RATE_LIMIT_USER_PER_MIN: '40', DB_LOCK_TIMEOUT_MS: '300', METRICS_TOKEN, INSTANCE_ID: 'server-a' };
  a = await startApp(cfg);
  b = await startApp({ ...cfg, INSTANCE_ID: 'server-b' });
  w = await riskWorld(t(), 'prd');
});
afterAll(async () => {
  await a.close();
  await b.close();
});
const t = () => a;
const uniq = () => `test-job-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
/** Fixed windows reset each minute: start rate-limit checks early in a minute so they cannot straddle it. */
async function freshMinute() {
  const s = new Date().getSeconds();
  if (s > 45) await new Promise((r) => setTimeout(r, (61 - s) * 1000));
}

describe('scheduled jobs across servers', () => {
  it('runs a slot once however many servers fire it', async () => {
    const name = uniq();
    let runs = 0;
    const work = async () => {
      runs++;
      await new Promise((r) => setTimeout(r, 200));
      return { ok: true };
    };
    const outcomes = await Promise.all([a.app.get(JobRunner).run(name, work), b.app.get(JobRunner).run(name, work), a.app.get(JobRunner).run(name, work)]);
    expect(runs).toBe(1);
    expect(outcomes.filter((o) => o === 'succeeded')).toHaveLength(1);
    expect(outcomes.filter((o) => o.startsWith('skipped'))).toHaveLength(2);
    const hist = await a.http.get(`/v1/platform/jobs?name=${name}`).set('x-platform-key', env.platformKey).expect(200);
    expect(hist.body).toEqual([expect.objectContaining({ name, status: 'succeeded', result: { ok: true } })]);
    await a.http.get('/v1/platform/jobs').expect(401);
  });

  it('never overlaps a run that is still alive, and takes over from a crashed one', async () => {
    const name = uniq();
    const db = a.app.get(Db);
    await db.global((q) => q.query("INSERT INTO job_run (name, slot, instance, heartbeat_at) VALUES ($1, now() - interval '10 minutes', 'server-x', now())", [name]));
    let ran = false;
    expect(await b.app.get(JobRunner).run(name, async () => (ran = true))).toBe('skipped_running');
    expect(ran).toBe(false);
    // The other server died: its heartbeat is older than the lease.
    await db.global((q) => q.query("UPDATE job_run SET heartbeat_at = now() - interval '20 minutes' WHERE name = $1", [name]));
    expect(await b.app.get(JobRunner).run(name, async () => (ran = true), { leaseSeconds: 600 })).toBe('succeeded');
    expect(ran).toBe(true);
    const rows = await db.global((q) => q.query<{ status: string }>('SELECT status FROM job_run WHERE name = $1 ORDER BY started_at', [name]));
    expect(rows.map((r) => r.status)).toEqual(['abandoned', 'succeeded']);
  });

  it('records failures without crashing the server', async () => {
    const name = uniq();
    expect(await a.app.get(JobRunner).run(name, async () => { throw new Error('upstream down'); })).toBe('failed');
    const hist = await a.app.get(JobRunner).history(5, name);
    expect(hist[0]).toMatchObject({ status: 'failed', error: 'upstream down' });
  });

  it('delivers each webhook event once when two servers dispatch at the same time', async () => {
    const seen: string[] = [];
    const server: Server = createServer((req, res) => {
      seen.push(String(req.headers['webhook-id']));
      req.resume();
      req.on('end', () => setTimeout(() => res.writeHead(200).end(), 20));
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    try {
      const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/hook`;
      await a.http.post('/v1/webhooks').set(w.ten.auth()).send({ url, eventTypes: ['issue.created'] }).expect(201);
      for (let i = 0; i < 15; i++) {
        await a.http.post('/v1/issues').set(w.ten.auth(w.manager.token)).send({ title: `Concurrent delivery ${i}`, severity: 'low', orgUnitId: w.fin, ownerId: w.owner.id }).expect(201);
      }
      for (let round = 0; round < 3; round++) {
        await Promise.all([a.app.get(IntegrationDispatcher).runTenant(w.ten.tenantId), b.app.get(IntegrationDispatcher).runTenant(w.ten.tenantId)]);
      }
      expect(seen).toHaveLength(15);
      expect(new Set(seen).size).toBe(15);
    } finally {
      server.close();
    }
  });
});

describe('database protection', () => {
  it('stops waiting for a locked row and answers 409 busy instead of hanging', async () => {
    const risk = await activeRisk(t(), w, 'Locked by a long-running batch job');
    const cur = await a.http.get(`/v1/risks/${risk.id}`).set(w.ten.auth(w.owner.token)).expect(200);
    const holder = await a.owner.connect();
    try {
      await holder.query('BEGIN');
      await holder.query('SELECT 1 FROM risk WHERE id = $1 FOR UPDATE', [risk.id]);
      const started = Date.now();
      const res = await a.http.patch(`/v1/risks/${risk.id}`).set(w.ten.auth(w.owner.token)).set('if-match', String(cur.headers.etag)).send({ description: 'edit while locked' }).expect(409);
      expect(res.body.code).toBe('busy');
      expect(Date.now() - started).toBeLessThan(3000);
    } finally {
      await holder.query('ROLLBACK');
      holder.release();
    }
  });

  it('cuts off a runaway statement', async () => {
    const quick = await startApp({ DB_STATEMENT_TIMEOUT_MS: '200' });
    try {
      await expect(quick.app.get(Db).global((q) => q.query('SELECT pg_sleep(2)'))).rejects.toMatchObject({ code: '57014' });
    } finally {
      await quick.close();
    }
  });

  it('retries a transaction that lost a deadlock, then succeeds', async () => {
    let attempts = 0;
    const out = await a.app.get(Db).global(async (q) => {
      attempts++;
      if (attempts === 1) throw Object.assign(new Error('deadlock detected'), { code: '40P01' });
      return (await q.one<{ ok: number }>('SELECT 1 AS ok'))!.ok;
    });
    expect([out, attempts]).toEqual([1, 2]);
  });

  it('answers 503 with Retry-After when every connection is busy', async () => {
    const tiny = await startApp({ DB_POOL_MAX: '1', DB_CONNECT_TIMEOUT_MS: '200' });
    let release!: () => void;
    const held = tiny.app.get(Db).global(() => new Promise<void>((r) => (release = r)));
    try {
      await new Promise((r) => setTimeout(r, 50));
      const res = await tiny.http.get('/v1/risks').set(w.ten.auth(w.owner.token)).expect(503);
      expect(res.body.code).toBe('overloaded');
      expect(res.headers['retry-after']).toBeDefined();
    } finally {
      release();
      await held;
      await tiny.close();
    }
  });
});

describe('rate limits and quotas', () => {
  it('limits each user across servers, with standard headers', async () => {
    await freshMinute();
    let last;
    for (let i = 0; i < 40; i++) last = await (i % 2 ? a : b).http.get('/v1/me').set(w.ten.auth(w.hrOwner.token));
    expect(last!.status).toBe(200);
    expect(last!.headers['ratelimit-remaining']).toBe('0');
    const over = await a.http.get('/v1/me').set(w.ten.auth(w.hrOwner.token)).expect(429);
    expect(over.body.code).toBe('rate_limited');
    expect(Number(over.headers['retry-after'])).toBeGreaterThan(0);
    // Someone else in the same tenant is not affected.
    await b.http.get('/v1/me').set(w.ten.auth(w.manager.token)).expect(200);
  });

  it('applies a tenant-wide limit set on the tenant', async () => {
    await freshMinute();
    const ten2 = await (await import('./helpers.js')).newTenant(a, 'lim');
    await a.owner.query(`UPDATE tenant SET limits = '{"requestsPerMinute": 5}' WHERE id = $1`, [ten2.tenantId]);
    const fresh = await startApp({ INSTANCE_ID: 'server-c' }); // new server: no cached limits
    try {
      for (let i = 0; i < 5; i++) await fresh.http.get('/v1/me').set(ten2.auth()).expect(200);
      const res = await fresh.http.get('/v1/me').set(ten2.auth()).expect(429);
      expect(res.body.detail).toMatch(/organisation has reached its request limit/);
    } finally {
      await fresh.close();
    }
  });

  it('refuses uploads beyond the tenant storage quota', async () => {
    const risk = await activeRisk(t(), w, 'Quota-bound evidence');
    await a.owner.query(`UPDATE tenant SET limits = '{"storageBytes": 40}' WHERE id = $1`, [w.ten.tenantId]);
    const up = (body: string) => a.http.post('/v1/documents').set(w.ten.auth(w.owner.token)).field('objectType', 'RISK').field('objectId', risk.id).field('title', 'Minutes')
      .attach('file', Buffer.from(body), { filename: 'minutes.txt', contentType: 'text/plain' });
    await up('x'.repeat(30)).expect(201);
    const res = await up('y'.repeat(30)).expect(507);
    expect(res.body.code).toBe('storage_quota_exceeded');
    await a.owner.query(`UPDATE tenant SET limits = '{}' WHERE id = $1`, [w.ten.tenantId]);
  });
});

describe('operability', () => {
  it('serves Prometheus metrics behind a token', async () => {
    await a.http.get('/metrics').expect(401);
    await a.http.get('/metrics').set('authorization', 'Bearer wrong-token-wrong-token').expect(401);
    const m = await a.http.get('/metrics').set('authorization', `Bearer ${METRICS_TOKEN}`).expect(200);
    expect(m.text).toMatch(/erm_http_request_duration_seconds_bucket\{.*route="\/v1\/risks\/:id"/);
    expect(m.text).toMatch(/erm_job_runs_total\{job="test-job-[^"]+",outcome="succeeded"\} 1/);
    expect(m.text).toMatch(/erm_rate_limited_total\{scope="user"\} [1-9]/);
    expect(m.text).toMatch(/erm_db_pool_connections\{state="total"\}/);
    expect(m.text).not.toMatch(/tenant_id|[0-9a-f]{8}-[0-9a-f]{4}-7/); // no ids in labels
  });

  it('separates liveness from readiness', async () => {
    await a.http.get('/health/live').expect(200, { status: 'ok' });
    const r = await a.http.get('/health/ready').expect(200);
    expect(r.body).toMatchObject({ status: 'ok', db: true, schema: { ok: true } });
  });
});
