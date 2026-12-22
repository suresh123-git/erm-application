import { Body, Controller, Get, Headers, HttpCode, Inject, Injectable, Module, Param, Patch, Post, Put, Query, Res } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { z } from 'zod';
import { requireIfMatch, setEtag } from '../common/etag.js';
import { ApiZodBody, uuidParam, ZodPipe } from '../common/zod.js';
import { ControlsModule } from '../controls/controls.module.js';
import { CustomizingModule } from '../customizing/customizing.js';
import { Db } from '../database/db.service.js';
import { CurrentUser, RequirePermission } from '../iam/decorators.js';
import { IamModule } from '../iam/iam.module.js';
import { NotificationsModule } from '../notifications/notifications.js';
import { JobRunner } from '../ops/jobs.js';
import { attestInput, campaignCreate, decisionInput, mappingInput, policyCreate, PolicyService, policyUpdate, reviewInput, versionCreate, versionUpdate } from './policy.service.js';

const id = new ZodPipe(uuidParam);
const listQuery = z.object({ category: z.string().max(40).optional(), status: z.enum(['draft', 'active', 'retired']).optional(), search: z.string().max(200).optional() });
const coverageQuery = z.object({ frameworkId: z.string().uuid(), orgUnitId: z.string().uuid() });
const noteInput = z.object({ note: z.string().trim().min(5).max(2000) });
const excuseInput = z.object({ userId: z.string().uuid(), reason: z.string().trim().min(5).max(2000) });
const responsesQuery = z.object({ status: z.enum(['pending', 'attested', 'declined', 'overdue', 'excused']).optional() });

@ApiTags('Policies')
@ApiBearerAuth()
@Controller()
export class PolicyController {
  constructor(private readonly db: Db, private readonly policies: PolicyService) {}

  @Get('policies')
  @RequirePermission('POLICY', 'DISPLAY', 'any')
  list(@CurrentUser() u: string, @Query(new ZodPipe(listQuery)) f: z.infer<typeof listQuery>) {
    return this.db.tx((q) => this.policies.list(q, u, f));
  }

  @Get('policies/coverage')
  @RequirePermission('COMPLIANCE', 'DISPLAY', 'any')
  coverage(@CurrentUser() u: string, @Query(new ZodPipe(coverageQuery)) f: z.infer<typeof coverageQuery>) {
    return this.db.tx((q) => this.policies.coverage(q, u, f.frameworkId, f.orgUnitId));
  }

  @Post('policies')
  @ApiZodBody(policyCreate)
  @RequirePermission('POLICY', 'CHANGE', 'any')
  create(@CurrentUser() u: string, @Body(new ZodPipe(policyCreate)) body: z.infer<typeof policyCreate>) {
    return this.db.tx((q) => this.policies.create(q, u, body));
  }

  @Get('policies/:id')
  @RequirePermission('POLICY', 'DISPLAY', 'any')
  async get(@CurrentUser() u: string, @Param('id', id) pid: string, @Res({ passthrough: true }) res: Response) {
    const p = await this.db.tx((q) => this.policies.detail(q, u, pid));
    setEtag(res, p.version);
    return p;
  }

  @Patch('policies/:id')
  @ApiZodBody(policyUpdate)
  @RequirePermission('POLICY', 'CHANGE', 'any')
  async update(@CurrentUser() u: string, @Param('id', id) pid: string, @Headers('if-match') ifMatch: string | undefined, @Body(new ZodPipe(policyUpdate)) body: z.infer<typeof policyUpdate>, @Res({ passthrough: true }) res: Response) {
    const p = await this.db.tx((q) => this.policies.update(q, u, pid, requireIfMatch(ifMatch), body));
    setEtag(res, p.version);
    return p;
  }

  @Post('policies/:id/retire')
  @HttpCode(200)
  @ApiZodBody(noteInput)
  @RequirePermission('POLICY', 'APPROVE', 'any')
  retire(@CurrentUser() u: string, @Param('id', id) pid: string, @Body(new ZodPipe(noteInput)) body: z.infer<typeof noteInput>) {
    return this.db.tx((q) => this.policies.retire(q, u, pid, body.note));
  }

  @Post('policies/:id/versions')
  @ApiZodBody(versionCreate)
  @RequirePermission('POLICY', 'CHANGE', 'any')
  newVersion(@CurrentUser() u: string, @Param('id', id) pid: string, @Body(new ZodPipe(versionCreate)) body: z.infer<typeof versionCreate>) {
    return this.db.tx((q) => this.policies.newVersion(q, u, pid, body));
  }

  @Post('policies/:id/reviews')
  @ApiZodBody(reviewInput)
  @RequirePermission('POLICY', 'DISPLAY', 'any')
  review(@CurrentUser() u: string, @Param('id', id) pid: string, @Body(new ZodPipe(reviewInput)) body: z.infer<typeof reviewInput>) {
    return this.db.tx((q) => this.policies.review(q, u, pid, body));
  }

  @Put('policies/:id/mappings')
  @ApiZodBody(mappingInput)
  @RequirePermission('POLICY', 'CHANGE', 'any')
  map(@CurrentUser() u: string, @Param('id', id) pid: string, @Body(new ZodPipe(mappingInput)) body: z.infer<typeof mappingInput>) {
    return this.db.tx((q) => this.policies.map(q, u, pid, body));
  }

  @Get('policy-versions/:id')
  @RequirePermission('POLICY', 'DISPLAY', 'any')
  version(@CurrentUser() u: string, @Param('id', id) vid: string) {
    return this.db.tx((q) => this.policies.version(q, u, vid));
  }

  @Patch('policy-versions/:id')
  @ApiZodBody(versionUpdate)
  @RequirePermission('POLICY', 'CHANGE', 'any')
  editVersion(@CurrentUser() u: string, @Param('id', id) vid: string, @Body(new ZodPipe(versionUpdate)) body: z.infer<typeof versionUpdate>) {
    return this.db.tx((q) => this.policies.editVersion(q, u, vid, body));
  }

  @Post('policy-versions/:id/submit')
  @HttpCode(200)
  @RequirePermission('POLICY', 'CHANGE', 'any')
  submit(@CurrentUser() u: string, @Param('id', id) vid: string) {
    return this.db.tx((q) => this.policies.submit(q, u, vid));
  }

  @Post('policy-versions/:id/decision')
  @HttpCode(200)
  @ApiZodBody(decisionInput)
  @RequirePermission('POLICY', 'APPROVE', 'any')
  decide(@CurrentUser() u: string, @Param('id', id) vid: string, @Body(new ZodPipe(decisionInput)) body: z.infer<typeof decisionInput>) {
    return this.db.tx((q) => this.policies.decide(q, u, vid, body));
  }

  // ----- attestations -----
  @Get('attestation-campaigns')
  @RequirePermission('POLICY', 'CAMPAIGN', 'any')
  campaigns() {
    return this.db.tx((q) => this.policies.listCampaigns(q));
  }

  @Post('attestation-campaigns')
  @ApiZodBody(campaignCreate)
  @RequirePermission('POLICY', 'CAMPAIGN', 'any')
  createCampaign(@CurrentUser() u: string, @Body(new ZodPipe(campaignCreate)) body: z.infer<typeof campaignCreate>) {
    return this.db.tx((q) => this.policies.createCampaign(q, u, body));
  }

  @Get('attestation-campaigns/:id')
  @RequirePermission('POLICY', 'CAMPAIGN', 'any')
  campaign(@CurrentUser() u: string, @Param('id', id) cid: string) {
    return this.db.tx((q) => this.policies.campaign(q, u, cid));
  }

  @Get('attestation-campaigns/:id/responses')
  @RequirePermission('POLICY', 'CAMPAIGN', 'any')
  responses(@CurrentUser() u: string, @Param('id', id) cid: string, @Query(new ZodPipe(responsesQuery)) f: z.infer<typeof responsesQuery>) {
    return this.db.tx((q) => this.policies.responses(q, u, cid, f.status));
  }

  @Post('attestation-campaigns/:id/launch')
  @HttpCode(200)
  @RequirePermission('POLICY', 'CAMPAIGN', 'any')
  launch(@CurrentUser() u: string, @Param('id', id) cid: string) {
    return this.db.tx((q) => this.policies.launch(q, u, cid));
  }

  @Post('attestation-campaigns/:id/refresh-audience')
  @HttpCode(200)
  @RequirePermission('POLICY', 'CAMPAIGN', 'any')
  refresh(@CurrentUser() u: string, @Param('id', id) cid: string) {
    return this.db.tx((q) => this.policies.launch(q, u, cid, true));
  }

  @Post('attestation-campaigns/:id/excuse')
  @HttpCode(200)
  @ApiZodBody(excuseInput)
  @RequirePermission('POLICY', 'CAMPAIGN', 'any')
  excuse(@CurrentUser() u: string, @Param('id', id) cid: string, @Body(new ZodPipe(excuseInput)) body: z.infer<typeof excuseInput>) {
    return this.db.tx((q) => this.policies.excuse(q, u, cid, body.userId, body.reason));
  }

  @Post('attestation-campaigns/:id/close')
  @HttpCode(200)
  @RequirePermission('POLICY', 'CAMPAIGN', 'any')
  close(@CurrentUser() u: string, @Param('id', id) cid: string) {
    return this.db.tx((q) => this.policies.close(q, u, cid));
  }

  /** Any signed-in person: their own open attestations, and their answer. */
  @Get('me/attestations')
  mine(@CurrentUser() u: string) {
    return this.db.tx((q) => this.policies.mine(q, u));
  }

  @Post('me/attestations/:campaignId')
  @HttpCode(200)
  @ApiZodBody(attestInput)
  attest(@CurrentUser() u: string, @Param('campaignId', id) cid: string, @Body(new ZodPipe(attestInput)) body: z.infer<typeof attestInput>) {
    return this.db.tx((q) => this.policies.attest(q, u, cid, body));
  }
}

@Injectable()
export class PolicyJobs {
  @Inject(JobRunner) private readonly jobs!: JobRunner;
  constructor(private readonly db: Db, private readonly policies: PolicyService) {}

  @Cron('20 1 * * *', { name: 'policy-daily' })
  cron() {
    return this.jobs.run('policy-daily', () => this.runAll(), { leaseSeconds: 600 });
  }

  async runAll() {
    const tenants = await this.db.global((q) => q.query<{ id: string }>("SELECT id FROM tenant WHERE status = 'active' AND move_state IS NULL"));
    let n = 0;
    for (const t of tenants) n += (await this.runTenant(t.id)).published;
    return n;
  }

  runTenant(tenantId: string) {
    return this.db.txAs(tenantId, null, (q) => this.policies.daily(q));
  }
}

@Module({
  imports: [IamModule, CustomizingModule, NotificationsModule, ControlsModule],
  controllers: [PolicyController],
  providers: [PolicyService, PolicyJobs],
})
export class PolicyModule {}
