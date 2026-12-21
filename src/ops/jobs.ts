import { hostname } from 'node:os';
import { randomBytes } from 'node:crypto';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { APP_CONFIG, AppConfig } from '../common/config.js';
import { Db } from '../database/db.service.js';
import { Metrics } from './metrics.js';

export type JobOutcome = 'succeeded' | 'failed' | 'skipped_slot' | 'skipped_running' | 'disabled';

/**
 * Runs scheduled jobs once across all API servers.
 *
 * Every server fires the same cron. The first to insert (job, slot) runs it; the others see the
 * primary key conflict and skip. The slot is the database clock rounded to the minute, so servers
 * with skewed clocks still agree. A job whose previous run is still alive (heartbeat within the
 * lease) is skipped too, so a slow run never overlaps the next one. A crashed run stops beating and
 * is marked abandoned on the next attempt.
 */
@Injectable()
export class JobRunner {
  private readonly log = new Logger(JobRunner.name);
  readonly instance: string;
  constructor(
    private readonly db: Db,
    private readonly metrics: Metrics,
    @Inject(APP_CONFIG) private readonly cfg: AppConfig,
  ) {
    this.instance = cfg.INSTANCE_ID ?? `${hostname()}:${process.pid}:${randomBytes(3).toString('hex')}`;
  }

  async run(name: string, fn: () => Promise<unknown>, opts: { leaseSeconds?: number } = {}): Promise<JobOutcome> {
    if (!this.cfg.JOBS_ENABLED) {
      this.metrics.jobRuns.inc({ job: name, outcome: 'disabled' });
      return 'disabled';
    }
    const lease = opts.leaseSeconds ?? 600;
    const claim = await this.db.global(async (q) => {
      // Serialise claims for this job name for the length of this short transaction.
      await q.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 4242))', [name]);
      await q.query("UPDATE job_run SET status = 'abandoned', finished_at = now(), error = 'heartbeat lost' WHERE name = $1 AND status = 'running' AND heartbeat_at < now() - make_interval(secs => $2)", [name, lease]);
      if (await q.one("SELECT 1 FROM job_run WHERE name = $1 AND status = 'running'", [name])) return { outcome: 'skipped_running' as const };
      const row = await q.one<{ slot: Date }>(
        `INSERT INTO job_run (name, slot, instance) VALUES ($1, date_trunc('minute', now() + interval '30 seconds'), $2)
         ON CONFLICT (name, slot) DO NOTHING RETURNING slot`,
        [name, this.instance],
      );
      return row ? { outcome: 'claimed' as const, slot: row.slot } : { outcome: 'skipped_slot' as const };
    });
    if (claim.outcome !== 'claimed') {
      this.metrics.jobRuns.inc({ job: name, outcome: claim.outcome });
      return claim.outcome;
    }
    const beat = setInterval(() => {
      void this.db.global((q) => q.query('UPDATE job_run SET heartbeat_at = now() WHERE name = $1 AND slot = $2', [name, claim.slot])).catch(() => undefined);
    }, Math.max(1000, (lease * 1000) / 3));
    beat.unref();
    const end = this.metrics.jobDuration.startTimer({ job: name });
    try {
      const result = await fn();
      await this.db.global((q) => q.query("UPDATE job_run SET status = 'succeeded', finished_at = now(), result = $3 WHERE name = $1 AND slot = $2", [name, claim.slot, toJson(result)]));
      this.metrics.jobRuns.inc({ job: name, outcome: 'succeeded' });
      this.metrics.jobLastSuccess.set({ job: name }, Date.now() / 1000);
      return 'succeeded';
    } catch (err) {
      const msg = (err as Error).message?.slice(0, 2000) ?? String(err);
      this.log.error({ msg: 'job failed', job: name, err: msg });
      await this.db.global((q) => q.query("UPDATE job_run SET status = 'failed', finished_at = now(), error = $3 WHERE name = $1 AND slot = $2", [name, claim.slot, msg])).catch(() => undefined);
      this.metrics.jobRuns.inc({ job: name, outcome: 'failed' });
      return 'failed';
    } finally {
      clearInterval(beat);
      end();
    }
  }

  history(limit = 100, name?: string) {
    return this.db.global((q) =>
      q.query('SELECT name, slot, instance, status, started_at, heartbeat_at, finished_at, result, error FROM job_run WHERE ($2::text IS NULL OR name = $2) ORDER BY started_at DESC LIMIT $1', [limit, name ?? null]),
    );
  }

  /** Keeps 30 days of job history and two minutes of rate-limit windows. */
  async prune(): Promise<{ jobRuns: number; rateBuckets: number }> {
    return this.db.global(async (q) => {
      const a = await q.query("DELETE FROM job_run WHERE started_at < now() - interval '30 days' RETURNING 1");
      const b = await q.query("DELETE FROM rate_bucket WHERE window_start < now() - interval '2 minutes' RETURNING 1");
      return { jobRuns: a.length, rateBuckets: b.length };
    });
  }
}

function toJson(v: unknown) {
  if (v === undefined) return null;
  try {
    return JSON.parse(JSON.stringify(v));
  } catch {
    return null;
  }
}
