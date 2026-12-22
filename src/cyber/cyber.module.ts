import { Body, Controller, Get, Headers, HttpCode, Inject, Injectable, Module, Param, Patch, Post, Put, Query, Res } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { z } from 'zod';
import { requireIfMatch, setEtag } from '../common/etag.js';
import { ApiZodBody, uuidParam, ZodPipe } from '../common/zod.js';
import { CustomizingModule } from '../customizing/customizing.js';
import { Db } from '../database/db.service.js';
import { CurrentUser, RequirePermission } from '../iam/decorators.js';
import { IamModule } from '../iam/iam.module.js';
import { IssuesModule } from '../issues/issues.js';
import { NotificationsModule } from '../notifications/notifications.js';
import { JobRunner } from '../ops/jobs.js';
import { assetInput, assetSync, assetUpdate, CyberService, findingDecision, findingIngest, linkInput } from './cyber.service.js';

const id = new ZodPipe(uuidParam);
const assetQuery = z.object({
  kind: z.string().max(40).optional(), criticality: z.enum(['critical', 'high', 'medium', 'low']).optional(), source: z.string().max(31).optional(),
  search: z.string().max(200).optional(), status: z.enum(['active', 'retired']).optional(),
});
const findingQuery = z.object({
  status: z.enum(['open', 'fixed', 'risk_accepted', 'false_positive']).optional(), severity: z.enum(['critical', 'high', 'medium', 'low', 'info']).optional(),
  overdue: z.stringbool().optional(), assetId: z.string().uuid().optional(), riskId: z.string().uuid().optional(),
});
const slaInput = z.object({ critical: z.number().int().min(1).max(8760), high: z.number().int().min(1).max(8760), medium: z.number().int().min(1).max(8760), low: z.number().int().min(1).max(8760) });

@ApiTags('Cyber risk')
@ApiBearerAuth()
@Controller()
export class CyberController {
  constructor(private readonly db: Db, private readonly cyber: CyberService) {}

  @Get('assets')
  @RequirePermission('ASSET', 'DISPLAY', 'any')
  assets(@CurrentUser() u: string, @Query(new ZodPipe(assetQuery)) f: z.infer<typeof assetQuery>) {
    return this.db.tx((q) => this.cyber.listAssets(q, u, f));
  }

  @Post('assets')
  @ApiZodBody(assetInput)
  @RequirePermission('ASSET', 'CHANGE', 'any')
  create(@CurrentUser() u: string, @Body(new ZodPipe(assetInput)) body: z.infer<typeof assetInput>) {
    return this.db.tx((q) => this.cyber.createAsset(q, u, body));
  }

  /** CMDB or cloud inventory sync (ServiceNow CMDB, AWS Config, Azure Resource Graph exports). */
  @Post('assets/sync')
  @HttpCode(200)
  @ApiZodBody(assetSync)
  @RequirePermission('ASSET', 'SYNC', 'any')
  sync(@CurrentUser() u: string, @Body(new ZodPipe(assetSync)) body: z.infer<typeof assetSync>) {
    return this.db.tx((q) => this.cyber.syncAssets(q, u, body));
  }

  @Get('assets/:id')
  @RequirePermission('ASSET', 'DISPLAY', 'any')
  async asset(@CurrentUser() u: string, @Param('id', id) aid: string, @Res({ passthrough: true }) res: Response) {
    const a = await this.db.tx((q) => this.cyber.assetDetail(q, u, aid));
    setEtag(res, a.version);
    return a;
  }

  @Patch('assets/:id')
  @ApiZodBody(assetUpdate)
  @RequirePermission('ASSET', 'CHANGE', 'any')
  async update(@CurrentUser() u: string, @Param('id', id) aid: string, @Headers('if-match') ifMatch: string | undefined, @Body(new ZodPipe(assetUpdate)) body: z.infer<typeof assetUpdate>, @Res({ passthrough: true }) res: Response) {
    const a = await this.db.tx((q) => this.cyber.updateAsset(q, u, aid, requireIfMatch(ifMatch), body));
    setEtag(res, a.version);
    return a;
  }

  @Put('assets/:id/links')
  @ApiZodBody(linkInput)
  @RequirePermission('ASSET', 'CHANGE', 'any')
  link(@CurrentUser() u: string, @Param('id', id) aid: string, @Body(new ZodPipe(linkInput)) body: z.infer<typeof linkInput>) {
    return this.db.tx((q) => this.cyber.link(q, u, aid, body));
  }

  @Post('security-findings/ingest')
  @HttpCode(200)
  @ApiZodBody(findingIngest)
  @RequirePermission('SECURITY_FINDING', 'INGEST', 'any')
  ingest(@CurrentUser() u: string, @Body(new ZodPipe(findingIngest)) body: z.infer<typeof findingIngest>) {
    return this.db.tx((q) => this.cyber.ingest(q, u, body));
  }

  @Get('security-findings')
  @RequirePermission('SECURITY_FINDING', 'DISPLAY', 'any')
  findings(@CurrentUser() u: string, @Query(new ZodPipe(findingQuery)) f: z.infer<typeof findingQuery>) {
    return this.db.tx((q) => this.cyber.listFindings(q, u, f));
  }

  @Get('security-findings/sla')
  @RequirePermission('SECURITY_FINDING', 'DISPLAY', 'any')
  sla() {
    return this.db.tx((q) => this.cyber.getSla(q));
  }

  @Put('security-findings/sla')
  @ApiZodBody(slaInput)
  @RequirePermission('SECURITY_FINDING', 'CHANGE', 'any')
  setSla(@CurrentUser() u: string, @Body(new ZodPipe(slaInput)) body: z.infer<typeof slaInput>) {
    return this.db.tx((q) => this.cyber.setSla(q, u, body));
  }

  @Get('security-findings/:id')
  @RequirePermission('SECURITY_FINDING', 'DISPLAY', 'any')
  async finding(@CurrentUser() u: string, @Param('id', id) fid: string, @Res({ passthrough: true }) res: Response) {
    const f = await this.db.tx((q) => this.cyber.finding(q, u, fid));
    setEtag(res, f.version);
    return f;
  }

  @Post('security-findings/:id/decision')
  @HttpCode(200)
  @ApiZodBody(findingDecision)
  @RequirePermission('SECURITY_FINDING', 'CHANGE', 'any')
  async decide(@CurrentUser() u: string, @Param('id', id) fid: string, @Headers('if-match') ifMatch: string | undefined, @Body(new ZodPipe(findingDecision)) body: z.infer<typeof findingDecision>, @Res({ passthrough: true }) res: Response) {
    const f = await this.db.tx((q) => this.cyber.decide(q, u, fid, requireIfMatch(ifMatch), body));
    setEtag(res, f.version);
    return f;
  }

  @Get('cyber/summary')
  @RequirePermission('SECURITY_FINDING', 'DISPLAY', 'any')
  summary(@CurrentUser() u: string) {
    return this.db.tx((q) => this.cyber.summary(q, u));
  }

  @Get('cyber/exposure-by-risk')
  @RequirePermission('RISK', 'DISPLAY', 'any')
  exposure(@CurrentUser() u: string) {
    return this.db.tx((q) => this.cyber.exposureByRisk(q, u));
  }
}

@Injectable()
export class FindingSweep {
  @Inject(JobRunner) private readonly jobs!: JobRunner;
  constructor(private readonly db: Db, private readonly cyber: CyberService) {}

  @Cron('15 * * * *', { name: 'security-finding-sweep' })
  cron() {
    return this.jobs.run('security-finding-sweep', () => this.runAll(), { leaseSeconds: 900 });
  }

  async runAll() {
    const tenants = await this.db.global((q) => q.query<{ id: string }>("SELECT id FROM tenant WHERE status = 'active' AND move_state IS NULL"));
    let n = 0;
    for (const t of tenants) n += (await this.runTenant(t.id)).overdue;
    return n;
  }

  runTenant(tenantId: string) {
    return this.db.txAs(tenantId, null, (q) => this.cyber.sweep(q));
  }
}

@Module({
  imports: [IamModule, CustomizingModule, IssuesModule, NotificationsModule],
  controllers: [CyberController],
  providers: [CyberService, FindingSweep],
})
export class CyberModule {}
