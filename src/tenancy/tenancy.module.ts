import { Body, Controller, Get, HttpCode, HttpStatus, Module, Param, Patch, Post, Req, Res, UseGuards } from '@nestjs/common';
import { ApiError } from '../common/errors.js';
import { NeedsOperator, OperatorService, roleAtLeast, type PlatformRequest } from './operators.js';
import type { Response } from 'express';
import { z } from 'zod';
import { ApiBearerAuth } from '@nestjs/swagger';
import { Db } from '../database/db.service.js';
import { EvidenceModule } from '../evidence/evidence.module.js';
import { CurrentUser, RequirePermission } from '../iam/decorators.js';
import { limitsUpdate, purgeInput, settingsUpdate, statusChange, TenantLifecycleService } from './lifecycle.service.js';
import { ApiHeader, ApiTags } from '@nestjs/swagger';
import { ApiZodBody, uuidParam, ZodPipe } from '../common/zod.js';
import { TenantSeedService } from './seed.service.js';
import { IamModule } from '../iam/iam.module.js';
import { Public } from '../iam/decorators.js';
import { PlatformGuard } from './platform.guard.js';
import { CreateTenant, createTenantSchema, TenantService } from './tenant.service.js';

@ApiTags('Platform')
@ApiHeader({ name: 'x-platform-key', required: false })
@ApiBearerAuth()
@Public()
@UseGuards(PlatformGuard)
@Controller('platform/tenants')
export class TenantController {
  constructor(
    private readonly tenants: TenantService,
    private readonly life: TenantLifecycleService,
    private readonly operators: OperatorService,
  ) {}

  @Post()
  @ApiZodBody(createTenantSchema)
  create(@Body(new ZodPipe(createTenantSchema)) body: CreateTenant) {
    return this.tenants.create(body);
  }

  @Post(':id/seed')
  @NeedsOperator('operator')
  @HttpCode(200)
  reseed(@Param('id', new ZodPipe(uuidParam)) id: string) {
    return this.tenants.reseed(id);
  }

  @Get()
  list() {
    return this.tenants.list();
  }

  /** Suspend (sign-ins refused, jobs skip the tenant), reactivate, or close (start of offboarding). */
  @Post(':id/status')
  @HttpCode(200)
  @NeedsOperator('operator')
  @ApiZodBody(statusChange)
  async status(@Req() req: PlatformRequest, @Param('id', new ZodPipe(uuidParam)) id: string, @Body(new ZodPipe(statusChange)) body: z.infer<typeof statusChange>) {
    // Closing starts offboarding: admins only.
    if (body.status === 'closed' && !roleAtLeast(req.platformActor!.role, 'admin')) {
      await this.operators.record(req.platformActor!, 'POST /v1/platform/tenants/:id/status', 'refused', id, { need: 'admin', status: 'closed' });
      throw new ApiError(HttpStatus.FORBIDDEN, 'forbidden', 'This needs the admin role');
    }
    return this.life.setStatus(id, body);
  }

  @Patch(':id/limits')
  @NeedsOperator('operator')
  @ApiZodBody(limitsUpdate)
  limits(@Param('id', new ZodPipe(uuidParam)) id: string, @Body(new ZodPipe(limitsUpdate)) body: z.infer<typeof limitsUpdate>) {
    return this.life.setLimits(id, body);
  }

  /** Irreversible: deletes all data of a tenant closed 30+ days ago. The tenant code must be repeated. */
  @Post(':id/purge')
  @HttpCode(200)
  @ApiZodBody(purgeInput)
  purge(@Param('id', new ZodPipe(uuidParam)) id: string, @Body(new ZodPipe(purgeInput)) body: z.infer<typeof purgeInput>) {
    return this.life.purge(id, body.confirmCode);
  }
}

@ApiTags('Tenant')
@ApiBearerAuth()
@Controller('tenant')
export class TenantSelfController {
  constructor(
    private readonly db: Db,
    private readonly life: TenantLifecycleService,
  ) {}

  @Get('settings')
  settings() {
    return this.db.tx((q) => this.life.settings(q));
  }

  @Patch('settings')
  @ApiZodBody(settingsUpdate)
  @RequirePermission('TENANT', 'CHANGE')
  update(@Body(new ZodPipe(settingsUpdate)) body: z.infer<typeof settingsUpdate>) {
    return this.db.tx((q) => this.life.updateSettings(q, body));
  }

  @Get('exports')
  @RequirePermission('TENANT', 'EXPORT')
  exports() {
    return this.db.tx((q) => this.life.listExports(q));
  }

  /** Full data export of the organisation (gzipped NDJSON). */
  @Post('exports')
  @RequirePermission('TENANT', 'EXPORT')
  createExport(@CurrentUser() u: string) {
    return this.db.tx((q) => this.life.export(q, u));
  }

  @Get('exports/:id/download')
  @RequirePermission('TENANT', 'EXPORT')
  async download(@Param('id', new ZodPipe(uuidParam)) id: string, @Res() res: Response) {
    const f = await this.db.tx((q) => this.life.downloadExport(q, id));
    res.setHeader('Content-Type', 'application/gzip');
    res.setHeader('Content-Disposition', `attachment; filename="${f.filename}"`);
    res.setHeader('Cache-Control', 'private, no-store');
    res.send(f.body);
  }
}

@Module({
  imports: [IamModule, EvidenceModule],
  controllers: [TenantController, TenantSelfController],
  providers: [TenantService, TenantSeedService, PlatformGuard, TenantLifecycleService],
  exports: [TenantSeedService, TenantService, PlatformGuard],
})
export class TenancyModule {}
