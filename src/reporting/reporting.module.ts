import { Body, Controller, Get, Headers, HttpCode, Module, OnModuleInit, Param, Patch, Post, Query, Res } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { z } from 'zod';
import { requireIfMatch, setEtag } from '../common/etag.js';
import { ApiZodBody, uuidParam, ZodPipe } from '../common/zod.js';
import { Db } from '../database/db.service.js';
import { EvidenceModule } from '../evidence/evidence.module.js';
import { CurrentUser, RequirePermission } from '../iam/decorators.js';
import { IamModule } from '../iam/iam.module.js';
import { NotificationsModule } from '../notifications/notifications.js';
import { WorkflowRegistry } from '../workflow/registry.js';
import { WorkflowModule } from '../workflow/workflow.module.js';
import { BOARD_PACK_WORKFLOW, BoardPackService, commentaryInput, packCreate } from './board-pack.service.js';
import { cellQuery, EXPORT_TYPES, heatmapQuery, ReportingService, scheduleInput } from './reporting.service.js';

const exportParams = z.object({ type: z.enum(EXPORT_TYPES), format: z.enum(['xlsx', 'pdf']) });

function send(res: Response, f: { body: Buffer; contentType: string; filename: string }) {
  res.setHeader('Content-Type', f.contentType);
  res.setHeader('Content-Disposition', `attachment; filename="${f.filename}"`);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Cache-Control', 'private, no-store');
  res.send(f.body);
}

@ApiTags('Reporting')
@ApiBearerAuth()
@Controller()
export class ReportingController {
  constructor(
    private readonly db: Db,
    private readonly svc: ReportingService,
  ) {}

  @Get('reports/heatmap')
  @RequirePermission('RISK', 'DISPLAY', 'any')
  heatmap(@CurrentUser() u: string, @Query(new ZodPipe(heatmapQuery)) f: z.infer<typeof heatmapQuery>) {
    return this.db.tx((q) => this.svc.heatmap(q, u, f));
  }

  @Get('reports/heatmap/cell')
  @RequirePermission('RISK', 'DISPLAY', 'any')
  cell(@CurrentUser() u: string, @Query(new ZodPipe(cellQuery)) f: z.infer<typeof cellQuery>) {
    return this.db.tx((q) => this.svc.heatmapCell(q, u, f));
  }

  @Get('dashboards/cro')
  @RequirePermission('REPORT', 'DISPLAY', 'any')
  cro(@CurrentUser() u: string) {
    return this.db.tx((q) => this.svc.croDashboard(q, u));
  }

  @Get('dashboards/risk-owner')
  riskOwner(@CurrentUser() u: string) {
    return this.db.tx((q) => this.svc.riskOwnerDashboard(q, u));
  }

  @Get('dashboards/control-owner')
  controlOwner(@CurrentUser() u: string) {
    return this.db.tx((q) => this.svc.controlOwnerDashboard(q, u));
  }

  @Get('dashboards/auditor')
  auditor(@CurrentUser() u: string) {
    return this.db.tx((q) => this.svc.auditorDashboard(q, u));
  }

  @Get('reports/exports/:type/:format')
  async export(@CurrentUser() u: string, @Param(new ZodPipe(exportParams)) p: z.infer<typeof exportParams>, @Res() res: Response) {
    send(res, await this.db.tx((q) => this.svc.exportFile(q, u, p.type, p.format)));
  }

  @Get('reports/export-schedules')
  schedules(@CurrentUser() u: string) {
    return this.db.tx((q) => this.svc.listSchedules(q, u));
  }

  @Post('reports/export-schedules')
  @ApiZodBody(scheduleInput)
  createSchedule(@CurrentUser() u: string, @Body(new ZodPipe(scheduleInput)) body: z.infer<typeof scheduleInput>) {
    return this.db.tx((q) => this.svc.createSchedule(q, u, body));
  }

  @Get('reports/export-files/:id')
  async exportFile(@CurrentUser() u: string, @Param('id', new ZodPipe(uuidParam)) id: string, @Res() res: Response) {
    send(res, await this.db.tx((q) => this.svc.exportFileFor(q, u, id)));
  }
}

@ApiTags('Board packs')
@ApiBearerAuth()
@Controller('board-packs')
export class BoardPackController {
  constructor(
    private readonly db: Db,
    private readonly svc: BoardPackService,
  ) {}

  @Get()
  list(@CurrentUser() u: string) {
    return this.db.tx((q) => this.svc.list(q, u));
  }

  @Post()
  @ApiZodBody(packCreate)
  create(@CurrentUser() u: string, @Body(new ZodPipe(packCreate)) body: z.infer<typeof packCreate>) {
    return this.db.tx((q) => this.svc.create(q, u, body.period));
  }

  @Get(':id')
  async get(@CurrentUser() u: string, @Param('id', new ZodPipe(uuidParam)) id: string, @Res({ passthrough: true }) res: Response) {
    const p = await this.db.tx((q) => this.svc.get(q, u, id));
    setEtag(res, p.version);
    return p;
  }

  @Patch(':id/commentary')
  @ApiZodBody(commentaryInput)
  commentary(@CurrentUser() u: string, @Param('id', new ZodPipe(uuidParam)) id: string, @Headers('if-match') ifMatch: string | undefined, @Body(new ZodPipe(commentaryInput)) body: z.infer<typeof commentaryInput>) {
    return this.db.tx((q) => this.svc.setCommentary(q, u, id, requireIfMatch(ifMatch), body));
  }

  @Post(':id/submit')
  @HttpCode(200)
  submit(@CurrentUser() u: string, @Param('id', new ZodPipe(uuidParam)) id: string) {
    return this.db.tx((q) => this.svc.submit(q, u, id));
  }

  @Post(':id/release')
  @HttpCode(200)
  release(@CurrentUser() u: string, @Param('id', new ZodPipe(uuidParam)) id: string) {
    return this.db.tx((q) => this.svc.release(q, u, id));
  }

  @Get(':id/pdf')
  async pdf(@CurrentUser() u: string, @Param('id', new ZodPipe(uuidParam)) id: string, @Res() res: Response) {
    const f = await this.db.tx((q) => this.svc.pdf(q, u, id));
    send(res, { ...f, contentType: 'application/pdf' });
  }
}

@Module({
  imports: [IamModule, NotificationsModule, WorkflowModule, EvidenceModule],
  controllers: [ReportingController, BoardPackController],
  providers: [ReportingService, BoardPackService],
})
export class ReportingModule implements OnModuleInit {
  constructor(
    private readonly registry: WorkflowRegistry,
    private readonly packs: BoardPackService,
  ) {}

  onModuleInit(): void {
    // The CRO approves board packs; the preparer can withdraw to fix commentary.
    this.registry.register({
      objectType: BOARD_PACK_WORKFLOW,
      version: 1,
      initial: 'in_review',
      states: { in_review: { approval: { stepCode: 'cro_approval', approverRole: 'CRO', slaHours: 120 } }, approved: { final: true }, draft: { final: true } },
      transitions: [
        { from: 'in_review', action: 'approve', to: 'approved' },
        { from: 'in_review', action: 'reject', to: 'draft' },
        { from: 'in_review', action: 'withdraw', to: 'draft' },
      ],
    });
    this.registry.onEnter(BOARD_PACK_WORKFLOW, '*', (q, e) => this.packs.onState(q, e.objectId, e.state, e.actorId));
  }
}
