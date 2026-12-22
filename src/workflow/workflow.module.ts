import { Body, Controller, Get, HttpCode, Module, Param, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { ApiZodBody, uuidParam, ZodPipe } from '../common/zod.js';
import { Db } from '../database/db.service.js';
import { CurrentUser, RequirePermission } from '../iam/decorators.js';
import { IamModule } from '../iam/iam.module.js';
import { NotificationsModule } from '../notifications/notifications.js';
import { DECISIONS } from './definition.js';
import { WorkflowRegistry } from './registry.js';
import { WorkflowService } from './workflow.service.js';

const decisionSchema = z.object({ decision: z.enum(DECISIONS), comment: z.string().trim().max(2000).optional() });
const actionSchema = z.object({ action: z.string().regex(/^[a-z][a-z_]{1,39}$/), comment: z.string().trim().max(2000).optional() });

@ApiTags('Workflow')
@ApiBearerAuth()
@Controller()
export class WorkflowController {
  constructor(
    private readonly db: Db,
    private readonly wf: WorkflowService,
  ) {}

  @Get('inbox')
  inbox(@CurrentUser() userId: string) {
    return this.db.tx((q) => this.wf.inbox(q, userId));
  }

  @Post('approvals/:id/decision')
  @HttpCode(200)
  @ApiZodBody(decisionSchema)
  decide(@CurrentUser() actor: string, @Param('id', new ZodPipe(uuidParam)) id: string, @Body(new ZodPipe(decisionSchema)) body: z.infer<typeof decisionSchema>) {
    return this.db.tx((q) => this.wf.decide(q, actor, id, body.decision, body.comment));
  }

  @Get('workflow-instances/:id')
  @RequirePermission('WORKFLOW', 'DISPLAY', 'any')
  get(@Param('id', new ZodPipe(uuidParam)) id: string) {
    return this.db.tx((q) => this.wf.get(q, id));
  }

  @Post('workflow-instances/:id/actions')
  @HttpCode(200)
  @ApiZodBody(actionSchema)
  act(@CurrentUser() actor: string, @Param('id', new ZodPipe(uuidParam)) id: string, @Body(new ZodPipe(actionSchema)) body: z.infer<typeof actionSchema>) {
    return this.db.tx((q) => this.wf.act(q, actor, id, body.action, body.comment));
  }
}

@Module({
  imports: [IamModule, NotificationsModule],
  controllers: [WorkflowController],
  providers: [WorkflowRegistry, WorkflowService],
  exports: [WorkflowRegistry, WorkflowService],
})
export class WorkflowModule {}
