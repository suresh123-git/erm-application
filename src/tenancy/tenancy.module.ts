import { Body, Controller, Get, HttpCode, Module, Param, Post, UseGuards } from '@nestjs/common';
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
  constructor(private readonly tenants: TenantService) {}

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
}

@Module({ imports: [IamModule], controllers: [TenantController], providers: [TenantService, TenantSeedService, PlatformGuard], exports: [TenantSeedService] })
export class TenancyModule {}
