import { Body, Controller, Get, Headers, HttpCode, Inject, Injectable, Module, Optional, Param, Patch, Post, Put, Query, Res } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { z } from 'zod';
import { AuditService } from '../audit/audit.service.js';
import { APP_CONFIG, AppConfig } from '../common/config.js';
import { requireIfMatch, setEtag } from '../common/etag.js';
import { ApiZodBody, uuidParam, ZodPipe } from '../common/zod.js';
import { ControlsModule } from '../controls/controls.module.js';
import { CustomizingModule } from '../customizing/customizing.js';
import { Db } from '../database/db.service.js';
import { EvidenceModule } from '../evidence/evidence.module.js';
import { CurrentUser, RequirePermission } from '../iam/decorators.js';
import { IamModule } from '../iam/iam.module.js';
import { IssuesModule } from '../issues/issues.js';
import { NotificationsModule } from '../notifications/notifications.js';
import { JobRunner } from '../ops/jobs.js';
import { RiskModule } from '../risk/risk.module.js';
import { AiEvaluator } from './evals.js';
import { dismissInput, emergingCreate, EmergingRiskService, emergingUpdate, promoteInput, signalIngest, tagInput } from './emerging.service.js';
import { AiGateway } from './gateway.js';
import { AI_ASSESSMENT_ITEMS, AiGovernanceService, answersInput, assessmentDecision, systemInput, systemUpdate } from './governance.service.js';
import { AI_PROVIDER, type ModelProvider, providerFactory } from './provider.js';
import { decisionInput as regDecision, feedInput, feedUpdate, impactEdit, intakeInput, RegChangeService, reviewInput } from './regchange.service.js';
import { decisionInput, extractionInput, narrativeInput, SuggestionService } from './suggestions.service.js';
import { TASKS } from './tasks.js';

const id = new ZodPipe(uuidParam);
const settingsInput = z.object({
  enabled: z.boolean().optional(),
  monthlyTokenLimit: z.number().int().min(0).max(1_000_000_000).optional(),
  disabledTasks: z.array(z.enum(Object.keys(TASKS) as [string, ...string[]])).max(20).optional(),
});
const suggestionQuery = z.object({ status: z.enum(['pending', 'accepted', 'rejected', 'expired', 'superseded']).optional(), kind: z.string().max(40).optional(), targetType: z.string().max(40).optional(), targetId: z.string().uuid().optional() });
const callQuery = z.object({ task: z.string().max(40).optional(), status: z.enum(['ok', 'error', 'refused', 'invalid_output']).optional(), purposeId: z.string().uuid().optional() });
const requirementsInput = z.object({ controlId: z.string().uuid(), frameworkId: z.string().uuid() });
const riskIdInput = z.object({ riskId: z.string().uuid() });

@ApiTags('AI assistance')
@ApiBearerAuth()
@Controller('ai')
export class AiController {
  constructor(
    private readonly db: Db,
    private readonly gateway: AiGateway,
    private readonly suggestions: SuggestionService,
    private readonly evaluator: AiEvaluator,
    private readonly reg: RegChangeService,
    private readonly emerging: EmergingRiskService,
    private readonly governance: AiGovernanceService,
    private readonly audit: AuditService,
    @Optional() @Inject(AI_PROVIDER) private readonly provider: ModelProvider | null,
  ) {}

  @Get('settings')
  settings() {
    return this.db.tx((q) => this.gateway.settings(q));
  }

  /** AIA-05: the per-tenant switch. Turning AI on registers the platform's assistant in the AI inventory. */
  @Put('settings')
  @ApiZodBody(settingsInput)
  @RequirePermission('AI', 'CONFIGURE', 'tenant')
  update(@CurrentUser() u: string, @Body(new ZodPipe(settingsInput)) body: z.infer<typeof settingsInput>) {
    return this.db.tx(async (q) => {
      const before = await this.gateway.settings(q);
      await q.query('UPDATE tenant SET ai_enabled = coalesce($2, ai_enabled), ai_monthly_token_limit = coalesce($3, ai_monthly_token_limit), ai_disabled_tasks = coalesce($4, ai_disabled_tasks) WHERE id = $1', [
        q.tenantId, body.enabled ?? null, body.monthlyTokenLimit ?? null, body.disabledTasks ?? null,
      ]);
      if (body.enabled && this.provider) await this.governance.registerPlatformAssistant(q, u, this.provider);
      await this.audit.record(q, { objectType: 'TENANT', objectId: q.tenantId!, action: 'update', before: { aiEnabled: before.enabled, aiMonthlyTokenLimit: before.monthlyTokenLimit, aiDisabledTasks: before.disabledTasks }, after: { ...body } });
      return this.gateway.settings(q);
    });
  }

  @Get('calls')
  @RequirePermission('AI', 'LOGS', 'any')
  calls(@Query(new ZodPipe(callQuery)) f: z.infer<typeof callQuery>) {
    return this.db.tx((q) =>
      q.query(
        `SELECT id, task, purpose_type, purpose_id, provider, model, region, redactions, input_tokens, output_tokens, latency_ms, status, error, user_id, created_at FROM ai_call
          WHERE ($1::text IS NULL OR task = $1) AND ($2::text IS NULL OR status = $2) AND ($3::uuid IS NULL OR purpose_id = $3) ORDER BY created_at DESC LIMIT 500`,
        [f.task ?? null, f.status ?? null, f.purposeId ?? null],
      ),
    );
  }

  /** The prompt exactly as sent (personal data already replaced) and the raw response. */
  @Get('calls/:id')
  @RequirePermission('AI', 'LOGS', 'any')
  call(@Param('id', id) cid: string) {
    return this.db.tx((q) => q.one('SELECT * FROM ai_call WHERE id = $1', [cid]));
  }

  // ----- suggestions -----
  @Get('suggestions')
  list(@CurrentUser() u: string, @Query(new ZodPipe(suggestionQuery)) f: z.infer<typeof suggestionQuery>) {
    return this.db.tx((q) => this.suggestions.list(q, u, f));
  }

  @Get('suggestions/:id')
  get(@CurrentUser() u: string, @Param('id', id) sid: string) {
    return this.db.tx((q) => this.suggestions.get(q, u, sid));
  }

  @Post('suggestions/:id/decision')
  @HttpCode(200)
  @ApiZodBody(decisionInput)
  decide(@CurrentUser() u: string, @Param('id', id) sid: string, @Body(new ZodPipe(decisionInput)) body: z.infer<typeof decisionInput>) {
    return this.db.tx((q) => this.suggestions.decide(q, u, sid, body, { ...this.reg.appliers(q, u), ...this.emerging.appliers(q, u) } as never));
  }

  @Post('suggest/risk-category')
  @ApiZodBody(riskIdInput)
  @RequirePermission('RISK', 'DISPLAY', 'any')
  category(@CurrentUser() u: string, @Body(new ZodPipe(riskIdInput)) body: z.infer<typeof riskIdInput>) {
    return this.db.tx((q) => this.suggestions.suggestCategory(q, u, body.riskId));
  }

  @Post('suggest/duplicate-risks')
  @ApiZodBody(riskIdInput)
  @RequirePermission('RISK', 'DISPLAY', 'any')
  duplicates(@CurrentUser() u: string, @Body(new ZodPipe(riskIdInput)) body: z.infer<typeof riskIdInput>) {
    return this.db.tx((q) => this.suggestions.suggestDuplicates(q, u, body.riskId));
  }

  @Post('suggest/control-requirements')
  @ApiZodBody(requirementsInput)
  @RequirePermission('CONTROL', 'DISPLAY', 'any')
  requirements(@CurrentUser() u: string, @Body(new ZodPipe(requirementsInput)) body: z.infer<typeof requirementsInput>) {
    return this.db.tx((q) => this.suggestions.suggestRequirements(q, u, body.controlId, body.frameworkId));
  }

  @Post('suggest/evidence-extraction')
  @ApiZodBody(extractionInput)
  @RequirePermission('EVIDENCE', 'DISPLAY', 'any')
  extraction(@CurrentUser() u: string, @Body(new ZodPipe(extractionInput)) body: z.infer<typeof extractionInput>) {
    return this.db.tx((q) => this.suggestions.suggestExtraction(q, u, body));
  }

  @Get('documents/:id/facts')
  @RequirePermission('EVIDENCE', 'DISPLAY', 'any')
  facts(@CurrentUser() u: string, @Param('id', id) did: string) {
    return this.db.tx((q) => this.suggestions.facts(q, u, did));
  }

  @Post('suggest/narrative')
  @ApiZodBody(narrativeInput)
  narrative(@CurrentUser() u: string, @Body(new ZodPipe(narrativeInput)) body: z.infer<typeof narrativeInput>) {
    return this.db.tx((q) => this.suggestions.suggestNarrative(q, u, body));
  }

  // ----- evaluation and monitoring (AIA-06) -----
  @Post('evaluations')
  @RequirePermission('AI', 'CONFIGURE', 'any')
  evaluate(@CurrentUser() u: string) {
    return this.db.tx((q) => this.evaluator.run(q, u));
  }

  @Get('evaluations')
  @RequirePermission('AI', 'LOGS', 'any')
  evaluations() {
    return this.db.tx((q) => q.query('SELECT id, provider, model, metrics, passed, created_by, created_at FROM ai_eval_run ORDER BY created_at DESC LIMIT 100'));
  }

  @Get('monitoring')
  @RequirePermission('AI', 'LOGS', 'any')
  monitoring() {
    return this.db.tx((q) => this.evaluator.monitoring(q));
  }
}

@ApiTags('Regulatory change')
@ApiBearerAuth()
@Controller()
export class RegChangeController {
  constructor(private readonly db: Db, private readonly reg: RegChangeService) {}

  @Get('reg-feeds')
  @RequirePermission('REG_CHANGE', 'DISPLAY', 'any')
  feeds() {
    return this.db.tx((q) => this.reg.listFeeds(q));
  }

  @Post('reg-feeds')
  @ApiZodBody(feedInput)
  @RequirePermission('REG_CHANGE', 'CHANGE', 'any')
  createFeed(@CurrentUser() u: string, @Body(new ZodPipe(feedInput)) body: z.infer<typeof feedInput>) {
    return this.db.tx((q) => this.reg.createFeed(q, u, body));
  }

  @Patch('reg-feeds/:id')
  @ApiZodBody(feedUpdate)
  @RequirePermission('REG_CHANGE', 'CHANGE', 'any')
  updateFeed(@CurrentUser() u: string, @Param('id', id) fid: string, @Body(new ZodPipe(feedUpdate)) body: z.infer<typeof feedUpdate>) {
    return this.db.tx((q) => this.reg.updateFeed(q, u, fid, body));
  }

  @Post('reg-feeds/:id/poll')
  @HttpCode(200)
  @RequirePermission('REG_CHANGE', 'CHANGE', 'any')
  poll(@Param('id', id) fid: string) {
    return this.db.tx((q) => this.reg.poll(q, fid));
  }

  @Post('reg-changes/intake')
  @ApiZodBody(intakeInput)
  @RequirePermission('REG_CHANGE', 'CHANGE', 'any')
  intake(@CurrentUser() u: string, @Body(new ZodPipe(intakeInput)) body: z.infer<typeof intakeInput>) {
    return this.db.tx((q) => this.reg.intake(q, u, body));
  }

  @Get('reg-changes')
  @RequirePermission('REG_CHANGE', 'DISPLAY', 'any')
  list(@Query(new ZodPipe(z.object({ status: z.string().max(20).optional(), regulator: z.string().max(40).optional() }))) f: { status?: string; regulator?: string }) {
    return this.db.tx((q) => this.reg.list(q, f));
  }

  @Get('reg-changes/:id')
  @RequirePermission('REG_CHANGE', 'DISPLAY', 'any')
  async get(@CurrentUser() u: string, @Param('id', id) cid: string, @Res({ passthrough: true }) res: Response) {
    const c = await this.db.tx((q) => this.reg.change(q, u, cid));
    setEtag(res, c.version);
    return c;
  }

  @Post('reg-changes/:id/assign')
  @HttpCode(200)
  @ApiZodBody(reviewInput)
  @RequirePermission('REG_CHANGE', 'REVIEW', 'any')
  assign(@CurrentUser() u: string, @Param('id', id) cid: string, @Body(new ZodPipe(reviewInput)) body: z.infer<typeof reviewInput>) {
    return this.db.tx((q) => this.reg.assign(q, u, cid, body));
  }

  @Post('reg-changes/:id/analyse')
  @HttpCode(200)
  @RequirePermission('REG_CHANGE', 'DISPLAY', 'any')
  analyse(@CurrentUser() u: string, @Param('id', id) cid: string) {
    return this.db.tx((q) => this.reg.analyse(q, u, cid));
  }

  @Put('reg-changes/:id/impacts')
  @ApiZodBody(impactEdit)
  @RequirePermission('REG_CHANGE', 'REVIEW', 'any')
  impact(@CurrentUser() u: string, @Param('id', id) cid: string, @Body(new ZodPipe(impactEdit)) body: z.infer<typeof impactEdit>) {
    return this.db.tx((q) => this.reg.editImpact(q, u, cid, body));
  }

  @Post('reg-changes/:id/decision')
  @HttpCode(200)
  @ApiZodBody(regDecision)
  @RequirePermission('REG_CHANGE', 'REVIEW', 'any')
  decide(@CurrentUser() u: string, @Param('id', id) cid: string, @Headers('if-match') ifMatch: string | undefined, @Body(new ZodPipe(regDecision)) body: z.infer<typeof regDecision>) {
    return this.db.tx((q) => this.reg.decide(q, u, cid, requireIfMatch(ifMatch), body));
  }
}

@ApiTags('Emerging risk')
@ApiBearerAuth()
@Controller()
export class EmergingController {
  constructor(private readonly db: Db, private readonly er: EmergingRiskService) {}

  @Get('emerging-risks')
  @RequirePermission('EMERGING_RISK', 'DISPLAY', 'any')
  list(@CurrentUser() u: string, @Query(new ZodPipe(z.object({ status: z.enum(['watch', 'assess', 'promoted', 'dismissed']).optional() }))) f: { status?: string }) {
    return this.db.tx((q) => this.er.list(q, u, f.status));
  }

  @Post('emerging-risks')
  @ApiZodBody(emergingCreate)
  @RequirePermission('EMERGING_RISK', 'CHANGE', 'any')
  create(@CurrentUser() u: string, @Body(new ZodPipe(emergingCreate)) body: z.infer<typeof emergingCreate>) {
    return this.db.tx((q) => this.er.create(q, u, body));
  }

  @Get('emerging-risks/:id')
  @RequirePermission('EMERGING_RISK', 'DISPLAY', 'any')
  async get(@CurrentUser() u: string, @Param('id', id) eid: string, @Res({ passthrough: true }) res: Response) {
    const e = await this.db.tx((q) => this.er.get(q, u, eid));
    setEtag(res, e.version);
    return e;
  }

  @Patch('emerging-risks/:id')
  @ApiZodBody(emergingUpdate)
  @RequirePermission('EMERGING_RISK', 'CHANGE', 'any')
  update(@CurrentUser() u: string, @Param('id', id) eid: string, @Headers('if-match') ifMatch: string | undefined, @Body(new ZodPipe(emergingUpdate)) body: z.infer<typeof emergingUpdate>) {
    return this.db.tx((q) => this.er.update(q, u, eid, requireIfMatch(ifMatch), body));
  }

  @Post('emerging-risks/:id/promote')
  @HttpCode(200)
  @ApiZodBody(promoteInput)
  @RequirePermission('EMERGING_RISK', 'CHANGE', 'any')
  promote(@CurrentUser() u: string, @Param('id', id) eid: string, @Body(new ZodPipe(promoteInput)) body: z.infer<typeof promoteInput>) {
    return this.db.tx((q) => this.er.promote(q, u, eid, body));
  }

  @Post('emerging-risks/:id/dismiss')
  @HttpCode(200)
  @ApiZodBody(dismissInput)
  @RequirePermission('EMERGING_RISK', 'CHANGE', 'any')
  dismiss(@CurrentUser() u: string, @Param('id', id) eid: string, @Body(new ZodPipe(dismissInput)) body: z.infer<typeof dismissInput>) {
    return this.db.tx((q) => this.er.dismiss(q, u, eid, body.reason));
  }

  @Get('signals')
  @RequirePermission('EMERGING_RISK', 'DISPLAY', 'any')
  signals(@Query(new ZodPipe(z.object({ untagged: z.stringbool().optional(), emergingRiskId: z.string().uuid().optional() }))) f: { untagged?: boolean; emergingRiskId?: string }) {
    return this.db.tx((q) => this.er.signals(q, f));
  }

  @Post('signals')
  @ApiZodBody(signalIngest)
  @RequirePermission('EMERGING_RISK', 'CHANGE', 'any')
  ingest(@CurrentUser() u: string, @Body(new ZodPipe(signalIngest)) body: z.infer<typeof signalIngest>) {
    return this.db.tx((q) => this.er.ingest(q, u, body));
  }

  @Put('signals/:id/tags')
  @ApiZodBody(tagInput)
  @RequirePermission('EMERGING_RISK', 'CHANGE', 'any')
  tag(@CurrentUser() u: string, @Param('id', id) sid: string, @Body(new ZodPipe(tagInput)) body: z.infer<typeof tagInput>) {
    return this.db.tx((q) => this.er.tag(q, u, sid, body));
  }

  @Post('signals/:id/suggest-tags')
  @HttpCode(200)
  @RequirePermission('EMERGING_RISK', 'DISPLAY', 'any')
  suggest(@CurrentUser() u: string, @Param('id', id) sid: string) {
    return this.db.tx((q) => this.er.suggestTags(q, u, sid));
  }
}

@ApiTags('AI governance')
@ApiBearerAuth()
@Controller()
export class AiGovernanceController {
  constructor(private readonly db: Db, private readonly gov: AiGovernanceService) {}

  @Get('ai-systems/assessment-items')
  @RequirePermission('AI_SYSTEM', 'DISPLAY', 'any')
  items() {
    return AI_ASSESSMENT_ITEMS;
  }

  @Get('ai-systems')
  @RequirePermission('AI_SYSTEM', 'DISPLAY', 'any')
  list(@CurrentUser() u: string) {
    return this.db.tx((q) => this.gov.list(q, u));
  }

  @Post('ai-systems')
  @ApiZodBody(systemInput)
  @RequirePermission('AI_SYSTEM', 'CHANGE', 'any')
  create(@CurrentUser() u: string, @Body(new ZodPipe(systemInput)) body: z.infer<typeof systemInput>) {
    return this.db.tx(async (q) => this.gov.system(q, u, await this.gov.create(q, u, body)));
  }

  @Get('ai-systems/:id')
  @RequirePermission('AI_SYSTEM', 'DISPLAY', 'any')
  async get(@CurrentUser() u: string, @Param('id', id) sid: string, @Res({ passthrough: true }) res: Response) {
    const s = await this.db.tx((q) => this.gov.system(q, u, sid));
    setEtag(res, s.version);
    return s;
  }

  @Patch('ai-systems/:id')
  @ApiZodBody(systemUpdate)
  @RequirePermission('AI_SYSTEM', 'CHANGE', 'any')
  update(@CurrentUser() u: string, @Param('id', id) sid: string, @Headers('if-match') ifMatch: string | undefined, @Body(new ZodPipe(systemUpdate)) body: z.infer<typeof systemUpdate>) {
    return this.db.tx((q) => this.gov.update(q, u, sid, requireIfMatch(ifMatch), body));
  }

  @Put('ai-systems/:id/risks')
  @ApiZodBody(z.object({ riskId: z.string().uuid(), linked: z.boolean().default(true) }))
  @RequirePermission('AI_SYSTEM', 'CHANGE', 'any')
  link(@CurrentUser() u: string, @Param('id', id) sid: string, @Body(new ZodPipe(z.object({ riskId: z.string().uuid(), linked: z.boolean().default(true) }))) body: { riskId: string; linked: boolean }) {
    return this.db.tx((q) => this.gov.linkRisk(q, u, sid, body.riskId, body.linked));
  }

  @Post('ai-systems/:id/assessments')
  @RequirePermission('AI_SYSTEM', 'ASSESS', 'any')
  start(@CurrentUser() u: string, @Param('id', id) sid: string) {
    return this.db.tx((q) => this.gov.startAssessment(q, u, sid));
  }

  @Get('ai-assessments/:id')
  @RequirePermission('AI_SYSTEM', 'DISPLAY', 'any')
  async assessment(@CurrentUser() u: string, @Param('id', id) aid: string, @Res({ passthrough: true }) res: Response) {
    const a = await this.db.tx((q) => this.gov.assessment(q, u, aid));
    setEtag(res, a.rowVersion);
    return a;
  }

  @Put('ai-assessments/:id/answers')
  @ApiZodBody(answersInput)
  @RequirePermission('AI_SYSTEM', 'ASSESS', 'any')
  async answer(@CurrentUser() u: string, @Param('id', id) aid: string, @Headers('if-match') ifMatch: string | undefined, @Body(new ZodPipe(answersInput)) body: z.infer<typeof answersInput>, @Res({ passthrough: true }) res: Response) {
    const a = await this.db.tx((q) => this.gov.answer(q, u, aid, requireIfMatch(ifMatch), body));
    setEtag(res, a.rowVersion);
    return a;
  }

  @Post('ai-assessments/:id/submit')
  @HttpCode(200)
  @RequirePermission('AI_SYSTEM', 'ASSESS', 'any')
  submit(@CurrentUser() u: string, @Param('id', id) aid: string) {
    return this.db.tx((q) => this.gov.submit(q, u, aid));
  }

  @Post('ai-assessments/:id/decision')
  @HttpCode(200)
  @ApiZodBody(assessmentDecision)
  @RequirePermission('AI_SYSTEM', 'APPROVE', 'any')
  decide(@CurrentUser() u: string, @Param('id', id) aid: string, @Body(new ZodPipe(assessmentDecision)) body: z.infer<typeof assessmentDecision>) {
    return this.db.tx((q) => this.gov.decide(q, u, aid, body));
  }
}

@Injectable()
export class AiJobs {
  @Inject(JobRunner) private readonly jobs!: JobRunner;
  constructor(
    @Inject(APP_CONFIG) private readonly cfg: AppConfig,
    private readonly db: Db,
    private readonly reg: RegChangeService,
    private readonly emerging: EmergingRiskService,
    private readonly suggestions: SuggestionService,
  ) {}

  private async eachTenant(fn: (tenantId: string) => Promise<unknown>) {
    const tenants = await this.db.global((q) => q.query<{ id: string }>("SELECT id FROM tenant WHERE status = 'active' AND move_state IS NULL"));
    for (const t of tenants) await fn(t.id);
    return tenants.length;
  }

  @Cron('7 * * * *', { name: 'reg-feeds' })
  feeds() {
    return this.jobs.run('reg-feeds', () => this.eachTenant((t) => this.db.txAs(t, null, (q) => this.reg.pollAll(q))), { leaseSeconds: 1800 });
  }

  @Cron('35 2 * * *', { name: 'ai-housekeeping' })
  housekeeping() {
    return this.jobs.run('ai-housekeeping', () => this.eachTenant((t) => this.runTenant(t)), { leaseSeconds: 1800 });
  }

  /** Expiry, reminders, closing finished regulatory changes and trimming call logs past retention. */
  runTenant(tenantId: string) {
    return this.db.txAs(tenantId, null, async (q) => ({
      expired: await this.suggestions.expire(q),
      remindersSent: await this.emerging.remind(q),
      regClosed: await this.reg.closeFinished(q),
      logsDeleted: (await q.query(`DELETE FROM ai_call WHERE created_at < now() - make_interval(days => $1) RETURNING id`, [this.cfg.AI_LOG_RETENTION_DAYS])).length,
    }));
  }
}

@Module({
  imports: [IamModule, CustomizingModule, IssuesModule, NotificationsModule, ControlsModule, EvidenceModule, RiskModule],
  controllers: [AiController, RegChangeController, EmergingController, AiGovernanceController],
  providers: [
    { provide: AI_PROVIDER, inject: [APP_CONFIG], useFactory: providerFactory },
    AiGateway, SuggestionService, AiEvaluator, RegChangeService, EmergingRiskService, AiGovernanceService, AiJobs,
  ],
})
export class AiModule {}
