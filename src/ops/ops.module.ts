import { Controller, Get, Global, Headers, HttpCode, HttpStatus, Inject, Injectable, Logger, Module, OnModuleDestroy, Query, Res, UnauthorizedException, UseGuards } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { ApiExcludeController, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { timingSafeEqual } from 'node:crypto';
import { APP_CONFIG, AppConfig } from '../common/config.js';
import { Db } from '../database/db.service.js';
import { Public } from '../iam/decorators.js';
import { PlatformGuard } from '../tenancy/platform.guard.js';
import { JobRunner } from './jobs.js';
import { Metrics } from './metrics.js';
import { EXPECTED_MIGRATION } from './schema.js';

/** Liveness, readiness and graceful shutdown. */
@Injectable()
export class Lifecycle implements OnModuleDestroy {
  private readonly log = new Logger('Lifecycle');
  draining = false;
  private signal: string | undefined;
  constructor(@Inject(APP_CONFIG) private readonly cfg: AppConfig) {
    // onModuleDestroy gets no signal; remember it so app.close() in tests skips the grace period.
    for (const s of ['SIGTERM', 'SIGINT'] as const) process.once(s, () => (this.signal = s));
  }

  /**
   * On SIGTERM, Nest runs onModuleDestroy hooks first. Here we start reporting not-ready and wait for
   * the load balancer to notice, while requests keep being served. Nest then closes the HTTP server
   * (finishing in-flight requests) and, last, the database pool (Db.onApplicationShutdown).
   */
  async onModuleDestroy() {
    const signal = this.signal;
    this.draining = true;
    if (!signal) return; // app.close() in tests: no grace period
    this.log.log({ msg: 'draining before shutdown', signal, graceMs: this.cfg.SHUTDOWN_GRACE_MS });
    await new Promise((r) => setTimeout(r, this.cfg.SHUTDOWN_GRACE_MS));
  }
}

@ApiTags('Health')
@Public()
@Controller('health')
export class HealthController {
  constructor(
    private readonly db: Db,
    private readonly life: Lifecycle,
  ) {}

  /** Liveness: the process answers. Restart the container only if this fails. */
  @Get('live')
  live() {
    return { status: 'ok' };
  }

  /** Readiness: send traffic only when the database answers, the schema is current and we are not draining. */
  @Get(['', 'ready'])
  async ready(@Res({ passthrough: true }) res: Response) {
    const started = Date.now();
    const db = await this.db.ping().catch(() => false);
    const schema = db ? await this.db.global((q) => q.one<{ version: string }>('SELECT max(version) AS version FROM schema_migrations')).then((r) => r?.version ?? null).catch(() => null) : null;
    const schemaOk = schema !== null && schema >= EXPECTED_MIGRATION;
    const ok = db && schemaOk && !this.life.draining;
    if (!ok) res.status(HttpStatus.SERVICE_UNAVAILABLE);
    // Dedicated databases are reported, not gated on: one tenant's database being down must not take
    // every other tenant's traffic away. Monitoring alerts on any entry that is not ok.
    const clusters = (await this.db.clusterHealth()).map((c) => ({ ...c, ok: c.ok && c.version !== null && c.version >= EXPECTED_MIGRATION }));
    return { status: ok ? 'ok' : this.life.draining ? 'draining' : 'degraded', db, schema: { applied: schema, expected: EXPECTED_MIGRATION, ok: schemaOk }, ...(clusters.length ? { clusters } : {}), ms: Date.now() - started };
  }
}

@ApiExcludeController()
@Public()
@Controller('metrics')
export class MetricsController {
  constructor(
    private readonly metrics: Metrics,
    @Inject(APP_CONFIG) private readonly cfg: AppConfig,
  ) {}

  /** Prometheus scrape endpoint. Needs `Authorization: Bearer <METRICS_TOKEN>` when a token is set (always in production). */
  @Get()
  async scrape(@Headers('authorization') auth: string | undefined, @Res() res: Response) {
    if (this.cfg.METRICS_TOKEN) {
      const want = Buffer.from(`Bearer ${this.cfg.METRICS_TOKEN}`);
      const got = Buffer.from(auth ?? '');
      if (got.length !== want.length || !timingSafeEqual(got, want)) throw new UnauthorizedException('Metrics token required');
    }
    res.setHeader('Content-Type', this.metrics.registry.contentType);
    res.send(await this.metrics.registry.metrics());
  }
}

/** Platform operators: job history. Same platform key as tenant administration. */
@ApiTags('Platform')
@Public()
@UseGuards(PlatformGuard)
@Controller('platform/jobs')
export class JobsController {
  constructor(private readonly jobs: JobRunner) {}

  @Get()
  @HttpCode(200)
  list(@Query('name') name?: string, @Query('limit') limit?: string) {
    return this.jobs.history(Math.min(500, Math.max(1, Number(limit) || 100)), name);
  }
}

@Injectable()
class Housekeeping {
  constructor(private readonly jobs: JobRunner) {}
  @Cron(process.env.PRUNE_CRON ?? '*/5 * * * *', { name: 'ops-prune' })
  cron() {
    return this.jobs.run('ops-prune', () => this.jobs.prune());
  }
}

@Global()
@Module({
  controllers: [HealthController, MetricsController, JobsController],
  providers: [Metrics, JobRunner, Lifecycle, Housekeeping],
  exports: [Metrics, JobRunner],
})
export class OpsModule {
  constructor(db: Db, metrics: Metrics) {
    db.onRetry = () => metrics.dbRetries.inc();
  }
}
