import { Body, Controller, Delete, Get, Headers, HttpCode, Inject, Injectable, Module, Param, Patch, Post, Res } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { z } from 'zod';
import { requireIfMatch, setEtag } from '../common/etag.js';
import { ApiZodBody, uuidParam, ZodPipe } from '../common/zod.js';
import { Db } from '../database/db.service.js';
import { CurrentUser, RequirePermission } from '../iam/decorators.js';
import { IamModule } from '../iam/iam.module.js';
import { JobRunner } from '../ops/jobs.js';
import { AnalyticsService, queryDefinition, reportCreate, reportUpdate, trendQuery } from './analytics.service.js';

const id = new ZodPipe(uuidParam);
const snapshotInput = z.object({ period: z.iso.date().optional() });

@ApiTags('Analytics')
@ApiBearerAuth()
@Controller('analytics')
export class AnalyticsController {
  constructor(private readonly db: Db, private readonly analytics: AnalyticsService) {}

  /**
   * How many risks the person owned at the last month-end snapshot, for Home's "since" line (R1).
   * Null when there is no snapshot that records owners, so Home shows no trend rather than a guess.
   */
  @Get('my-trend')
  @RequirePermission('RISK', 'DISPLAY', 'any')
  myTrend(@CurrentUser() user: string) {
    return this.db.tx(async (q) => {
      const r = await q.one<{ period: string; risksOwned: number; recordsOwners: boolean }>(
        `SELECT period::text AS period,
                count(*) FILTER (WHERE attrs->>'owner_id' = $1 AND attrs->>'status' <> 'retired')::int AS risks_owned,
                bool_or(attrs ? 'owner_id') AS records_owners
           FROM an_snapshot
          WHERE dataset = 'risks' AND period = (SELECT max(period) FROM an_snapshot WHERE dataset = 'risks')
          GROUP BY period`,
        [user],
      );
      return r && r.recordsOwners ? { period: r.period, risksOwned: r.risksOwned } : { period: null, risksOwned: null };
    });
  }

  @Get('datasets')
  @RequirePermission('REPORT', 'DISPLAY', 'any')
  datasets(@CurrentUser() u: string) {
    return this.db.tx((q) => this.analytics.catalog(q, u));
  }

  @Get('status')
  @RequirePermission('REPORT', 'DISPLAY', 'any')
  status() {
    return this.db.tx((q) => this.analytics.status(q));
  }

  /** Brings the store up to date now instead of waiting for the next five-minute sync. */
  @Post('sync')
  @HttpCode(200)
  @RequirePermission('REPORT', 'DESIGN', 'any')
  sync() {
    return this.db.tx((q) => this.analytics.sync(q));
  }

  @Post('snapshots')
  @HttpCode(200)
  @ApiZodBody(snapshotInput)
  @RequirePermission('REPORT', 'DESIGN', 'tenant')
  snapshot(@Body(new ZodPipe(snapshotInput)) body: z.infer<typeof snapshotInput>) {
    return this.db.tx(async (q) => {
      await this.analytics.sync(q);
      return this.analytics.snapshot(q, body.period ?? new Date().toISOString().slice(0, 10));
    });
  }

  @Post('query')
  @HttpCode(200)
  @ApiZodBody(queryDefinition)
  @RequirePermission('REPORT', 'DISPLAY', 'any')
  query(@CurrentUser() u: string, @Body(new ZodPipe(queryDefinition)) body: z.infer<typeof queryDefinition>) {
    return this.db.tx((q) => this.analytics.run(q, u, body));
  }

  @Post('trends')
  @HttpCode(200)
  @ApiZodBody(trendQuery)
  @RequirePermission('REPORT', 'DISPLAY', 'any')
  trends(@CurrentUser() u: string, @Body(new ZodPipe(trendQuery)) body: z.infer<typeof trendQuery>) {
    return this.db.tx((q) => this.analytics.trend(q, u, body));
  }

  @Get('reports')
  @RequirePermission('REPORT', 'DISPLAY', 'any')
  reports(@CurrentUser() u: string) {
    return this.db.tx((q) => this.analytics.listReports(q, u));
  }

  @Post('reports')
  @ApiZodBody(reportCreate)
  @RequirePermission('REPORT', 'DESIGN', 'any')
  create(@CurrentUser() u: string, @Body(new ZodPipe(reportCreate)) body: z.infer<typeof reportCreate>) {
    return this.db.tx((q) => this.analytics.createReport(q, u, body));
  }

  @Get('reports/:id')
  @RequirePermission('REPORT', 'DISPLAY', 'any')
  async report(@CurrentUser() u: string, @Param('id', id) rid: string, @Res({ passthrough: true }) res: Response) {
    const r = await this.db.tx((q) => this.analytics.report(q, u, rid));
    setEtag(res, r.version);
    return r;
  }

  @Patch('reports/:id')
  @ApiZodBody(reportUpdate)
  @RequirePermission('REPORT', 'DESIGN', 'any')
  update(@CurrentUser() u: string, @Param('id', id) rid: string, @Headers('if-match') ifMatch: string | undefined, @Body(new ZodPipe(reportUpdate)) body: z.infer<typeof reportUpdate>) {
    return this.db.tx((q) => this.analytics.updateReport(q, u, rid, requireIfMatch(ifMatch), body));
  }

  @Delete('reports/:id')
  @HttpCode(204)
  @RequirePermission('REPORT', 'DESIGN', 'any')
  async remove(@CurrentUser() u: string, @Param('id', id) rid: string) {
    await this.db.tx((q) => this.analytics.deleteReport(q, u, rid));
  }

  @Post('reports/:id/run')
  @HttpCode(200)
  @RequirePermission('REPORT', 'DISPLAY', 'any')
  run(@CurrentUser() u: string, @Param('id', id) rid: string) {
    return this.db.tx((q) => this.analytics.runReport(q, u, rid));
  }
}

@Injectable()
export class AnalyticsJobs {
  @Inject(JobRunner) private readonly jobs!: JobRunner;
  constructor(private readonly db: Db, private readonly analytics: AnalyticsService) {}

  private async eachTenant(fn: (tenantId: string) => Promise<unknown>) {
    const tenants = await this.db.global((q) => q.query<{ id: string }>("SELECT id FROM tenant WHERE status = 'active' AND move_state IS NULL"));
    for (const t of tenants) await fn(t.id);
    return tenants.length;
  }

  @Cron('*/5 * * * *', { name: 'analytics-sync' })
  syncCron() {
    return this.jobs.run('analytics-sync', () => this.eachTenant((t) => this.db.txAs(t, null, async (q) => {
      // Drain the change log in batches; a large backlog finishes over a few runs.
      for (let i = 0; i < 10; i++) if (!(await this.analytics.sync(q)).changes) break;
    })), { leaseSeconds: 280 });
  }

  @Cron('40 2 * * *', { name: 'analytics-full-refresh' })
  fullCron() {
    return this.jobs.run('analytics-full-refresh', () => this.eachTenant((t) => this.db.txAs(t, null, (q) => this.analytics.fullRefresh(q))), { leaseSeconds: 1800 });
  }

  /** On the 1st, snapshot the store as at the last day of the previous month. */
  @Cron('10 3 1 * *', { name: 'analytics-month-end' })
  monthEndCron() {
    const d = new Date();
    const period = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 0)).toISOString().slice(0, 10);
    return this.jobs.run('analytics-month-end', () => this.eachTenant((t) => this.db.txAs(t, null, async (q) => {
      await this.analytics.fullRefresh(q);
      await this.analytics.snapshot(q, period);
    })), { leaseSeconds: 1800 });
  }
}

@Module({ imports: [IamModule], controllers: [AnalyticsController], providers: [AnalyticsService, AnalyticsJobs], exports: [AnalyticsService] })
export class AnalyticsModule {}
