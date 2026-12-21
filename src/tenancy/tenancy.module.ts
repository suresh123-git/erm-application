import { Body, Controller, Get, Module, Post, UseGuards } from '@nestjs/common';
import { ApiHeader, ApiTags } from '@nestjs/swagger';
import { ApiZodBody, ZodPipe } from '../common/zod.js';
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

  @Get()
  list() {
    return this.tenants.list();
  }
}

@Module({ imports: [IamModule], controllers: [TenantController], providers: [TenantService, PlatformGuard] })
export class TenancyModule {}
