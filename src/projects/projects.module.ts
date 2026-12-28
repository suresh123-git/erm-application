import { Body, Controller, Get, Headers, HttpCode, Module, Param, Patch, Post, Query, Res } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { z } from 'zod';
import { requireIfMatch, setEtag } from '../common/etag.js';
import { ApiZodBody, uuidParam, ZodPipe } from '../common/zod.js';
import { CustomizingModule } from '../customizing/customizing.js';
import { Db } from '../database/db.service.js';
import { CurrentUser } from '../iam/decorators.js';
import { IamModule } from '../iam/iam.module.js';
import { NotificationsModule } from '../notifications/notifications.js';
import { RiskModule } from '../risk/risk.module.js';
import {
  escalateInput, escalationDecision, programCreate, programUpdate, projectCreate, projectRiskCreate, projectRiskUpdate, ProjectService, projectUpdate,
} from './projects.service.js';

const id = new ZodPipe(uuidParam);

// Access depends on the project (its manager, members and sponsor work on it without a role), so the
// service checks it per record rather than with a route-level permission.
@ApiTags('Projects')
@ApiBearerAuth()
@Controller()
export class ProjectController {
  constructor(
    private readonly db: Db,
    private readonly svc: ProjectService,
  ) {}

  @Get('programs')
  programs(@CurrentUser() u: string) {
    return this.db.tx((q) => this.svc.listPrograms(q, u));
  }

  @Post('programs')
  @ApiZodBody(programCreate)
  createProgram(@CurrentUser() u: string, @Body(new ZodPipe(programCreate)) body: z.infer<typeof programCreate>) {
    return this.db.tx((q) => this.svc.createProgram(q, u, body));
  }

  @Get('programs/:id')
  async program(@CurrentUser() u: string, @Param('id', id) pid: string, @Res({ passthrough: true }) res: Response) {
    const g = await this.db.tx((q) => this.svc.program(q, u, pid));
    setEtag(res, (g as unknown as { version: number }).version);
    return g;
  }

  @Patch('programs/:id')
  @ApiZodBody(programUpdate)
  updateProgram(@CurrentUser() u: string, @Param('id', id) pid: string, @Headers('if-match') ifMatch: string | undefined, @Body(new ZodPipe(programUpdate)) body: z.infer<typeof programUpdate>) {
    return this.db.tx((q) => this.svc.updateProgram(q, u, pid, requireIfMatch(ifMatch), body));
  }

  /** Open risks scoring 10+ by category across the program's projects; "systemic" when 3+ projects share one. */
  @Get('programs/:id/risk-summary')
  summary(@CurrentUser() u: string, @Param('id', id) pid: string) {
    return this.db.tx((q) => this.svc.programSummary(q, u, pid));
  }

  @Get('projects')
  projects(@CurrentUser() u: string, @Query(new ZodPipe(z.object({ programId: z.string().uuid().optional(), status: z.enum(['active', 'on_hold', 'closed']).optional() }))) f: { programId?: string; status?: string }) {
    return this.db.tx((q) => this.svc.list(q, u, f));
  }

  @Post('projects')
  @ApiZodBody(projectCreate)
  createProject(@CurrentUser() u: string, @Body(new ZodPipe(projectCreate)) body: z.infer<typeof projectCreate>) {
    return this.db.tx((q) => this.svc.createProject(q, u, body));
  }

  @Get('projects/:id')
  async project(@CurrentUser() u: string, @Param('id', id) pid: string, @Res({ passthrough: true }) res: Response) {
    const p = await this.db.tx((q) => this.svc.get(q, u, pid));
    setEtag(res, p.version);
    return p;
  }

  @Patch('projects/:id')
  @ApiZodBody(projectUpdate)
  updateProject(@CurrentUser() u: string, @Param('id', id) pid: string, @Headers('if-match') ifMatch: string | undefined, @Body(new ZodPipe(projectUpdate)) body: z.infer<typeof projectUpdate>) {
    return this.db.tx((q) => this.svc.updateProject(q, u, pid, requireIfMatch(ifMatch), body));
  }

  @Post('projects/:id/risks')
  @ApiZodBody(projectRiskCreate)
  createRisk(@CurrentUser() u: string, @Param('id', id) pid: string, @Body(new ZodPipe(projectRiskCreate)) body: z.infer<typeof projectRiskCreate>) {
    return this.db.tx((q) => this.svc.createRisk(q, u, pid, body));
  }

  /** Project risks you can see; with enterpriseRiskId, the project exposure behind an enterprise risk. */
  @Get('project-risks')
  risks(@CurrentUser() u: string, @Query(new ZodPipe(z.object({ enterpriseRiskId: z.string().uuid().optional(), minScore: z.coerce.number().int().min(1).max(25).optional() }))) f: { enterpriseRiskId?: string; minScore?: number }) {
    return this.db.tx((q) => this.svc.listRisks(q, u, f));
  }

  @Get('project-risks/:id')
  async risk(@CurrentUser() u: string, @Param('id', id) rid: string, @Res({ passthrough: true }) res: Response) {
    const r = await this.db.tx((q) => this.svc.getRisk(q, u, rid));
    setEtag(res, r.version);
    return r;
  }

  @Patch('project-risks/:id')
  @ApiZodBody(projectRiskUpdate)
  updateRisk(@CurrentUser() u: string, @Param('id', id) rid: string, @Headers('if-match') ifMatch: string | undefined, @Body(new ZodPipe(projectRiskUpdate)) body: z.infer<typeof projectRiskUpdate>) {
    return this.db.tx((q) => this.svc.updateRisk(q, u, rid, requireIfMatch(ifMatch), body));
  }

  @Get('project-escalations')
  escalations(@CurrentUser() u: string, @Query(new ZodPipe(z.object({ status: z.enum(['pending', 'accepted', 'rejected', 'withdrawn']).optional() }))) f: { status?: string }) {
    return this.db.tx((q) => this.svc.listEscalations(q, u, f.status));
  }

  @Post('project-escalations')
  @ApiZodBody(escalateInput)
  escalate(@CurrentUser() u: string, @Body(new ZodPipe(escalateInput)) body: z.infer<typeof escalateInput>) {
    return this.db.tx((q) => this.svc.escalate(q, u, body));
  }

  @Get('project-escalations/:id')
  escalation(@CurrentUser() u: string, @Param('id', id) eid: string) {
    return this.db.tx((q) => this.svc.escalation(q, u, eid));
  }

  /** Enterprise risk team: link to an existing enterprise risk, create one, or reject with a reason. */
  @Post('project-escalations/:id/decision')
  @HttpCode(200)
  @ApiZodBody(escalationDecision)
  decide(@CurrentUser() u: string, @Param('id', id) eid: string, @Body(new ZodPipe(escalationDecision)) body: z.infer<typeof escalationDecision>) {
    return this.db.tx((q) => this.svc.decide(q, u, eid, body));
  }
}

@Module({
  imports: [IamModule, CustomizingModule, NotificationsModule, RiskModule],
  controllers: [ProjectController],
  providers: [ProjectService],
})
export class ProjectsModule {}
