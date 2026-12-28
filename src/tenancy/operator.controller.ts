import { Body, Controller, Get, Global, Inject, Module, Param, Patch, Post, Query, Req, UseGuards } from '@nestjs/common';
import { APP_INTERCEPTOR } from '@nestjs/core';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { APP_CONFIG, AppConfig } from '../common/config.js';
import { ApiZodBody, uuidParam, ZodPipe } from '../common/zod.js';
import { Db } from '../database/db.service.js';
import { Public } from '../iam/decorators.js';
import { NeedsOperator, operatorInput, OperatorService, OperatorTokenVerifier, operatorUpdate, PlatformAuditInterceptor, type PlatformRequest } from './operators.js';
import { PlatformGuard } from './platform.guard.js';

const listQuery = z.object({
  limit: z.coerce.number().int().min(1).max(500).default(100),
  before: z.coerce.number().int().min(1).optional(),
  actorId: z.string().uuid().optional(),
  targetId: z.string().max(100).optional(),
});

@ApiTags('Platform')
@ApiBearerAuth()
@Public()
@UseGuards(PlatformGuard)
@Controller('platform')
export class OperatorController {
  constructor(
    private readonly operators: OperatorService,
    private readonly db: Db,
    @Inject(APP_CONFIG) private readonly cfg: AppConfig,
  ) {}

  /** Who the console is signed in as. */
  @Get('me')
  me(@Req() req: PlatformRequest) {
    const a = req.platformActor!;
    return a.kind === 'operator' ? { kind: a.kind, id: a.id, name: a.name, email: a.email, role: a.role } : { kind: a.kind, name: a.name, role: a.role };
  }

  @Get('operators')
  @NeedsOperator('admin')
  list() {
    return this.operators.list();
  }

  @Post('operators')
  @NeedsOperator('admin')
  @ApiZodBody(operatorInput)
  create(@Req() req: PlatformRequest, @Body(new ZodPipe(operatorInput)) body: z.infer<typeof operatorInput>) {
    return this.operators.create(req.platformActor!, body);
  }

  @Patch('operators/:id')
  @NeedsOperator('admin')
  @ApiZodBody(operatorUpdate)
  update(@Req() req: PlatformRequest, @Param('id', new ZodPipe(uuidParam)) id: string, @Body(new ZodPipe(operatorUpdate)) body: z.infer<typeof operatorUpdate>) {
    const m = /^"?(\d+)"?$/.exec(req.header('if-match') ?? '');
    return this.operators.update(req.platformActor!, id, m ? Number(m[1]) : null, body);
  }

  @Get('audit')
  audit(@Query(new ZodPipe(listQuery)) q: z.infer<typeof listQuery>) {
    return this.operators.audit(q);
  }

  @Get('audit/verify')
  verify() {
    return this.operators.verifyAudit();
  }

  /** Service health for the console: each database, this server, and whether the shared key is still on. */
  @Get('health')
  async health() {
    const shared = await this.db.ping().catch(() => false);
    const clusters = [{ cluster: 'shared', ok: shared, version: null }, ...(await this.db.clusterHealth()).filter((c) => c.cluster !== 'shared')];
    return {
      ok: clusters.every((c) => c.ok),
      clusters,
      server: {
        version: process.env.APP_VERSION ?? process.env.npm_package_version ?? 'dev',
        uptimeSeconds: Math.round(process.uptime()),
        node: process.version,
        region: process.env.AWS_REGION ?? null,
      },
      platformKeyEnabled: this.cfg.PLATFORM_KEY_ENABLED,
      checkedAt: new Date().toISOString(),
    };
  }
}

@Global()
@Module({
  controllers: [OperatorController],
  providers: [OperatorTokenVerifier, OperatorService, { provide: APP_INTERCEPTOR, useClass: PlatformAuditInterceptor }],
  exports: [OperatorService, OperatorTokenVerifier],
})
export class OperatorModule {}
