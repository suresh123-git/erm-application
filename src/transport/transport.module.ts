import { Body, Controller, Get, HttpCode, Module, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { ApiZodBody, ZodPipe } from '../common/zod.js';
import { Db } from '../database/db.service.js';
import { CurrentUser, RequirePermission } from '../iam/decorators.js';
import { RiskModule } from '../risk/risk.module.js';
import { importInput, PARTS, TransportService } from './transport.service.js';

const exportInput = z.object({ parts: z.array(z.enum(PARTS)).min(1).optional() });

@ApiTags('Config transport')
@ApiBearerAuth()
@Controller('config/transport')
export class TransportController {
  constructor(
    private readonly db: Db,
    private readonly svc: TransportService,
  ) {}

  /** Produces a signed bundle of this tenant's customizing. */
  @Post('exports')
  @HttpCode(200)
  @ApiZodBody(exportInput)
  @RequirePermission('CONFIG', 'TRANSPORT', 'tenant')
  export(@CurrentUser() actor: string, @Body(new ZodPipe(exportInput)) body: z.infer<typeof exportInput>) {
    return this.db.tx((q) => this.svc.export(q, actor, body.parts?.join(',')));
  }

  /** Checks a bundle and shows what would change (dryRun, the default), or applies it. */
  @Post('imports')
  @HttpCode(200)
  @ApiZodBody(importInput)
  @RequirePermission('CONFIG', 'TRANSPORT', 'tenant')
  import(@CurrentUser() actor: string, @Body(new ZodPipe(importInput)) body: z.infer<typeof importInput>) {
    return this.db.tx((q) => this.svc.import(q, actor, body));
  }

  @Get('history')
  @RequirePermission('CONFIG', 'DISPLAY')
  history() {
    return this.db.tx((q) => this.svc.history(q));
  }
}

@Module({
  imports: [RiskModule],
  controllers: [TransportController],
  providers: [TransportService],
  exports: [TransportService],
})
export class TransportModule {}
