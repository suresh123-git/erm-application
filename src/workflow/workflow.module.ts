import { Body, Controller, Delete, Get, HttpCode, Module, Param, Post } from '@nestjs/common';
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
import { delegationCreate, DelegationService } from './delegation.service.js';

const decisionSchema = z.object({ decision: z.enum(DECISIONS), comment: z.string().trim().max(2000).optional() });
const actionSchema = z.object({ action: z.string().regex(/^[a-z][a-z_]{1,39}$/), comment: z.string().trim().max(2000).optional() });

@ApiTags('Workflow')
@ApiBearerAuth()
@Controller()
export class WorkflowController {
  constructor(
    private readonly db: Db,
    private readonly wf: WorkflowService,
    private readonly delegations: DelegationService,
    private readonly registry: WorkflowRegistry,
  ) {}

  /** The approval workflows the platform runs: states, approver roles, SLAs and transitions. They live in code, so this is read-only. */
  @Get('workflow-definitions')
  @RequirePermission('WORKFLOW', 'DISPLAY', 'any')
  definitions() {
    return this.registry.list();
  }

  /** Out-of-office: let someone decide your approvals for a while. Admins can set it for others. */
  @Post('delegations')
  @ApiZodBody(delegationCreate)
  delegate(@CurrentUser() actor: string, @Body(new ZodPipe(delegationCreate)) body: z.infer<typeof delegationCreate>) {
    return this.db.tx((q) => this.delegations.create(q, actor, body));
  }

  @Get('delegations')
  delegationsMine(@CurrentUser() actor: string) {
    return this.db.tx((q) => this.delegations.mine(q, actor));
  }

  @Delete('delegations/:id')
  revoke(@CurrentUser() actor: string, @Param('id', new ZodPipe(uuidParam)) id: string) {
    return this.db.tx((q) => this.delegations.revoke(q, actor, id));
  }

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
  providers: [WorkflowRegistry, WorkflowService, DelegationService],
  exports: [WorkflowRegistry, WorkflowService, DelegationService],
})
export class WorkflowModule {}
