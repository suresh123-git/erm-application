import { Body, Controller, Get, HttpCode, HttpStatus, Inject, Injectable, Module, Param, Post, Query, Req, UseGuards } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { ApiBearerAuth, ApiHeader, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { APP_CONFIG, AppConfig } from '../common/config.js';
import { ApiError, notFound } from '../common/errors.js';
import { ApiZodBody, uuidParam, ZodPipe } from '../common/zod.js';
import { CustomizingModule } from '../customizing/customizing.js';
import { Context } from '../common/context.js';
import { Db } from '../database/db.service.js';
import { EvidenceModule } from '../evidence/evidence.module.js';
import { CurrentUser, Public, RequirePermission } from '../iam/decorators.js';
import { IamModule } from '../iam/iam.module.js';
import { NotificationsModule } from '../notifications/notifications.js';
import { JobRunner } from '../ops/jobs.js';
import { NeedsOperator, type PlatformRequest } from '../tenancy/operators.js';
import { PlatformGuard } from '../tenancy/platform.guard.js';
import { TenancyModule } from '../tenancy/tenancy.module.js';
import { TransportModule } from '../transport/transport.module.js';
import { drillInput, DrService } from './dr.js';
import { AwsKmsChecker, KMS_CHECKER, keyRegister, StubKmsChecker, TenantKeyService } from './keys.js';
import { promotionDecision, promotionRequest, PromotionService, sandboxCreate } from './promotion.js';

const id = new ZodPipe(uuidParam);

@ApiTags('Platform')
@ApiHeader({ name: 'x-platform-key', required: false })
@ApiBearerAuth()
@Public()
@UseGuards(PlatformGuard)
@Controller('platform')
export class EnterprisePlatformController {
  constructor(
    private readonly db: Db,
    private readonly promotions: PromotionService,
    private readonly dr: DrService,
  ) {}

  /** Creates a sandbox for a production tenant, with its administrators and a copy of its configuration. */
  @Post('tenants/:id/sandboxes')
  @NeedsOperator('operator')
  @ApiZodBody(sandboxCreate)
  sandbox(@Param('id', id) tenantId: string, @Body(new ZodPipe(sandboxCreate)) body: z.infer<typeof sandboxCreate>) {
    return this.promotions.createSandbox(tenantId, body);
  }

  /** Database moves of a tenant (made with `npm run tenant:move`), newest first. */
  @Get('tenants/:id/moves')
  async moves(@Param('id', id) tenantId: string) {
    const t = await this.db.global((g) => g.one<{ dbCluster: string; tier: string; moveState: string | null }>('SELECT db_cluster, tier, move_state FROM tenant WHERE id = $1', [tenantId]));
    if (!t) throw notFound('Tenant');
    return { ...t, moves: await this.db.global((g) => g.query('SELECT id, from_cluster, to_cluster, status, tables, rows_copied, error, started_at, switched_at, cleaned_at, performed_by FROM tenant_move WHERE moved_tenant = $1 ORDER BY started_at DESC', [tenantId])) };
  }

  /** Databases this server reaches, and which tenants live in each. */
  @Get('databases')
  async databases() {
    const health = await this.db.clusterHealth();
    const counts = await this.db.global((g) => g.query<{ dbCluster: string; tenants: number }>('SELECT db_cluster, count(*)::int AS tenants FROM tenant GROUP BY db_cluster'));
    return this.db.clusterNames().map((name) => ({ name, tenants: counts.find((c) => c.dbCluster === name)?.tenants ?? 0, ...(name === 'shared' ? { ok: true } : health.find((h) => h.cluster === name)) }));
  }

  @Get('dr/status')
  status() {
    return this.dr.status();
  }

  @Get('dr/drills')
  drills() {
    return this.dr.drills();
  }

  /** Records a failover or restore drill (ops/dr-failover-drill.sh posts here). */
  @Post('dr/drills')
  @NeedsOperator('operator')
  @ApiZodBody(drillInput)
  record(@Req() req: PlatformRequest, @Body(new ZodPipe(drillInput)) body: z.infer<typeof drillInput>) {
    const actor = req.platformActor!;
    // A signed-in operator is who ran it; with the shared key the script says who.
    const performedBy = actor.kind === 'operator' ? `${actor.name} (${actor.email})` : body.performedBy;
    if (!performedBy) throw new ApiError(HttpStatus.BAD_REQUEST, 'validation_failed', 'Say who ran the drill (performedBy)');
    return this.dr.recordDrill({ ...body, performedBy });
  }
}

@ApiTags('Encryption keys')
@ApiBearerAuth()
@Controller('encryption/keys')
export class KeysController {
  constructor(
    private readonly db: Db,
    private readonly keys: TenantKeyService,
  ) {}

  @Get()
  @RequirePermission('TENANT_KEY', 'DISPLAY', 'tenant')
  list(@CurrentUser() u: string) {
    return this.db.tx((q) => this.keys.list(q, u));
  }

  @Post()
  @ApiZodBody(keyRegister)
  @RequirePermission('TENANT_KEY', 'CHANGE', 'tenant')
  register(@CurrentUser() u: string, @Body(new ZodPipe(keyRegister)) body: z.infer<typeof keyRegister>) {
    return this.db.tx((q) => this.keys.register(q, u, body));
  }

  @Post(':id/verify')
  @HttpCode(200)
  @RequirePermission('TENANT_KEY', 'CHANGE', 'tenant')
  verify(@CurrentUser() u: string, @Param('id', id) kid: string) {
    return this.db.tx((q) => this.keys.verify(q, u, kid));
  }

  @Post(':id/activate')
  @HttpCode(200)
  @RequirePermission('TENANT_KEY', 'CHANGE', 'tenant')
  activate(@CurrentUser() u: string, @Param('id', id) kid: string) {
    return this.db.tx((q) => this.keys.activate(q, u, kid));
  }

  @Post(':id/release')
  @HttpCode(200)
  @RequirePermission('TENANT_KEY', 'CHANGE', 'tenant')
  release(@CurrentUser() u: string, @Param('id', id) kid: string) {
    return this.db.tx((q) => this.keys.release(q, u, kid));
  }
}

@ApiTags('Config transport')
@ApiBearerAuth()
@Controller('config/promotions')
export class PromotionController {
  constructor(
    private readonly db: Db,
    private readonly svc: PromotionService,
  ) {}

  private async kind(): Promise<string> {
    return (await this.db.tx((q) => q.one<{ kind: string }>('SELECT kind FROM tenant WHERE id = $1', [q.tenantId])))!.kind;
  }

  /** In a sandbox: its requests and their outcome. In production: requests waiting for a decision. */
  @Get()
  @RequirePermission('CONFIG', 'TRANSPORT', 'tenant')
  async list(@Query(new ZodPipe(z.object({ status: z.enum(['pending', 'applied', 'rejected', 'withdrawn', 'expired']).optional() }))) f: { status?: string }) {
    if ((await this.kind()) === 'sandbox') return this.svc.sandboxRequests(Context.require().tenantId);
    return this.db.tx((q) => this.svc.list(q, f.status));
  }

  /** From a sandbox: asks production to take this sandbox's configuration. */
  @Post()
  @ApiZodBody(promotionRequest)
  @RequirePermission('CONFIG', 'TRANSPORT', 'tenant')
  request(@CurrentUser() u: string, @Body(new ZodPipe(promotionRequest)) body: z.infer<typeof promotionRequest>) {
    return this.svc.request(Context.require().tenantId, u, body);
  }

  @Get(':id')
  @RequirePermission('CONFIG', 'TRANSPORT', 'tenant')
  get(@Param('id', id) pid: string) {
    return this.db.tx((q) => this.svc.get(q, pid));
  }

  @Post(':id/withdraw')
  @HttpCode(200)
  @RequirePermission('CONFIG', 'TRANSPORT', 'tenant')
  withdraw(@CurrentUser() u: string, @Param('id', id) pid: string) {
    return this.svc.withdraw(Context.require().tenantId, u, pid);
  }

  /** In production: applies or rejects a request. Not by the person who made it. */
  @Post(':id/decision')
  @HttpCode(200)
  @ApiZodBody(promotionDecision)
  @RequirePermission('CONFIG', 'TRANSPORT', 'tenant')
  decide(@CurrentUser() u: string, @Param('id', id) pid: string, @Body(new ZodPipe(promotionDecision)) body: z.infer<typeof promotionDecision>) {
    return this.db.tx((q) => this.svc.decide(q, u, pid, body));
  }
}

@Injectable()
export class EnterpriseJobs {
  @Inject(JobRunner) private readonly jobs!: JobRunner;
  constructor(
    private readonly keys: TenantKeyService,
    private readonly dr: DrService,
    private readonly promotions: PromotionService,
  ) {}

  @Cron('* * * * *', { name: 'dr-canary' })
  canary() {
    return this.jobs.run('dr-canary', () => this.dr.canary(), { leaseSeconds: 50 });
  }

  @Cron('17 * * * *', { name: 'tenant-key-check' })
  keyCheck() {
    return this.jobs.run('tenant-key-check', () => this.keys.checkAll(), { leaseSeconds: 1800 });
  }

  @Cron('*/10 * * * *', { name: 'tenant-rekey' })
  rekey() {
    return this.jobs.run('tenant-rekey', () => this.keys.rekeyAll(), { leaseSeconds: 540 });
  }

  @Cron('45 3 * * *', { name: 'promotion-expiry' })
  expire() {
    return this.jobs.run('promotion-expiry', () => this.promotions.expireAll(), { leaseSeconds: 600 });
  }
}

@Module({
  imports: [IamModule, CustomizingModule, NotificationsModule, EvidenceModule, TenancyModule, TransportModule],
  controllers: [EnterprisePlatformController, KeysController, PromotionController],
  providers: [
    TenantKeyService,
    DrService,
    PromotionService,
    EnterpriseJobs,
    { provide: KMS_CHECKER, inject: [APP_CONFIG], useFactory: (c: AppConfig) => (c.KMS_DRIVER === 'aws' ? new AwsKmsChecker() : c.KMS_DRIVER === 'stub' ? new StubKmsChecker() : null) },
  ],
  exports: [TenantKeyService, KMS_CHECKER],
})
export class EnterpriseModule {}
