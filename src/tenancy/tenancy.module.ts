import { Body, Controller, Get, HttpCode, Module, Param, Patch, Post, Res, UseGuards } from '@nestjs/common';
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
@ApiHeader({ name: 'x-platform-key', required: true })
@Public()
@UseGuards(PlatformGuard)
@Controller('platform/tenants')
export class TenantController {
  constructor(
    private readonly tenants: TenantService,
    private readonly life: TenantLifecycleService,
  ) {}

  @Post()
  @ApiZodBody(createTenantSchema)
  create(@Body(new ZodPipe(createTenantSchema)) body: CreateTenant) {
    return this.tenants.create(body);
  }

  @Post(':id/seed')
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
  @ApiZodBody(statusChange)
  status(@Param('id', new ZodPipe(uuidParam)) id: string, @Body(new ZodPipe(statusChange)) body: z.infer<typeof statusChange>) {
    return this.life.setStatus(id, body);
  }

  @Patch(':id/limits')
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
