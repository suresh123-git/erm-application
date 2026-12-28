import { Body, Controller, Delete, Get, Headers, HttpCode, Param, Patch, Post, Query, Res } from '@nestjs/common';
import { ApiBearerAuth, ApiBody, ApiConsumes, ApiQuery, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { z } from 'zod';
import { requireIfMatch, setEtag } from '../common/etag.js';
import { badRequest } from '../common/errors.js';
import { ApiZodBody, uuidParam, ZodPipe } from '../common/zod.js';
import { Db } from '../database/db.service.js';
import { CurrentUser, RequirePermission } from '../iam/decorators.js';
import { actionCreate, actionListQuery, actionUpdate, ActionService, treatmentInput } from './actions.service.js';
import { appetiteCreate, AppetiteService } from './appetite.service.js';
import { assessmentInput, assessmentUpdate, AssessmentService } from './assessments.service.js';
import { bulkValues, indicatorCreate, indicatorUpdate, IndicatorService, valueInput } from './indicators.service.js';
import { bulkUpdate, riskCreate, riskListQuery, riskUpdate, RiskService } from './risks.service.js';
import { distributeInput, savedViewInput, SavedViewService, templateCreate, TemplateService } from './templates.service.js';

const retireInput = z.object({ reason: z.string().trim().min(10).max(2000) });
const profileCreate = z.object({ code: z.string().regex(/^[A-Z][A-Z0-9_]{1,39}$/), name: z.string().trim().min(1).max(200), definition: z.unknown() });
const profileUpdate = z.object({ name: z.string().trim().min(1).max(200).optional(), definition: z.unknown().optional() });
const previewInput = z.object({ definition: z.unknown(), ratings: z.record(z.string(), z.number().int()) });
const campaignCreate = z.object({
  name: z.string().trim().min(3).max(200),
  kind: z.enum(['inherent', 'residual', 'target']).default('residual'),
  scopeOrgId: z.string().uuid(),
  includeChildren: z.boolean().default(true),
  dueDate: z.iso.date(),
});
const seriesQuery = z.object({ from: z.iso.date().optional(), to: z.iso.date().optional() });

const activateInput = z.object({ effectiveFrom: z.iso.date().optional() }).default({});

@ApiTags('Risks')
@ApiBearerAuth()
@Controller()
export class RiskController {
  constructor(
    private readonly db: Db,
    private readonly risks: RiskService,
    private readonly assessments: AssessmentService,
    private readonly appetite: AppetiteService,
    private readonly actions: ActionService,
    private readonly indicators: IndicatorService,
    private readonly templates: TemplateService,
    private readonly views: SavedViewService,
  ) {}

  // ----- register (static routes before :id) -----
  @Get('risks')
  @RequirePermission('RISK', 'DISPLAY', 'any')
  list(@CurrentUser() u: string, @Query(new ZodPipe(riskListQuery)) f: z.infer<typeof riskListQuery>) {
    return this.db.tx((q) => this.risks.list(q, u, f));
  }

  @Get('risks/duplicates')
  @ApiQuery({ name: 'title', required: true })
  duplicates(@CurrentUser() u: string, @Query('title', new ZodPipe(z.string().trim().min(3).max(300))) title: string) {
    return this.db.tx((q) => this.risks.duplicates(q, u, title));
  }

  @Post('risks/bulk-update')
  @HttpCode(200)
  @ApiZodBody(bulkUpdate)
  bulk(@CurrentUser() u: string, @Body(new ZodPipe(bulkUpdate)) body: z.infer<typeof bulkUpdate>) {
    return this.db.tx((q) => this.risks.bulkUpdate(q, u, body));
  }

  @Post('risks')
  @ApiZodBody(riskCreate)
  create(@CurrentUser() u: string, @Body(new ZodPipe(riskCreate)) body: z.infer<typeof riskCreate>) {
    return this.db.tx((q) => this.risks.create(q, u, body));
  }

  @Get('risks/:id')
  async get(@CurrentUser() u: string, @Param('id', new ZodPipe(uuidParam)) id: string, @Res({ passthrough: true }) res: Response) {
    const r = await this.db.tx((q) => this.risks.get(q, u, id));
    setEtag(res, r.version);
    return r;
  }

  @Patch('risks/:id')
  @ApiZodBody(riskUpdate)
  async update(
    @CurrentUser() u: string,
    @Param('id', new ZodPipe(uuidParam)) id: string,
    @Headers('if-match') ifMatch: string | undefined,
    @Body(new ZodPipe(riskUpdate)) body: z.infer<typeof riskUpdate>,
    @Res({ passthrough: true }) res: Response,
  ) {
    const r = await this.db.tx((q) => this.risks.update(q, u, id, requireIfMatch(ifMatch), body));
    setEtag(res, r.version);
    return r;
  }

  @Get('risks/:id/aggregate')
  aggregate(@CurrentUser() u: string, @Param('id', new ZodPipe(uuidParam)) id: string) {
    return this.db.tx((q) => this.risks.aggregate(q, u, id));
  }

  @Post('risks/:id/submit')
  @HttpCode(200)
  submit(@CurrentUser() u: string, @Param('id', new ZodPipe(uuidParam)) id: string) {
    return this.db.tx((q) => this.risks.submit(q, u, id));
  }

  @Post('risks/:id/retire')
  @HttpCode(200)
  @ApiZodBody(retireInput)
  retire(@CurrentUser() u: string, @Param('id', new ZodPipe(uuidParam)) id: string, @Body(new ZodPipe(retireInput)) body: z.infer<typeof retireInput>) {
    return this.db.tx((q) => this.risks.retire(q, u, id, body.reason));
  }

  @Post('risks/:id/treatment')
  @ApiZodBody(treatmentInput)
  treatment(@CurrentUser() u: string, @Param('id', new ZodPipe(uuidParam)) id: string, @Body(new ZodPipe(treatmentInput)) body: z.infer<typeof treatmentInput>) {
    return this.db.tx((q) => this.actions.proposeTreatment(q, u, id, body));
  }

  @Get('risks/:id/assessments')
  riskAssessments(@CurrentUser() u: string, @Param('id', new ZodPipe(uuidParam)) id: string) {
    return this.db.tx((q) => this.assessments.forRisk(q, u, id));
  }

  @Post('risks/:id/assessments')
  @ApiZodBody(assessmentInput)
  createAssessment(@CurrentUser() u: string, @Param('id', new ZodPipe(uuidParam)) id: string, @Body(new ZodPipe(assessmentInput)) body: z.infer<typeof assessmentInput>) {
    return this.db.tx((q) => this.assessments.create(q, u, id, body));
  }

  @Post('risks/:id/action-plans')
  @ApiZodBody(actionCreate)
  createAction(@CurrentUser() u: string, @Param('id', new ZodPipe(uuidParam)) id: string, @Body(new ZodPipe(actionCreate)) body: z.infer<typeof actionCreate>) {
    return this.db.tx((q) => this.actions.createForRisk(q, u, id, body));
  }

  // ----- saved views and templates -----
  @Get('saved-views')
  listViews(@CurrentUser() u: string) {
    return this.db.tx((q) => this.views.list(q, u, 'RISK'));
  }

  @Post('saved-views')
  @ApiZodBody(savedViewInput)
  createView(@CurrentUser() u: string, @Body(new ZodPipe(savedViewInput)) body: z.infer<typeof savedViewInput>) {
    return this.db.tx((q) => this.views.create(q, u, 'RISK', body));
  }

  @Delete('saved-views/:id')
  @HttpCode(204)
  async deleteView(@CurrentUser() u: string, @Param('id', new ZodPipe(uuidParam)) id: string) {
    await this.db.tx((q) => this.views.remove(q, u, id));
  }

  @Get('risk-templates')
  @RequirePermission('RISK', 'DISPLAY', 'any')
  listTemplates() {
    return this.db.tx((q) => this.templates.list(q));
  }

  @Post('risk-templates')
  @ApiZodBody(templateCreate)
  @RequirePermission('CONFIG', 'CHANGE')
  createTemplate(@Body(new ZodPipe(templateCreate)) body: z.infer<typeof templateCreate>) {
    return this.db.tx((q) => this.templates.create(q, body));
  }

  @Post('risk-templates/:id/distribute')
  @HttpCode(200)
  @ApiZodBody(distributeInput)
  distribute(@CurrentUser() u: string, @Param('id', new ZodPipe(uuidParam)) id: string, @Body(new ZodPipe(distributeInput)) body: z.infer<typeof distributeInput>) {
    return this.db.tx((q) => this.templates.distribute(q, u, id, body));
  }

  // ----- assessments -----
  @Get('assessments/mine')
  myAssessments(@CurrentUser() u: string) {
    return this.db.tx((q) => this.assessments.mine(q, u));
  }

  @Get('assessments/:id')
  async getAssessment(@CurrentUser() u: string, @Param('id', new ZodPipe(uuidParam)) id: string, @Res({ passthrough: true }) res: Response) {
    const a = await this.db.tx((q) => this.assessments.get(q, u, id));
    setEtag(res, a.version);
    return a;
  }

  @Patch('assessments/:id')
  @ApiZodBody(assessmentUpdate)
  async updateAssessment(
    @CurrentUser() u: string,
    @Param('id', new ZodPipe(uuidParam)) id: string,
    @Headers('if-match') ifMatch: string | undefined,
    @Body(new ZodPipe(assessmentUpdate)) body: z.infer<typeof assessmentUpdate>,
    @Res({ passthrough: true }) res: Response,
  ) {
    const a = await this.db.tx((q) => this.assessments.update(q, u, id, requireIfMatch(ifMatch), body));
    setEtag(res, a.version);
    return a;
  }

  @Post('assessments/:id/submit')
  @HttpCode(200)
  submitAssessment(@CurrentUser() u: string, @Param('id', new ZodPipe(uuidParam)) id: string) {
    return this.db.tx((q) => this.assessments.submit(q, u, id));
  }

  // ----- scoring profiles -----
  @Get('scoring-profiles')
  profiles() {
    return this.db.tx((q) => this.assessments.listProfiles(q));
  }

  @Get('scoring-profiles/active')
  activeProfile() {
    return this.db.tx((q) => this.assessments.activeProfile(q));
  }

  @Post('scoring-profiles/preview')
  @HttpCode(200)
  @ApiZodBody(previewInput)
  preview(@Body(new ZodPipe(previewInput)) body: z.infer<typeof previewInput>) {
    return this.assessments.preview(body.definition, body.ratings);
  }

  @Get('scoring-profiles/:id')
  profile(@Param('id', new ZodPipe(uuidParam)) id: string) {
    return this.db.tx((q) => this.assessments.profile(q, id));
  }

  @Post('scoring-profiles')
  @ApiZodBody(profileCreate)
  @RequirePermission('CONFIG', 'CHANGE')
  createProfile(@CurrentUser() u: string, @Body(new ZodPipe(profileCreate)) body: z.infer<typeof profileCreate>) {
    return this.db.tx((q) => this.assessments.createProfile(q, u, body as { code: string; name: string; definition: unknown }));
  }

  @Patch('scoring-profiles/:id')
  @ApiZodBody(profileUpdate)
  @RequirePermission('CONFIG', 'CHANGE')
  updateProfile(@Param('id', new ZodPipe(uuidParam)) id: string, @Body(new ZodPipe(profileUpdate)) body: z.infer<typeof profileUpdate>) {
    return this.db.tx((q) => this.assessments.updateDraftProfile(q, id, body));
  }

  @Post('scoring-profiles/:id/activate')
  @HttpCode(200)
  @RequirePermission('CONFIG', 'CHANGE')
  @ApiZodBody(activateInput)
  activate(@CurrentUser() u: string, @Param('id', new ZodPipe(uuidParam)) id: string, @Body(new ZodPipe(activateInput)) body: z.infer<typeof activateInput>) {
    return this.db.tx((q) => this.assessments.activateProfile(q, u, id, body.effectiveFrom));
  }

  @Post('scoring-profiles/:id/cancel-schedule')
  @HttpCode(200)
  @RequirePermission('CONFIG', 'CHANGE')
  cancelSchedule(@Param('id', new ZodPipe(uuidParam)) id: string) {
    return this.db.tx((q) => this.assessments.cancelScheduledProfile(q, id));
  }

  // ----- campaigns -----
  @Post('assessment-campaigns')
  @ApiZodBody(campaignCreate)
  createCampaign(@CurrentUser() u: string, @Body(new ZodPipe(campaignCreate)) body: z.infer<typeof campaignCreate>) {
    return this.db.tx((q) => this.assessments.createCampaign(q, u, body));
  }

  @Get('assessment-campaigns')
  @RequirePermission('RISK_ASSESSMENT', 'DISPLAY', 'any')
  campaigns() {
    return this.db.tx((q) => this.assessments.campaigns(q));
  }

  @Get('assessment-campaigns/:id')
  @RequirePermission('RISK_ASSESSMENT', 'DISPLAY', 'any')
  async campaign(@Param('id', new ZodPipe(uuidParam)) id: string) {
    return this.db.tx(async (q) => ({ ...(await this.assessments.campaign(q, id)), progress: await this.assessments.progress(q, id) }));
  }

  @Post('assessment-campaigns/:id/launch')
  @HttpCode(200)
  launch(@CurrentUser() u: string, @Param('id', new ZodPipe(uuidParam)) id: string) {
    return this.db.tx((q) => this.assessments.launch(q, u, id));
  }

  // ----- appetite -----
  @Get('appetite')
  @RequirePermission('APPETITE', 'DISPLAY', 'any')
  appetiteList(@CurrentUser() u: string) {
    return this.db.tx((q) => this.appetite.list(q, u));
  }

  @Get('appetite/status')
  @RequirePermission('APPETITE', 'DISPLAY', 'any')
  appetiteStatus(@CurrentUser() u: string) {
    return this.db.tx((q) => this.appetite.status(q, u));
  }

  @Get('appetite/breaches')
  @ApiQuery({ name: 'status', required: false, enum: ['open', 'resolved'] })
  @RequirePermission('APPETITE', 'DISPLAY', 'any')
  breaches(@CurrentUser() u: string, @Query('status', new ZodPipe(z.enum(['open', 'resolved']).default('open'))) status: 'open' | 'resolved') {
    return this.db.tx((q) => this.appetite.breaches(q, u, status));
  }

  @Post('appetite')
  @ApiZodBody(appetiteCreate)
  createAppetite(@CurrentUser() u: string, @Body(new ZodPipe(appetiteCreate)) body: z.infer<typeof appetiteCreate>) {
    return this.db.tx((q) => this.appetite.create(q, u, body));
  }

  @Post('appetite/:id/approve')
  @HttpCode(200)
  approveAppetite(@CurrentUser() u: string, @Param('id', new ZodPipe(uuidParam)) id: string) {
    return this.db.tx((q) => this.appetite.approve(q, u, id));
  }

  // ----- action plans -----
  @Get('action-plans')
  actionsList(@CurrentUser() u: string, @Query(new ZodPipe(actionListQuery)) f: z.infer<typeof actionListQuery>) {
    return this.db.tx((q) => this.actions.list(q, u, f));
  }

  @Get('action-plans/:id')
  async actionGet(@CurrentUser() u: string, @Param('id', new ZodPipe(uuidParam)) id: string, @Res({ passthrough: true }) res: Response) {
    const a = await this.db.tx((q) => this.actions.get(q, u, id));
    setEtag(res, a.version);
    return a;
  }

  @Patch('action-plans/:id')
  @ApiZodBody(actionUpdate)
  actionUpdate(
    @CurrentUser() u: string,
    @Param('id', new ZodPipe(uuidParam)) id: string,
    @Headers('if-match') ifMatch: string | undefined,
    @Body(new ZodPipe(actionUpdate)) body: z.infer<typeof actionUpdate>,
  ) {
    return this.db.tx((q) => this.actions.update(q, u, id, requireIfMatch(ifMatch), body));
  }

  // ----- indicators -----
  @Get('indicators')
  @ApiQuery({ name: 'riskId', required: false })
  indicatorList(@CurrentUser() u: string, @Query('riskId', new ZodPipe(uuidParam.optional())) riskId?: string) {
    return this.db.tx((q) => this.indicators.list(q, u, riskId));
  }

  @Post('indicators')
  @ApiZodBody(indicatorCreate)
  indicatorCreate(@CurrentUser() u: string, @Body(new ZodPipe(indicatorCreate)) body: z.infer<typeof indicatorCreate>) {
    return this.db.tx((q) => this.indicators.create(q, u, body));
  }

  @Post('indicator-values/bulk')
  @HttpCode(200)
  @ApiZodBody(bulkValues)
  bulkValues(@CurrentUser() u: string, @Body(new ZodPipe(bulkValues)) body: z.infer<typeof bulkValues>) {
    return this.db.tx((q) => this.indicators.captureMany(q, u, body.values, 'api'));
  }

  @Post('indicator-values/csv')
  @HttpCode(200)
  @ApiConsumes('text/csv')
  @ApiBody({ schema: { type: 'string', example: 'code,period_end,value\nKRI-001,2026-11-30,4.2' } })
  csvValues(@CurrentUser() u: string, @Body() body: unknown) {
    if (typeof body !== 'string') throw badRequest('invalid_csv', 'Send the file with Content-Type: text/csv');
    return this.db.tx((q) => this.indicators.captureMany(q, u, this.indicators.parseCsv(body), 'csv'));
  }

  @Get('indicators/:id')
  async indicatorGet(@CurrentUser() u: string, @Param('id', new ZodPipe(uuidParam)) id: string, @Res({ passthrough: true }) res: Response) {
    const i = await this.db.tx((q) => this.indicators.get(q, u, id));
    setEtag(res, i.version);
    return i;
  }

  @Patch('indicators/:id')
  @ApiZodBody(indicatorUpdate)
  indicatorUpdate(
    @CurrentUser() u: string,
    @Param('id', new ZodPipe(uuidParam)) id: string,
    @Headers('if-match') ifMatch: string | undefined,
    @Body(new ZodPipe(indicatorUpdate)) body: z.infer<typeof indicatorUpdate>,
  ) {
    return this.db.tx((q) => this.indicators.update(q, u, id, requireIfMatch(ifMatch), body));
  }

  @Post('indicators/:id/values')
  @ApiZodBody(valueInput)
  capture(@CurrentUser() u: string, @Param('id', new ZodPipe(uuidParam)) id: string, @Body(new ZodPipe(valueInput)) body: z.infer<typeof valueInput>) {
    return this.db.tx(async (q) => this.indicators.capture(q, u, await this.indicators.get(q, u, id), body.periodEnd, body.value, 'manual'));
  }

  @Get('indicators/:id/values')
  @ApiQuery({ name: 'from', required: false })
  @ApiQuery({ name: 'to', required: false })
  series(@CurrentUser() u: string, @Param('id', new ZodPipe(uuidParam)) id: string, @Query(new ZodPipe(seriesQuery)) f: z.infer<typeof seriesQuery>) {
    return this.db.tx(async (q) => {
      await this.indicators.get(q, u, id);
      return this.indicators.series(q, id, f.from, f.to);
    });
  }

  // ----- reporting source -----
  @Get('reports/risk-heatmap')
  @RequirePermission('RISK', 'DISPLAY', 'any')
  heatmap(@CurrentUser() u: string) {
    return this.db.tx((q) => this.assessments.heatmapSource(q, u));
  }
}
