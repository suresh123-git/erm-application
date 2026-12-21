import { Inject, Injectable } from '@nestjs/common';
import client from 'prom-client';
import pg from 'pg';
import { PG_POOL } from '../database/db.service.js';

/**
 * Prometheus metrics. One registry per app instance (tests start several apps in one process).
 * Labels stay low-cardinality: route templates, never raw URLs, tenant ids or user ids.
 */
@Injectable()
export class Metrics {
  readonly registry = new client.Registry();
  readonly httpDuration = new client.Histogram({
    name: 'erm_http_request_duration_seconds', help: 'HTTP request duration by route template and status class',
    labelNames: ['method', 'route', 'status'], buckets: [0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10], registers: [this.registry],
  });
  readonly httpInFlight = new client.Gauge({ name: 'erm_http_requests_in_flight', help: 'Requests being handled', registers: [this.registry] });
  readonly jobRuns = new client.Counter({ name: 'erm_job_runs_total', help: 'Scheduled job runs by outcome (skipped = another server ran it)', labelNames: ['job', 'outcome'], registers: [this.registry] });
  readonly jobDuration = new client.Histogram({ name: 'erm_job_duration_seconds', help: 'Scheduled job duration', labelNames: ['job'], buckets: [0.1, 0.5, 1, 5, 15, 60, 300, 900], registers: [this.registry] });
  readonly jobLastSuccess = new client.Gauge({ name: 'erm_job_last_success_timestamp_seconds', help: 'When each job last succeeded on this server', labelNames: ['job'], registers: [this.registry] });
  readonly rateLimited = new client.Counter({ name: 'erm_rate_limited_total', help: 'Requests refused by rate limits', labelNames: ['scope'], registers: [this.registry] });
  readonly dbErrors = new client.Counter({ name: 'erm_db_errors_total', help: 'Database errors by kind', labelNames: ['kind'], registers: [this.registry] });
  readonly dbRetries = new client.Counter({ name: 'erm_db_retries_total', help: 'Transactions retried after deadlock or serialization failure', registers: [this.registry] });

  constructor(@Inject(PG_POOL) pool: pg.Pool) {
    client.collectDefaultMetrics({ register: this.registry, prefix: 'erm_' });
    new client.Gauge({
      name: 'erm_db_pool_connections', help: 'Database pool connections by state', labelNames: ['state'], registers: [this.registry],
      collect() {
        this.set({ state: 'total' }, pool.totalCount);
        this.set({ state: 'idle' }, pool.idleCount);
        this.set({ state: 'waiting' }, pool.waitingCount);
      },
    });
    new client.Gauge({
      name: 'erm_outbox_backlog', help: 'Events not yet fanned out (count) and age of the oldest (seconds)', labelNames: ['measure'], registers: [this.registry],
      async collect() {
        const r = await pool.query('SELECT pending, oldest_seconds FROM app_outbox_backlog()').catch(() => null);
        if (!r) return;
        this.set({ measure: 'pending' }, Number(r.rows[0].pending));
        this.set({ measure: 'oldest_seconds' }, Number(r.rows[0].oldest_seconds));
      },
    });
    new client.Gauge({
      name: 'erm_webhook_deliveries', help: 'Webhook deliveries waiting and dead', labelNames: ['status'], registers: [this.registry],
      async collect() {
        const r = await pool.query('SELECT pending, dead FROM app_webhook_backlog()').catch(() => null);
        if (!r) return;
        this.set({ status: 'pending' }, Number(r.rows[0].pending));
        this.set({ status: 'dead' }, Number(r.rows[0].dead));
      },
    });
  }
}
