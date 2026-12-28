import { Body, CanActivate, Controller, Delete, ExecutionContext, Get, Headers, HttpCode, Inject, Injectable, Module, Param, Patch, Post, Put, Query, Req, Res, UseGuards } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import type { Request, Response } from 'express';
import { jwtVerify } from 'jose';
import { z } from 'zod';
import { APP_CONFIG, AppConfig } from '../common/config.js';
import { Context } from '../common/context.js';
import { requireIfMatch, setEtag } from '../common/etag.js';
import { ApiError } from '../common/errors.js';
import { ApiZodBody, uuidParam, ZodPipe } from '../common/zod.js';
import { CustomizingModule } from '../customizing/customizing.js';
import { Db } from '../database/db.service.js';
import { CurrentUser, Public, RequirePermission } from '../iam/decorators.js';
import { IamModule } from '../iam/iam.module.js';
import { IssuesModule } from '../issues/issues.js';
import { NotificationService, NotificationsModule } from '../notifications/notifications.js';
import { JobRunner } from '../ops/jobs.js';
import { answersInput, assessmentCreate, portalUserInput, questionnaireCreate, questionnaireUpdate, reviewInput, VENDOR_ISSUER, VendorAssessmentService, VendorSession } from './assessments.service.js';
import { signalIngest, VendorMonitoringService } from './monitoring.service.js';
import { contractInput, contractUpdate, serviceInput, subcontractorDecision, subcontractorInput, vendorCreate, VendorService, vendorUpdate } from './vendors.service.js';

const listQuery = z.object({ tier: z.enum(['critical', 'high', 'medium', 'low']).optional(), status: z.enum(['prospective', 'active', 'offboarding', 'exited']).optional(), search: z.string().max(200).optional() });
const assessmentQuery = z.object({ status: z.enum(['draft', 'sent', 'submitted', 'in_review', 'completed']).optional(), overdue: z.stringbool().optional() });
const riskLink = z.object({ riskId: z.string().uuid(), linked: z.boolean().default(true) });
const xlsx = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

@ApiTags('Third-party risk')
@ApiBearerAuth()
@Controller()
export class VendorController {
  constructor(
    private readonly db: Db,
    private readonly vendors: VendorService,
    private readonly assessments: VendorAssessmentService,
    private readonly monitoring: VendorMonitoringService,
  ) {}

  /** TPR-07: rating services, breach and adverse-media feeds, sanctions screening. */
  @Post('vendors/monitoring-signals')
  @HttpCode(200)
  @ApiZodBody(signalIngest)
  @RequirePermission('VENDOR', 'CHANGE', 'any')
  signals(@CurrentUser() u: string, @Body(new ZodPipe(signalIngest)) body: z.infer<typeof signalIngest>) {
    return this.db.tx((q) => this.monitoring.ingest(q, u, body));
  }

  @Get('vendors/:id/signals')
  @RequirePermission('VENDOR', 'DISPLAY', 'any')
  vendorSignals(@CurrentUser() u: string, @Param('id', new ZodPipe(uuidParam)) id: string) {
    return this.db.tx((q) => this.monitoring.list(q, u, id));
  }

  @Post('vendors/:id/signals/:signalId/acknowledge')
  @HttpCode(200)
  @RequirePermission('VENDOR', 'CHANGE', 'any')
  ack(@CurrentUser() u: string, @Param('id', new ZodPipe(uuidParam)) id: string, @Param('signalId', new ZodPipe(uuidParam)) sid: string) {
    return this.db.tx((q) => this.monitoring.acknowledge(q, u, id, sid));
  }

  @Get('vendors')
  @RequirePermission('VENDOR', 'DISPLAY', 'any')
  list(@CurrentUser() u: string, @Query(new ZodPipe(listQuery)) f: z.infer<typeof listQuery>) {
    return this.db.tx((q) => this.vendors.list(q, u, f));
  }

  @Post('vendors')
  @ApiZodBody(vendorCreate)
  @RequirePermission('VENDOR', 'CREATE', 'any')
  create(@CurrentUser() u: string, @Body(new ZodPipe(vendorCreate)) body: z.infer<typeof vendorCreate>) {
    return this.db.tx((q) => this.vendors.create(q, u, body));
  }

  /** The register RBI-regulated entities keep and review half-yearly (Outsourcing Directions 2025). */
  @Get('vendors/outsourcing-register')
  @RequirePermission('VENDOR', 'DISPLAY', 'any')
  register(@CurrentUser() u: string) {
    return this.db.tx((q) => this.vendors.outsourcingRegister(q, u));
  }

  @Get('vendors/outsourcing-register.xlsx')
  @RequirePermission('VENDOR', 'DISPLAY', 'any')
  async registerXlsx(@CurrentUser() u: string, @Res() res: Response) {
    const file = await this.db.tx((q) => this.vendors.outsourcingRegisterXlsx(q, u));
    res.setHeader('Content-Type', xlsx);
    res.setHeader('Content-Disposition', `attachment; filename="outsourcing-register-${new Date().toISOString().slice(0, 10)}.xlsx"`);
    res.send(file);
  }

  @Get('vendors/:id')
  @RequirePermission('VENDOR', 'DISPLAY', 'any')
  async get(@CurrentUser() u: string, @Param('id', new ZodPipe(uuidParam)) id: string, @Res({ passthrough: true }) res: Response) {
    const v = await this.db.tx((q) => this.vendors.detail(q, u, id));
    setEtag(res, v.version);
    return v;
  }

  @Patch('vendors/:id')
  @ApiZodBody(vendorUpdate)
  @RequirePermission('VENDOR', 'CHANGE', 'any')
  async update(@CurrentUser() u: string, @Param('id', new ZodPipe(uuidParam)) id: string, @Headers('if-match') ifMatch: string | undefined, @Body(new ZodPipe(vendorUpdate)) body: z.infer<typeof vendorUpdate>, @Res({ passthrough: true }) res: Response) {
    const v = await this.db.tx((q) => this.vendors.update(q, u, id, requireIfMatch(ifMatch), body));
    setEtag(res, v.version);
    return v;
  }

  @Post('vendors/:id/services')
  @ApiZodBody(serviceInput)
  @RequirePermission('VENDOR', 'CHANGE', 'any')
  addService(@CurrentUser() u: string, @Param('id', new ZodPipe(uuidParam)) id: string, @Body(new ZodPipe(serviceInput)) body: z.infer<typeof serviceInput>) {
    return this.db.tx((q) => this.vendors.addService(q, u, id, body));
  }

  @Patch('vendors/:id/services/:serviceId')
  @ApiZodBody(serviceInput.partial())
  @RequirePermission('VENDOR', 'CHANGE', 'any')
  updateService(@CurrentUser() u: string, @Param('id', new ZodPipe(uuidParam)) id: string, @Param('serviceId', new ZodPipe(uuidParam)) sid: string, @Body(new ZodPipe(serviceInput.partial())) body: Partial<z.infer<typeof serviceInput>>) {
    return this.db.tx((q) => this.vendors.updateService(q, u, id, sid, body));
  }

  @Put('vendors/:id/risks')
  @ApiZodBody(riskLink)
  @RequirePermission('VENDOR', 'CHANGE', 'any')
  linkRisk(@CurrentUser() u: string, @Param('id', new ZodPipe(uuidParam)) id: string, @Body(new ZodPipe(riskLink)) body: z.infer<typeof riskLink>) {
    return this.db.tx((q) => this.vendors.linkRisk(q, u, id, body.riskId, body.linked));
  }

  // ----- contracts -----
  @Post('vendors/:id/contracts')
  @ApiZodBody(contractInput)
  @RequirePermission('VENDOR', 'CHANGE', 'any')
  createContract(@CurrentUser() u: string, @Param('id', new ZodPipe(uuidParam)) id: string, @Body(new ZodPipe(contractInput)) body: z.infer<typeof contractInput>) {
    return this.db.tx((q) => this.vendors.createContract(q, u, id, body));
  }

  @Get('contracts/:id')
  @RequirePermission('VENDOR', 'DISPLAY', 'any')
  async contract(@CurrentUser() u: string, @Param('id', new ZodPipe(uuidParam)) id: string, @Res({ passthrough: true }) res: Response) {
    const c = await this.db.tx((q) => this.vendors.contract(q, u, id));
    setEtag(res, c.version as number);
    return c;
  }

  @Patch('contracts/:id')
  @ApiZodBody(contractUpdate)
  @RequirePermission('VENDOR', 'CHANGE', 'any')
  async updateContract(@CurrentUser() u: string, @Param('id', new ZodPipe(uuidParam)) id: string, @Headers('if-match') ifMatch: string | undefined, @Body(new ZodPipe(contractUpdate)) body: z.infer<typeof contractUpdate>, @Res({ passthrough: true }) res: Response) {
    const c = await this.db.tx((q) => this.vendors.updateContract(q, u, id, requireIfMatch(ifMatch), body));
    setEtag(res, c.version as number);
    return c;
  }

  @Post('contracts/:id/subcontractors')
  @ApiZodBody(subcontractorInput)
  @RequirePermission('VENDOR', 'CHANGE', 'any')
  proposeSub(@CurrentUser() u: string, @Param('id', new ZodPipe(uuidParam)) id: string, @Body(new ZodPipe(subcontractorInput)) body: z.infer<typeof subcontractorInput>) {
    return this.db.tx((q) => this.vendors.proposeSubcontractor(q, u, id, body));
  }

  @Post('contracts/:id/subcontractors/:subId/decision')
  @HttpCode(200)
  @ApiZodBody(subcontractorDecision)
  @RequirePermission('VENDOR', 'CHANGE', 'any')
  decideSub(@CurrentUser() u: string, @Param('id', new ZodPipe(uuidParam)) id: string, @Param('subId', new ZodPipe(uuidParam)) sub: string, @Body(new ZodPipe(subcontractorDecision)) body: z.infer<typeof subcontractorDecision>) {
    return this.db.tx((q) => this.vendors.decideSubcontractor(q, u, id, sub, body.decision));
  }

  // ----- questionnaires and assessments -----
  @Get('questionnaires')
  @RequirePermission('VENDOR', 'DISPLAY', 'any')
  questionnaires() {
    return this.db.tx(async (q) => {
      await this.assessments.seedStarter(q);
      return this.assessments.listQuestionnaires(q);
    });
  }

  @Get('questionnaires/:id')
  @RequirePermission('VENDOR', 'DISPLAY', 'any')
  questionnaire(@Param('id', new ZodPipe(uuidParam)) id: string) {
    return this.db.tx((q) => this.assessments.questionnaire(q, id));
  }

  @Post('questionnaires')
  @ApiZodBody(questionnaireCreate)
  @RequirePermission('VENDOR', 'ASSESS', 'any')
  createQuestionnaire(@CurrentUser() u: string, @Body(new ZodPipe(questionnaireCreate)) body: z.infer<typeof questionnaireCreate>) {
    return this.db.tx((q) => this.assessments.createQuestionnaire(q, u, body));
  }

  @Put('questionnaires/:id')
  @ApiZodBody(questionnaireUpdate)
  @RequirePermission('VENDOR', 'ASSESS', 'any')
  updateQuestionnaire(@CurrentUser() u: string, @Param('id', new ZodPipe(uuidParam)) id: string, @Body(new ZodPipe(questionnaireUpdate)) body: z.infer<typeof questionnaireUpdate>) {
    return this.db.tx((q) => this.assessments.updateQuestionnaire(q, u, id, body));
  }

  @Post('questionnaires/:id/publish')
  @HttpCode(200)
  @RequirePermission('VENDOR', 'ASSESS', 'any')
  publish(@CurrentUser() u: string, @Param('id', new ZodPipe(uuidParam)) id: string) {
    return this.db.tx((q) => this.assessments.publishQuestionnaire(q, u, id));
  }

  @Post('vendors/:id/assessments')
  @ApiZodBody(assessmentCreate)
  @RequirePermission('VENDOR', 'ASSESS', 'any')
  createAssessment(@CurrentUser() u: string, @Param('id', new ZodPipe(uuidParam)) id: string, @Body(new ZodPipe(assessmentCreate)) body: z.infer<typeof assessmentCreate>) {
    return this.db.tx(async (q) => {
      await this.assessments.seedStarter(q);
      return this.assessments.create(q, u, id, body);
    });
  }

  @Get('vendor-assessments')
  @RequirePermission('VENDOR', 'DISPLAY', 'any')
  assessmentList(@CurrentUser() u: string, @Query(new ZodPipe(assessmentQuery)) f: z.infer<typeof assessmentQuery>) {
    return this.db.tx((q) => this.assessments.list(q, u, f));
  }

  @Get('vendor-assessments/:id')
  @RequirePermission('VENDOR', 'DISPLAY', 'any')
  assessment(@CurrentUser() u: string, @Param('id', new ZodPipe(uuidParam)) id: string) {
    return this.db.tx((q) => this.assessments.get(q, u, id));
  }

  @Post('vendor-assessments/:id/send')
  @HttpCode(200)
  @RequirePermission('VENDOR', 'ASSESS', 'any')
  send(@CurrentUser() u: string, @Param('id', new ZodPipe(uuidParam)) id: string) {
    return this.db.tx((q) => this.assessments.send(q, u, id));
  }

  @Post('vendor-assessments/:id/review')
  @HttpCode(200)
  @ApiZodBody(reviewInput)
  @RequirePermission('VENDOR', 'ASSESS', 'any')
  review(@CurrentUser() u: string, @Param('id', new ZodPipe(uuidParam)) id: string, @Body(new ZodPipe(reviewInput)) body: z.infer<typeof reviewInput>) {
    return this.db.tx((q) => this.assessments.review(q, u, id, body));
  }

  // ----- portal users -----
  @Get('vendors/:id/portal-users')
  @RequirePermission('VENDOR', 'ASSESS', 'any')
  users(@CurrentUser() u: string, @Param('id', new ZodPipe(uuidParam)) id: string) {
    return this.db.tx(async (q) => {
      await this.vendors.get(q, u, id);
      return this.assessments.listUsers(q, id);
    });
  }

  @Post('vendors/:id/portal-users')
  @ApiZodBody(portalUserInput)
  @RequirePermission('VENDOR', 'ASSESS', 'any')
  invite(@CurrentUser() u: string, @Param('id', new ZodPipe(uuidParam)) id: string, @Body(new ZodPipe(portalUserInput)) body: z.infer<typeof portalUserInput>) {
    return this.db.tx((q) => this.assessments.inviteUser(q, u, id, body));
  }

  @Delete('vendors/:id/portal-users/:userId')
  @RequirePermission('VENDOR', 'ASSESS', 'any')
  disable(@CurrentUser() u: string, @Param('id', new ZodPipe(uuidParam)) id: string, @Param('userId', new ZodPipe(uuidParam)) userId: string) {
    return this.db.tx((q) => this.assessments.disableUser(q, u, id, userId));
  }
}

type PortalRequest = Request & { vendorSession?: VendorSession };

/** Vendor portal sessions: issued by the API, scoped to one vendor, never accepted on internal routes. */
@Injectable()
export class VendorGuard implements CanActivate {
  constructor(@Inject(APP_CONFIG) private readonly cfg: AppConfig) {}
  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest<PortalRequest>();
    const m = /^Bearer\s+(\S+)$/i.exec(req.headers.authorization ?? '');
    if (!m || !this.cfg.SESSION_SIGNING_SECRET) throw new ApiError(401, 'unauthorized', 'A vendor portal session is required');
    try {
      const { payload } = await jwtVerify(m[1]!, new TextEncoder().encode(this.cfg.SESSION_SIGNING_SECRET), { issuer: VENDOR_ISSUER, audience: 'erm-vendor-portal', algorithms: ['HS256'] });
      if (typeof payload.tid !== 'string' || typeof payload.vid !== 'string' || !payload.sub) throw new Error('claims');
      req.vendorSession = { tenantId: payload.tid, vendorId: payload.vid, vendorUserId: payload.sub };
      const ctx = Context.get();
      if (ctx) ctx.tenantId = payload.tid;
    } catch {
      throw new ApiError(401, 'unauthorized', 'The vendor portal session is not valid');
    }
    return true;
  }
}

const exchangeInput = z.object({ invite: z.string().min(20).max(200) });
const linkInput = z.object({ organisation: z.string().regex(/^[a-z0-9][a-z0-9-]{1,62}$/), email: z.string().trim().toLowerCase().email().max(254) });

@ApiTags('Vendor portal')
@Controller('vendor-portal')
export class VendorPortalSessionController {
  constructor(private readonly assessments: VendorAssessmentService) {}

  @Public()
  @Post('session')
  @HttpCode(200)
  @ApiZodBody(exchangeInput)
  session(@Body(new ZodPipe(exchangeInput)) body: z.infer<typeof exchangeInput>) {
    return this.assessments.exchange(body.invite);
  }

  @Public()
  @Post('sign-in-link')
  @HttpCode(202)
  @ApiZodBody(linkInput)
  link(@Body(new ZodPipe(linkInput)) body: z.infer<typeof linkInput>) {
    return this.assessments.requestLink(body.organisation, body.email);
  }
}

@ApiTags('Vendor portal')
@ApiBearerAuth()
@Public()
@UseGuards(VendorGuard)
@Controller('vendor-portal')
export class VendorPortalController {
  constructor(private readonly assessments: VendorAssessmentService) {}

  @Get('me')
  me(@Req() req: PortalRequest) {
    return this.assessments.portalMe(req.vendorSession!);
  }

  @Get('assessments')
  list(@Req() req: PortalRequest) {
    return this.assessments.portalAssessments(req.vendorSession!);
  }

  @Get('assessments/:id')
  async get(@Req() req: PortalRequest, @Param('id', new ZodPipe(uuidParam)) id: string, @Res({ passthrough: true }) res: Response) {
    const a = await this.assessments.portalGet(req.vendorSession!, id);
    setEtag(res, a.version);
    return a;
  }

  @Put('assessments/:id/answers')
  @ApiZodBody(answersInput)
  async save(@Req() req: PortalRequest, @Param('id', new ZodPipe(uuidParam)) id: string, @Headers('if-match') ifMatch: string | undefined, @Body(new ZodPipe(answersInput)) body: z.infer<typeof answersInput>, @Res({ passthrough: true }) res: Response) {
    const r = await this.assessments.portalSave(req.vendorSession!, id, requireIfMatch(ifMatch), body.answers);
    setEtag(res, r.version);
    return r;
  }

  @Post('assessments/:id/submit')
  @HttpCode(200)
  submit(@Req() req: PortalRequest, @Param('id', new ZodPipe(uuidParam)) id: string, @Headers('if-match') ifMatch: string | undefined) {
    return this.assessments.portalSubmit(req.vendorSession!, id, requireIfMatch(ifMatch));
  }
}

@Injectable()
export class VendorReminders {
  @Inject(JobRunner) private readonly jobs!: JobRunner;
  constructor(
    private readonly db: Db,
    private readonly vendors: VendorService,
    private readonly notifications: NotificationService,
  ) {}

  @Cron('30 3 * * *', { name: 'vendor-reminders' })
  cron() {
    return this.jobs.run('vendor-reminders', () => this.runAll(), { leaseSeconds: 600 });
  }

  async runAll() {
    const tenants = await this.db.global((q) => q.query<{ id: string }>("SELECT id FROM tenant WHERE status = 'active' AND move_state IS NULL"));
    let total = 0;
    for (const t of tenants) total += await this.runTenant(t.id).then((r) => r.renewals + r.reviews);
    return total;
  }

  runTenant(tenantId: string) {
    return this.db.txAs(tenantId, null, (q) => this.vendors.remind(q, (users, tpl, payload) => this.notifications.notify(q, users, tpl, payload)));
  }
}

@Module({
  imports: [IamModule, CustomizingModule, IssuesModule, NotificationsModule],
  controllers: [VendorController, VendorPortalSessionController, VendorPortalController],
  providers: [VendorService, VendorAssessmentService, VendorMonitoringService, VendorGuard, VendorReminders],
  exports: [VendorService],
})
export class TprmModule {}
