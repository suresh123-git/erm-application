import { Body, Controller, Get, Headers, HttpCode, Module, Param, Patch, Post, Put, Query, Res } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { z } from 'zod';
import { requireIfMatch, setEtag } from '../common/etag.js';
import { ApiZodBody, uuidParam, ZodPipe } from '../common/zod.js';
import { Db } from '../database/db.service.js';
import { CurrentUser, RequirePermission } from '../iam/decorators.js';
import { IamModule } from '../iam/iam.module.js';
import { NotificationsModule } from '../notifications/notifications.js';
import { climateInput, EsgService, metricCreate, metricUpdate, periodCreate, requestInput, reviewInput, submitInput, targetInput } from './esg.service.js';

const id = new ZodPipe(uuidParam);
const reportQuery = z.object({ periodId: z.string().uuid(), orgUnitId: z.string().uuid().optional(), format: z.enum(['json', 'csv']).default('json') });

@ApiTags('ESG')
@ApiBearerAuth()
@Controller()
export class EsgController {
  constructor(
    private readonly db: Db,
    private readonly svc: EsgService,
  ) {}

  @Get('esg/metrics')
  @RequirePermission('ESG', 'DISPLAY', 'any')
  metrics() {
    return this.db.tx((q) => this.svc.metrics(q));
  }

  @Post('esg/metrics')
  @ApiZodBody(metricCreate)
  @RequirePermission('ESG', 'CONFIGURE', 'tenant')
  createMetric(@CurrentUser() u: string, @Body(new ZodPipe(metricCreate)) body: z.infer<typeof metricCreate>) {
    return this.db.tx((q) => this.svc.createMetric(q, u, body));
  }

  @Patch('esg/metrics/:id')
  @ApiZodBody(metricUpdate)
  @RequirePermission('ESG', 'CONFIGURE', 'tenant')
  updateMetric(@Param('id', id) mid: string, @Body(new ZodPipe(metricUpdate)) body: z.infer<typeof metricUpdate>) {
    return this.db.tx((q) => this.svc.updateMetric(q, mid, body));
  }

  @Get('esg/periods')
  @RequirePermission('ESG', 'DISPLAY', 'any')
  periods() {
    return this.db.tx((q) => this.svc.periods(q));
  }

  @Post('esg/periods')
  @ApiZodBody(periodCreate)
  @RequirePermission('ESG', 'CONFIGURE', 'tenant')
  createPeriod(@Body(new ZodPipe(periodCreate)) body: z.infer<typeof periodCreate>) {
    return this.db.tx((q) => this.svc.createPeriod(q, body));
  }

  @Post('esg/periods/:id/lock')
  @HttpCode(200)
  @RequirePermission('ESG', 'CONFIGURE', 'tenant')
  lock(@CurrentUser() u: string, @Param('id', id) pid: string) {
    return this.db.tx((q) => this.svc.lockPeriod(q, u, pid));
  }

  @Put('esg/targets')
  @ApiZodBody(targetInput)
  @RequirePermission('ESG', 'CONFIGURE', 'tenant')
  target(@CurrentUser() u: string, @Body(new ZodPipe(targetInput)) body: z.infer<typeof targetInput>) {
    return this.db.tx((q) => this.svc.setTarget(q, u, body));
  }

  /** Asks a person for metrics of one or more org units in a period. */
  @Post('esg/requests')
  @ApiZodBody(requestInput)
  @RequirePermission('ESG', 'COLLECT', 'any')
  request(@CurrentUser() u: string, @Body(new ZodPipe(requestInput)) body: z.infer<typeof requestInput>) {
    return this.db.tx((q) => this.svc.request(q, u, body));
  }

  /** The values you are asked for (any signed-in person). */
  @Get('me/esg-values')
  mine(@CurrentUser() u: string) {
    return this.db.tx((q) => this.svc.mine(q, u));
  }

  @Get('esg/values')
  @RequirePermission('ESG', 'DISPLAY', 'any')
  list(@CurrentUser() u: string, @Query(new ZodPipe(z.object({ periodId: z.string().uuid(), status: z.enum(['requested', 'submitted', 'approved', 'rejected']).optional(), metricCode: z.string().max(40).optional() }))) f: { periodId: string; status?: string; metricCode?: string }) {
    return this.db.tx((q) => this.svc.list(q, u, f));
  }

  @Get('esg/values/:id')
  async get(@CurrentUser() u: string, @Param('id', id) vid: string, @Res({ passthrough: true }) res: Response) {
    const v = await this.db.tx((q) => this.svc.get(q, u, vid));
    setEtag(res, v.version);
    return v;
  }

  @Post('esg/values/:id/submit')
  @HttpCode(200)
  @ApiZodBody(submitInput)
  async submit(@CurrentUser() u: string, @Param('id', id) vid: string, @Headers('if-match') ifMatch: string | undefined, @Body(new ZodPipe(submitInput)) body: z.infer<typeof submitInput>, @Res({ passthrough: true }) res: Response) {
    const v = await this.db.tx((q) => this.svc.submit(q, u, vid, requireIfMatch(ifMatch), body));
    setEtag(res, v.version);
    return v;
  }

  @Post('esg/values/:id/review')
  @HttpCode(200)
  @ApiZodBody(reviewInput)
  @RequirePermission('ESG', 'APPROVE', 'any')
  async review(@CurrentUser() u: string, @Param('id', id) vid: string, @Headers('if-match') ifMatch: string | undefined, @Body(new ZodPipe(reviewInput)) body: z.infer<typeof reviewInput>, @Res({ passthrough: true }) res: Response) {
    const v = await this.db.tx((q) => this.svc.review(q, u, vid, requireIfMatch(ifMatch), body));
    setEtag(res, v.version);
    return v;
  }

  @Get('esg/reports/summary')
  @RequirePermission('ESG', 'DISPLAY', 'any')
  async summary(@CurrentUser() u: string, @Query(new ZodPipe(reportQuery)) f: z.infer<typeof reportQuery>, @Res({ passthrough: true }) res: Response) {
    if (f.format === 'csv') {
      const csv = await this.db.tx((q) => this.svc.summaryCsv(q, u, f.periodId, f.orgUnitId));
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="${csv.filename}"`);
      return csv.body;
    }
    return this.db.tx((q) => this.svc.summary(q, u, f.periodId, f.orgUnitId));
  }

  @Get('esg/reports/brsr-core')
  @RequirePermission('ESG', 'DISPLAY', 'any')
  brsr(@CurrentUser() u: string, @Query(new ZodPipe(z.object({ periodId: z.string().uuid() }))) f: { periodId: string }) {
    return this.db.tx((q) => this.svc.brsrCore(q, u, f.periodId));
  }

  @Get('esg/reports/climate-risks')
  @RequirePermission('RISK', 'DISPLAY', 'any')
  climate(@CurrentUser() u: string) {
    return this.db.tx((q) => this.svc.climateReport(q, u));
  }

  /** Climate attributes of a register risk: physical or transition type, time horizon, scenario, impact. */
  @Put('risks/:id/climate')
  @ApiZodBody(climateInput)
  @RequirePermission('RISK', 'CHANGE', 'any')
  setClimate(@CurrentUser() u: string, @Param('id', id) rid: string, @Body(new ZodPipe(climateInput)) body: z.infer<typeof climateInput>) {
    return this.db.tx((q) => this.svc.setClimate(q, u, rid, body));
  }
}

@Module({
  imports: [IamModule, NotificationsModule],
  controllers: [EsgController],
  providers: [EsgService],
})
export class EsgModule {}
