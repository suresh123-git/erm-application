import { Body, Controller, Get, Headers, HttpCode, Module, Param, Patch, Post, Query, Res } from '@nestjs/common';
import { ApiBearerAuth, ApiQuery, ApiTags } from '@nestjs/swagger';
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
import { clockNotRequired, clockSubmit, IncidentService, intakeInput, linkInput, lossInput, triageInput } from './incidents.service.js';

const issueFromIncident = z.object({ title: z.string().trim().min(3).max(300), severity: z.enum(['low', 'medium', 'high', 'critical']), ownerId: z.string().uuid() });
const ruleUpdate = z.object({ hours: z.number().int().min(1).max(2160).optional(), active: z.boolean().optional(), entityTypes: z.array(z.string().regex(/^[a-z_]{2,40}$/)).max(10).optional() });
const lossQuery = z.object({ from: z.iso.date().optional(), to: z.iso.date().optional() });
const listQuery = z.object({ status: z.enum(['reported', 'triaged', 'investigating', 'closed']).optional(), open: z.enum(['true', 'false']).optional() });

@ApiTags('Incidents')
@ApiBearerAuth()
@Controller()
export class IncidentController {
  constructor(
    private readonly db: Db,
    private readonly svc: IncidentService,
  ) {}

  /** Restricted intake: any employee can report; regulator clocks start at once. */
  @Post('incidents/intake')
  @ApiZodBody(intakeInput)
  intake(@CurrentUser() u: string, @Body(new ZodPipe(intakeInput)) body: z.infer<typeof intakeInput>) {
    return this.db.tx((q) => this.svc.intake(q, u, body));
  }

  @Get('incidents/mine')
  mine(@CurrentUser() u: string) {
    return this.db.tx((q) => this.svc.mine(q, u));
  }

  @Get('incidents')
  @RequirePermission('INCIDENT', 'DISPLAY', 'any')
  list(@CurrentUser() u: string, @Query(new ZodPipe(listQuery)) f: z.infer<typeof listQuery>) {
    return this.db.tx((q) => this.svc.list(q, u, { status: f.status, open: f.open === 'true' }));
  }

  @Get('loss-register')
  @RequirePermission('INCIDENT', 'DISPLAY', 'any')
  lossRegister(@CurrentUser() u: string, @Query(new ZodPipe(lossQuery)) f: z.infer<typeof lossQuery>) {
    return this.db.tx((q) => this.svc.losses(q, u, f));
  }

  @Get('regulator-rules')
  @RequirePermission('INCIDENT', 'DISPLAY', 'any')
  rules() {
    return this.db.tx((q) => this.svc.rules(q));
  }

  @Patch('regulator-rules/:id')
  @ApiZodBody(ruleUpdate)
  @RequirePermission('CONFIG', 'CHANGE')
  updateRule(@Param('id', new ZodPipe(uuidParam)) id: string, @Body(new ZodPipe(ruleUpdate)) body: z.infer<typeof ruleUpdate>) {
    return this.db.tx((q) => this.svc.updateRule(q, id, body));
  }

  @Get('incidents/:id')
  async get(@CurrentUser() u: string, @Param('id', new ZodPipe(uuidParam)) id: string, @Res({ passthrough: true }) res: Response) {
    const d = await this.db.tx((q) => this.svc.detail(q, u, id));
    setEtag(res, d.incident.version);
    return d;
  }

  @Patch('incidents/:id')
  @ApiZodBody(triageInput)
  triage(@CurrentUser() u: string, @Param('id', new ZodPipe(uuidParam)) id: string, @Headers('if-match') ifMatch: string | undefined, @Body(new ZodPipe(triageInput)) body: z.infer<typeof triageInput>) {
    return this.db.tx((q) => this.svc.triage(q, u, id, requireIfMatch(ifMatch), body));
  }

  @Post('incidents/:id/links')
  @HttpCode(200)
  @ApiZodBody(linkInput)
  link(@CurrentUser() u: string, @Param('id', new ZodPipe(uuidParam)) id: string, @Body(new ZodPipe(linkInput)) body: z.infer<typeof linkInput>) {
    return this.db.tx((q) => this.svc.link(q, u, id, body));
  }

  @Post('incidents/:id/losses')
  @ApiZodBody(lossInput)
  loss(@CurrentUser() u: string, @Param('id', new ZodPipe(uuidParam)) id: string, @Body(new ZodPipe(lossInput)) body: z.infer<typeof lossInput>) {
    return this.db.tx((q) => this.svc.addLoss(q, u, id, body));
  }

  @Post('incidents/:id/issues')
  @ApiZodBody(issueFromIncident)
  issue(@CurrentUser() u: string, @Param('id', new ZodPipe(uuidParam)) id: string, @Body(new ZodPipe(issueFromIncident)) body: z.infer<typeof issueFromIncident>) {
    return this.db.tx((q) => this.svc.raiseIssue(q, u, id, body));
  }

  @Post('incidents/:id/close')
  @HttpCode(200)
  close(@CurrentUser() u: string, @Param('id', new ZodPipe(uuidParam)) id: string) {
    return this.db.tx((q) => this.svc.close(q, u, id));
  }

  @Post('regulatory-clocks/:id/submission')
  @HttpCode(200)
  @ApiZodBody(clockSubmit)
  submit(@CurrentUser() u: string, @Param('id', new ZodPipe(uuidParam)) id: string, @Body(new ZodPipe(clockSubmit)) body: z.infer<typeof clockSubmit>) {
    return this.db.tx((q) => this.svc.submitClock(q, u, id, body));
  }

  @Post('regulatory-clocks/:id/not-required')
  @HttpCode(200)
  @ApiZodBody(clockNotRequired)
  notRequired(@CurrentUser() u: string, @Param('id', new ZodPipe(uuidParam)) id: string, @Body(new ZodPipe(clockNotRequired)) body: z.infer<typeof clockNotRequired>) {
    return this.db.tx((q) => this.svc.clockNotRequired(q, u, id, body.reason));
  }
}

@Module({
  imports: [IamModule, CustomizingModule, NotificationsModule, IssuesModule],
  controllers: [IncidentController],
  providers: [IncidentService],
  exports: [IncidentService],
})
export class IncidentsModule {}
