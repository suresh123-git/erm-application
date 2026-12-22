import { Body, CallHandler, Controller, Delete, ExecutionContext, Get, Headers, HttpCode, Inject, Injectable, Logger, Module, NestInterceptor, Param, Patch, Post, Put, Query, Res } from '@nestjs/common';
import { APP_INTERCEPTOR } from '@nestjs/core';
import { Cron } from '@nestjs/schedule';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import type { Request, Response } from 'express';
import { Observable } from 'rxjs';
import { z } from 'zod';
import { Context } from '../common/context.js';
import { requireIfMatch, setEtag } from '../common/etag.js';
import { ApiZodBody, uuidParam, ZodPipe } from '../common/zod.js';
import { CustomizingModule } from '../customizing/customizing.js';
import { Db } from '../database/db.service.js';
import { AssignmentService } from '../iam/assignments.js';
import { CurrentUser, RequirePermission } from '../iam/decorators.js';
import { IamModule } from '../iam/iam.module.js';
import { IssuesModule } from '../issues/issues.js';
import { NotificationsModule } from '../notifications/notifications.js';
import { JobRunner } from '../ops/jobs.js';
import {
  engagementCreate, EngagementService, findingCreate, findingUpdate, issueReport, noteResponse, responseInput, reviewNoteInput, statusInput, workpaperCreate, workpaperUpdate,
} from './engagements.service.js';
import { AuditUniverseService, decisionInput, entityCreate, entityLink, entityUpdate, grantInput, planCreate, planItems } from './universe.service.js';

const id = new ZodPipe(uuidParam);
const reasonInput = z.object({ reason: z.string().trim().min(5).max(2000) });
const requestInput = z.object({ respondInDays: z.number().int().min(1).max(60).default(14) });
const engagementQuery = z.object({ status: z.enum(['planning', 'fieldwork', 'reporting', 'issued', 'closed', 'cancelled']).optional(), entityId: z.string().uuid().optional() });

/**
 * Logs every request made by someone holding an active auditor access grant (AUM-04), with the
 * response status, so the organisation can see exactly what an external auditor looked at.
 * The set of grantees per tenant is cached for a minute.
 */
@Injectable()
export class AuditorAccessLogger implements NestInterceptor {
  private readonly log = new Logger(AuditorAccessLogger.name);
  private readonly cache = new Map<string, { at: number; grants: Map<string, string> }>();
  constructor(private readonly db: Db) {}

  private async grantsFor(tenantId: string) {
    const hit = this.cache.get(tenantId);
    if (hit && Date.now() - hit.at < 60_000) return hit.grants;
    const rows = await this.db.txAs(tenantId, null, (q) =>
      q.query<{ id: string; userId: string }>('SELECT id, user_id FROM audit_access_grant WHERE revoked_at IS NULL AND current_date BETWEEN valid_from AND valid_to'),
    );
    const grants = new Map(rows.map((r) => [r.userId, r.id]));
    this.cache.set(tenantId, { at: Date.now(), grants });
    return grants;
  }

  /** Lets tests and grant changes take effect at once on this server. */
  forget(tenantId: string) {
    this.cache.delete(tenantId);
  }

  intercept(ctx: ExecutionContext, next: CallHandler): Observable<unknown> {
    const c = Context.get();
    if (c?.tenantId && c.userId) {
      const { tenantId, userId } = c;
      const req = ctx.switchToHttp().getRequest<Request>();
      const res = ctx.switchToHttp().getResponse<Response>();
      const path = (req.originalUrl ?? req.url).split('?')[0]!.slice(0, 500);
      res.once('finish', () => {
        void this.grantsFor(tenantId)
          .then((g) => {
            const grantId = g.get(userId);
            if (!grantId) return;
            return this.db.txAs(tenantId, null, (q) =>
              q.query('INSERT INTO audit_access_log (tenant_id, grant_id, user_id, method, path, status) VALUES ($1, $2, $3, $4, $5, $6)', [tenantId, grantId, userId, req.method, path, res.statusCode]),
            );
          })
          .catch((err: unknown) => this.log.warn(`could not record auditor access: ${String(err)}`));
      });
    }
    return next.handle();
  }
}

@ApiTags('Internal audit')
@ApiBearerAuth()
@Controller()
export class AuditUniverseController {
  constructor(private readonly db: Db, private readonly universe: AuditUniverseService, private readonly assignments: AssignmentService, private readonly logger: AuditorAccessLogger) {}

  @Get('audit-universe')
  @RequirePermission('AUDIT', 'DISPLAY', 'any')
  ranked(@CurrentUser() u: string) {
    return this.db.tx((q) => this.universe.ranked(q, u));
  }

  @Post('audit-universe')
  @ApiZodBody(entityCreate)
  @RequirePermission('AUDIT', 'PLAN', 'any')
  create(@CurrentUser() u: string, @Body(new ZodPipe(entityCreate)) body: z.infer<typeof entityCreate>) {
    return this.db.tx((q) => this.universe.createEntity(q, u, body));
  }

  @Get('audit-universe/:id')
  @RequirePermission('AUDIT', 'DISPLAY', 'any')
  async entity(@CurrentUser() u: string, @Param('id', id) eid: string, @Res({ passthrough: true }) res: Response) {
    const e = await this.db.tx((q) => this.universe.entityDetail(q, u, eid));
    setEtag(res, e.version);
    return e;
  }

  @Patch('audit-universe/:id')
  @ApiZodBody(entityUpdate)
  @RequirePermission('AUDIT', 'PLAN', 'any')
  async update(@CurrentUser() u: string, @Param('id', id) eid: string, @Headers('if-match') ifMatch: string | undefined, @Body(new ZodPipe(entityUpdate)) body: z.infer<typeof entityUpdate>, @Res({ passthrough: true }) res: Response) {
    const e = await this.db.tx((q) => this.universe.updateEntity(q, u, eid, requireIfMatch(ifMatch), body));
    setEtag(res, e.version);
    return e;
  }

  @Put('audit-universe/:id/links')
  @ApiZodBody(entityLink)
  @RequirePermission('AUDIT', 'PLAN', 'any')
  link(@CurrentUser() u: string, @Param('id', id) eid: string, @Body(new ZodPipe(entityLink)) body: z.infer<typeof entityLink>) {
    return this.db.tx((q) => this.universe.link(q, u, eid, body));
  }

  @Get('audit-plans')
  @RequirePermission('AUDIT', 'DISPLAY', 'any')
  plans() {
    return this.db.tx((q) => this.universe.listPlans(q));
  }

  @Post('audit-plans')
  @ApiZodBody(planCreate)
  @RequirePermission('AUDIT', 'PLAN', 'tenant')
  createPlan(@CurrentUser() u: string, @Body(new ZodPipe(planCreate)) body: z.infer<typeof planCreate>) {
    return this.db.tx((q) => this.universe.createPlan(q, u, body));
  }

  @Get('audit-plans/:id')
  @RequirePermission('AUDIT', 'DISPLAY', 'any')
  plan(@CurrentUser() u: string, @Param('id', id) pid: string) {
    return this.db.tx((q) => this.universe.plan(q, u, pid));
  }

  @Put('audit-plans/:id/items')
  @ApiZodBody(planItems)
  @RequirePermission('AUDIT', 'PLAN', 'tenant')
  items(@CurrentUser() u: string, @Param('id', id) pid: string, @Body(new ZodPipe(planItems)) body: z.infer<typeof planItems>) {
    return this.db.tx((q) => this.universe.setItems(q, u, pid, body));
  }

  @Post('audit-plans/:id/submit')
  @HttpCode(200)
  @RequirePermission('AUDIT', 'PLAN', 'tenant')
  submit(@CurrentUser() u: string, @Param('id', id) pid: string) {
    return this.db.tx((q) => this.universe.submitPlan(q, u, pid));
  }

  @Post('audit-plans/:id/decision')
  @HttpCode(200)
  @ApiZodBody(decisionInput)
  @RequirePermission('AUDIT', 'APPROVE', 'tenant')
  decide(@CurrentUser() u: string, @Param('id', id) pid: string, @Body(new ZodPipe(decisionInput)) body: z.infer<typeof decisionInput>) {
    return this.db.tx((q) => this.universe.decidePlan(q, u, pid, body));
  }

  // ----- auditor access -----
  @Get('audit-access-grants')
  @RequirePermission('AUDIT', 'GRANT', 'any')
  grants(@CurrentUser() u: string) {
    return this.db.tx((q) => this.universe.listGrants(q, u));
  }

  @Post('audit-access-grants')
  @ApiZodBody(grantInput)
  @RequirePermission('AUDIT', 'GRANT', 'any')
  async grant(@CurrentUser() u: string, @Body(new ZodPipe(grantInput)) body: z.infer<typeof grantInput>) {
    const g = await this.db.tx((q) => this.universe.grant(q, u, body, (a) => this.assignments.assign(q, u, a)));
    this.logger.forget(Context.get()!.tenantId!);
    return g;
  }

  @Delete('audit-access-grants/:id')
  @RequirePermission('AUDIT', 'GRANT', 'any')
  async revoke(@CurrentUser() u: string, @Param('id', id) gid: string) {
    const g = await this.db.tx((q) => this.universe.revokeGrant(q, u, gid, (a) => this.assignments.revoke(q, u, a)));
    this.logger.forget(Context.get()!.tenantId!);
    return g;
  }

  @Get('audit-access-grants/:id/log')
  @RequirePermission('AUDIT', 'GRANT', 'any')
  log(@CurrentUser() u: string, @Param('id', id) gid: string) {
    return this.db.tx((q) => this.universe.accessLog(q, u, gid));
  }
}

@ApiTags('Internal audit')
@ApiBearerAuth()
@Controller()
export class EngagementController {
  constructor(private readonly db: Db, private readonly eng: EngagementService, private readonly assignments: AssignmentService) {}

  // Team membership or AUDIT/DISPLAY is checked in the service, so these routes need only sign-in.
  @Get('audit-engagements')
  list(@CurrentUser() u: string, @Query(new ZodPipe(engagementQuery)) f: z.infer<typeof engagementQuery>) {
    return this.db.tx((q) => this.eng.list(q, u, f));
  }

  @Post('audit-engagements')
  @ApiZodBody(engagementCreate)
  @RequirePermission('AUDIT', 'PLAN', 'any')
  create(@CurrentUser() u: string, @Body(new ZodPipe(engagementCreate)) body: z.infer<typeof engagementCreate>) {
    return this.db.tx((q) => this.eng.create(q, u, body));
  }

  @Get('audit-engagements/:id')
  async get(@CurrentUser() u: string, @Param('id', id) eid: string, @Res({ passthrough: true }) res: Response) {
    const e = await this.db.tx((q) => this.eng.detail(q, u, eid));
    setEtag(res, e.version);
    return e;
  }

  @Post('audit-engagements/:id/status')
  @HttpCode(200)
  @ApiZodBody(statusInput)
  status(@CurrentUser() u: string, @Param('id', id) eid: string, @Body(new ZodPipe(statusInput)) body: z.infer<typeof statusInput>) {
    return this.db.tx((q) => this.eng.setStatus(q, u, eid, body));
  }

  @Get('audit-engagements/:id/report')
  report(@CurrentUser() u: string, @Param('id', id) eid: string) {
    return this.db.tx((q) => this.eng.report(q, u, eid));
  }

  @Post('audit-engagements/:id/issue')
  @HttpCode(200)
  @ApiZodBody(issueReport)
  @RequirePermission('AUDIT', 'REVIEW', 'any')
  issue(@CurrentUser() u: string, @Param('id', id) eid: string, @Headers('if-match') ifMatch: string | undefined, @Body(new ZodPipe(issueReport)) body: z.infer<typeof issueReport>) {
    return this.db.tx((q) => this.eng.issue(q, u, eid, requireIfMatch(ifMatch), body));
  }

  @Post('audit-engagements/:id/close')
  @HttpCode(200)
  @RequirePermission('AUDIT', 'PLAN', 'any')
  close(@CurrentUser() u: string, @Param('id', id) eid: string) {
    return this.db.tx((q) => this.eng.close(q, u, eid, (a) => this.assignments.revoke(q, u, a)));
  }

  // ----- workpapers -----
  @Post('audit-engagements/:id/workpapers')
  @ApiZodBody(workpaperCreate)
  @RequirePermission('AUDIT', 'EXECUTE', 'any')
  createWp(@CurrentUser() u: string, @Param('id', id) eid: string, @Body(new ZodPipe(workpaperCreate)) body: z.infer<typeof workpaperCreate>) {
    return this.db.tx((q) => this.eng.createWorkpaper(q, u, eid, body));
  }

  @Get('audit-workpapers/:id')
  async wp(@CurrentUser() u: string, @Param('id', id) wid: string, @Res({ passthrough: true }) res: Response) {
    const w = await this.db.tx((q) => this.eng.workpaper(q, u, wid));
    setEtag(res, w.version);
    return w;
  }

  @Patch('audit-workpapers/:id')
  @ApiZodBody(workpaperUpdate)
  @RequirePermission('AUDIT', 'EXECUTE', 'any')
  async updateWp(@CurrentUser() u: string, @Param('id', id) wid: string, @Headers('if-match') ifMatch: string | undefined, @Body(new ZodPipe(workpaperUpdate)) body: z.infer<typeof workpaperUpdate>, @Res({ passthrough: true }) res: Response) {
    const w = await this.db.tx((q) => this.eng.updateWorkpaper(q, u, wid, requireIfMatch(ifMatch), body));
    setEtag(res, w.version);
    return w;
  }

  @Post('audit-workpapers/:id/prepare')
  @HttpCode(200)
  @RequirePermission('AUDIT', 'EXECUTE', 'any')
  prepare(@CurrentUser() u: string, @Param('id', id) wid: string) {
    return this.db.tx((q) => this.eng.prepare(q, u, wid));
  }

  @Post('audit-workpapers/:id/review-notes')
  @ApiZodBody(reviewNoteInput)
  @RequirePermission('AUDIT', 'REVIEW', 'any')
  note(@CurrentUser() u: string, @Param('id', id) wid: string, @Body(new ZodPipe(reviewNoteInput)) body: z.infer<typeof reviewNoteInput>) {
    return this.db.tx((q) => this.eng.raiseNote(q, u, wid, body));
  }

  @Post('audit-workpapers/:id/review-notes/:noteId/response')
  @HttpCode(200)
  @ApiZodBody(noteResponse)
  @RequirePermission('AUDIT', 'EXECUTE', 'any')
  answer(@CurrentUser() u: string, @Param('id', id) wid: string, @Param('noteId', id) nid: string, @Body(new ZodPipe(noteResponse)) body: z.infer<typeof noteResponse>) {
    return this.db.tx((q) => this.eng.answerNote(q, u, wid, nid, body));
  }

  @Post('audit-workpapers/:id/sign-off')
  @HttpCode(200)
  @RequirePermission('AUDIT', 'REVIEW', 'any')
  signOff(@CurrentUser() u: string, @Param('id', id) wid: string) {
    return this.db.tx((q) => this.eng.signOff(q, u, wid));
  }

  // ----- findings -----
  @Get('audit-findings/awaiting-my-response')
  mine(@CurrentUser() u: string) {
    return this.db.tx((q) => this.eng.myResponses(q, u));
  }

  @Post('audit-engagements/:id/findings')
  @ApiZodBody(findingCreate)
  @RequirePermission('AUDIT', 'EXECUTE', 'any')
  createFinding(@CurrentUser() u: string, @Param('id', id) eid: string, @Body(new ZodPipe(findingCreate)) body: z.infer<typeof findingCreate>) {
    return this.db.tx((q) => this.eng.createFinding(q, u, eid, body));
  }

  @Get('audit-findings/:id')
  async finding(@CurrentUser() u: string, @Param('id', id) fid: string, @Res({ passthrough: true }) res: Response) {
    const f = await this.db.tx((q) => this.eng.finding(q, u, fid));
    setEtag(res, f.version);
    return f;
  }

  @Patch('audit-findings/:id')
  @ApiZodBody(findingUpdate)
  @RequirePermission('AUDIT', 'EXECUTE', 'any')
  updateFinding(@CurrentUser() u: string, @Param('id', id) fid: string, @Headers('if-match') ifMatch: string | undefined, @Body(new ZodPipe(findingUpdate)) body: z.infer<typeof findingUpdate>) {
    return this.db.tx((q) => this.eng.updateFinding(q, u, fid, requireIfMatch(ifMatch), body));
  }

  @Post('audit-findings/:id/request-response')
  @HttpCode(200)
  @ApiZodBody(requestInput)
  @RequirePermission('AUDIT', 'EXECUTE', 'any')
  request(@CurrentUser() u: string, @Param('id', id) fid: string, @Body(new ZodPipe(requestInput)) body: z.infer<typeof requestInput>) {
    return this.db.tx((q) => this.eng.requestResponse(q, u, fid, body.respondInDays));
  }

  /** Management responds; the service checks that the caller is the named responder. */
  @Post('audit-findings/:id/response')
  @HttpCode(200)
  @ApiZodBody(responseInput)
  respond(@CurrentUser() u: string, @Param('id', id) fid: string, @Headers('if-match') ifMatch: string | undefined, @Body(new ZodPipe(responseInput)) body: z.infer<typeof responseInput>) {
    return this.db.tx((q) => this.eng.respond(q, u, fid, requireIfMatch(ifMatch), body));
  }

  @Post('audit-findings/:id/reopen-response')
  @HttpCode(200)
  @ApiZodBody(reasonInput)
  @RequirePermission('AUDIT', 'EXECUTE', 'any')
  reopen(@CurrentUser() u: string, @Param('id', id) fid: string, @Body(new ZodPipe(reasonInput)) body: z.infer<typeof reasonInput>) {
    return this.db.tx((q) => this.eng.reopenResponse(q, u, fid, body.reason));
  }

  @Post('audit-findings/:id/withdraw')
  @HttpCode(200)
  @ApiZodBody(reasonInput)
  @RequirePermission('AUDIT', 'EXECUTE', 'any')
  withdraw(@CurrentUser() u: string, @Param('id', id) fid: string, @Body(new ZodPipe(reasonInput)) body: z.infer<typeof reasonInput>) {
    return this.db.tx((q) => this.eng.withdraw(q, u, fid, body.reason));
  }
}

@Injectable()
export class AuditJobs {
  @Inject(JobRunner) private readonly jobs!: JobRunner;
  constructor(private readonly db: Db, private readonly universe: AuditUniverseService, private readonly logger: AuditorAccessLogger) {}

  @Cron('5 0 * * *', { name: 'audit-access-expiry' })
  cron() {
    return this.jobs.run('audit-access-expiry', () => this.runAll(), { leaseSeconds: 600 });
  }

  async runAll() {
    const tenants = await this.db.global((q) => q.query<{ id: string }>("SELECT id FROM tenant WHERE status = 'active' AND move_state IS NULL"));
    let n = 0;
    for (const t of tenants) n += await this.runTenant(t.id);
    return n;
  }

  async runTenant(tenantId: string) {
    const n = await this.db.txAs(tenantId, null, (q) => this.universe.expireGrants(q));
    this.logger.forget(tenantId);
    return n;
  }
}

@Module({
  imports: [IamModule, CustomizingModule, IssuesModule, NotificationsModule],
  controllers: [AuditUniverseController, EngagementController],
  providers: [AuditUniverseService, EngagementService, AuditorAccessLogger, AuditJobs, { provide: APP_INTERCEPTOR, useExisting: AuditorAccessLogger }],
  exports: [AuditorAccessLogger],
})
export class InternalAuditModule {}
