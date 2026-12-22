import { Body, Controller, Delete, Get, Headers, HttpCode, Module, Param, Patch, Post, Query, Res } from '@nestjs/common';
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
import { TprmModule } from '../tprm/tprm.module.js';
import { BcmService, biaInput, decisionInput, dependencyInput, exerciseComplete, exerciseCreate, planCreate, planRevise, processCreate, processUpdate } from './bcm.service.js';

const processQuery = z.object({ criticality: z.enum(['critical', 'high', 'medium', 'low']).optional(), status: z.enum(['active', 'retired']).optional() });
const depType = z.enum(['process', 'vendor_service', 'asset']);
const id = new ZodPipe(uuidParam);

@ApiTags('Business continuity')
@ApiBearerAuth()
@Controller()
export class BcmController {
  constructor(private readonly db: Db, private readonly bcm: BcmService) {}

  // ----- processes -----
  @Get('processes')
  @RequirePermission('BCM', 'DISPLAY', 'any')
  processes(@CurrentUser() u: string, @Query(new ZodPipe(processQuery)) f: z.infer<typeof processQuery>) {
    return this.db.tx((q) => this.bcm.listProcesses(q, u, f));
  }

  @Get('processes/resilience-summary')
  @RequirePermission('BCM', 'DISPLAY', 'any')
  summary(@CurrentUser() u: string) {
    return this.db.tx((q) => this.bcm.resilienceSummary(q, u));
  }

  @Get('bcm/metrics')
  @RequirePermission('BCM', 'DISPLAY', 'any')
  metrics(@CurrentUser() u: string) {
    return this.db.tx((q) => this.bcm.metrics(q, u));
  }

  @Post('processes')
  @ApiZodBody(processCreate)
  @RequirePermission('BCM', 'CHANGE', 'any')
  createProcess(@CurrentUser() u: string, @Body(new ZodPipe(processCreate)) body: z.infer<typeof processCreate>) {
    return this.db.tx((q) => this.bcm.createProcess(q, u, body));
  }

  @Get('processes/:id')
  @RequirePermission('BCM', 'DISPLAY', 'any')
  async process(@CurrentUser() u: string, @Param('id', id) pid: string, @Res({ passthrough: true }) res: Response) {
    const p = await this.db.tx((q) => this.bcm.processDetail(q, u, pid));
    setEtag(res, p.version);
    return p;
  }

  @Patch('processes/:id')
  @ApiZodBody(processUpdate)
  @RequirePermission('BCM', 'CHANGE', 'any')
  async updateProcess(@CurrentUser() u: string, @Param('id', id) pid: string, @Headers('if-match') ifMatch: string | undefined, @Body(new ZodPipe(processUpdate)) body: z.infer<typeof processUpdate>, @Res({ passthrough: true }) res: Response) {
    const p = await this.db.tx((q) => this.bcm.updateProcess(q, u, pid, requireIfMatch(ifMatch), body));
    setEtag(res, p.version);
    return p;
  }

  @Post('processes/:id/dependencies')
  @ApiZodBody(dependencyInput)
  @RequirePermission('BCM', 'CHANGE', 'any')
  addDep(@CurrentUser() u: string, @Param('id', id) pid: string, @Body(new ZodPipe(dependencyInput)) body: z.infer<typeof dependencyInput>) {
    return this.db.tx((q) => this.bcm.addDependency(q, u, pid, body));
  }

  @Delete('processes/:id/dependencies/:type/:dependsId')
  @RequirePermission('BCM', 'CHANGE', 'any')
  removeDep(@CurrentUser() u: string, @Param('id', id) pid: string, @Param('type', new ZodPipe(depType)) type: string, @Param('dependsId', id) did: string) {
    return this.db.tx((q) => this.bcm.removeDependency(q, u, pid, type, did));
  }

  // ----- BIA -----
  @Get('processes/:id/bias')
  @RequirePermission('BCM', 'DISPLAY', 'any')
  bias(@CurrentUser() u: string, @Param('id', id) pid: string) {
    return this.db.tx((q) => this.bcm.listBias(q, u, pid));
  }

  @Post('processes/:id/bias')
  @ApiZodBody(biaInput)
  @RequirePermission('BCM', 'CHANGE', 'any')
  createBia(@CurrentUser() u: string, @Param('id', id) pid: string, @Body(new ZodPipe(biaInput)) body: z.infer<typeof biaInput>) {
    return this.db.tx((q) => this.bcm.createBia(q, u, pid, body));
  }

  @Get('bias/:id')
  @RequirePermission('BCM', 'DISPLAY', 'any')
  bia(@CurrentUser() u: string, @Param('id', id) bid: string) {
    return this.db.tx((q) => this.bcm.bia(q, u, bid));
  }

  @Post('bias/:id/submit')
  @HttpCode(200)
  @RequirePermission('BCM', 'CHANGE', 'any')
  submitBia(@CurrentUser() u: string, @Param('id', id) bid: string) {
    return this.db.tx((q) => this.bcm.submitBia(q, u, bid));
  }

  @Post('bias/:id/decision')
  @HttpCode(200)
  @ApiZodBody(decisionInput)
  @RequirePermission('BCM', 'APPROVE', 'any')
  decideBia(@CurrentUser() u: string, @Param('id', id) bid: string, @Body(new ZodPipe(decisionInput)) body: z.infer<typeof decisionInput>) {
    return this.db.tx((q) => this.bcm.decideBia(q, u, bid, body));
  }

  // ----- plans -----
  @Get('continuity-plans')
  @RequirePermission('BCM', 'DISPLAY', 'any')
  plans(@CurrentUser() u: string) {
    return this.db.tx((q) => this.bcm.listPlans(q, u));
  }

  @Post('continuity-plans')
  @ApiZodBody(planCreate)
  @RequirePermission('BCM', 'CHANGE', 'any')
  createPlan(@CurrentUser() u: string, @Body(new ZodPipe(planCreate)) body: z.infer<typeof planCreate>) {
    return this.db.tx((q) => this.bcm.createPlan(q, u, body));
  }

  @Get('continuity-plans/:id')
  @RequirePermission('BCM', 'DISPLAY', 'any')
  plan(@CurrentUser() u: string, @Param('id', id) pid: string) {
    return this.db.tx((q) => this.bcm.plan(q, u, pid));
  }

  @Patch('continuity-plans/:id')
  @ApiZodBody(planRevise)
  @RequirePermission('BCM', 'CHANGE', 'any')
  updatePlan(@CurrentUser() u: string, @Param('id', id) pid: string, @Body(new ZodPipe(planRevise)) body: z.infer<typeof planRevise>) {
    return this.db.tx((q) => this.bcm.updateDraftPlan(q, u, pid, body));
  }

  @Post('continuity-plans/:id/revisions')
  @ApiZodBody(planRevise)
  @RequirePermission('BCM', 'CHANGE', 'any')
  revise(@CurrentUser() u: string, @Param('id', id) pid: string, @Body(new ZodPipe(planRevise)) body: z.infer<typeof planRevise>) {
    return this.db.tx((q) => this.bcm.revisePlan(q, u, pid, body));
  }

  @Post('continuity-plans/:id/submit')
  @HttpCode(200)
  @RequirePermission('BCM', 'CHANGE', 'any')
  submitPlan(@CurrentUser() u: string, @Param('id', id) pid: string) {
    return this.db.tx((q) => this.bcm.submitPlan(q, u, pid));
  }

  @Post('continuity-plans/:id/decision')
  @HttpCode(200)
  @ApiZodBody(decisionInput)
  @RequirePermission('BCM', 'APPROVE', 'any')
  decidePlan(@CurrentUser() u: string, @Param('id', id) pid: string, @Body(new ZodPipe(decisionInput)) body: z.infer<typeof decisionInput>) {
    return this.db.tx((q) => this.bcm.decidePlan(q, u, pid, body));
  }

  // ----- exercises -----
  @Get('bcm-exercises')
  @RequirePermission('BCM', 'DISPLAY', 'any')
  exercises(@CurrentUser() u: string) {
    return this.db.tx((q) => this.bcm.listExercises(q, u));
  }

  @Post('bcm-exercises')
  @ApiZodBody(exerciseCreate)
  @RequirePermission('BCM', 'CHANGE', 'any')
  schedule(@CurrentUser() u: string, @Body(new ZodPipe(exerciseCreate)) body: z.infer<typeof exerciseCreate>) {
    return this.db.tx((q) => this.bcm.scheduleExercise(q, u, body));
  }

  @Get('bcm-exercises/:id')
  @RequirePermission('BCM', 'DISPLAY', 'any')
  async exercise(@CurrentUser() u: string, @Param('id', id) eid: string, @Res({ passthrough: true }) res: Response) {
    const e = await this.db.tx((q) => this.bcm.exercise(q, u, eid));
    setEtag(res, e.version);
    return e;
  }

  @Post('bcm-exercises/:id/complete')
  @HttpCode(200)
  @ApiZodBody(exerciseComplete)
  @RequirePermission('BCM', 'CHANGE', 'any')
  complete(@CurrentUser() u: string, @Param('id', id) eid: string, @Headers('if-match') ifMatch: string | undefined, @Body(new ZodPipe(exerciseComplete)) body: z.infer<typeof exerciseComplete>) {
    return this.db.tx((q) => this.bcm.completeExercise(q, u, eid, requireIfMatch(ifMatch), body));
  }

  @Post('bcm-exercises/:id/cancel')
  @HttpCode(200)
  @RequirePermission('BCM', 'CHANGE', 'any')
  cancel(@CurrentUser() u: string, @Param('id', id) eid: string) {
    return this.db.tx((q) => this.bcm.cancelExercise(q, u, eid));
  }
}

@Module({
  imports: [IamModule, CustomizingModule, IssuesModule, NotificationsModule, TprmModule],
  controllers: [BcmController],
  providers: [BcmService],
})
export class BcmModule {}
