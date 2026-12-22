import { Body, Controller, Delete, Get, HttpCode, Module, Param, Patch, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { Context } from '../common/context.js';
import { ApiZodBody, uuidParam, ZodPipe } from '../common/zod.js';
import { Db } from '../database/db.service.js';
import { CurrentUser, RequirePermission } from '../iam/decorators.js';
import { IamModule } from '../iam/iam.module.js';
import { NotificationsModule } from '../notifications/notifications.js';
import { WorkModule } from '../work/work.module.js';
import { deviceRegister, deviceUpdate, MobileService, offlineUpload, syncQuery } from './mobile.service.js';

const id = new ZodPipe(uuidParam);

@ApiTags('Mobile')
@ApiBearerAuth()
@Controller()
export class MobileController {
  constructor(
    private readonly db: Db,
    private readonly svc: MobileService,
  ) {}

  /** Registers this device for the signed-in person, with its push token if it has one. */
  @Post('devices')
  @ApiZodBody(deviceRegister)
  register(@CurrentUser() u: string, @Body(new ZodPipe(deviceRegister)) body: z.infer<typeof deviceRegister>) {
    return this.db.tx((q) => this.svc.register(q, u, body));
  }

  @Get('me/devices')
  mine(@CurrentUser() u: string) {
    return this.db.tx((q) => this.svc.mine(q, u));
  }

  @Patch('devices/:id')
  @ApiZodBody(deviceUpdate)
  update(@CurrentUser() u: string, @Param('id', id) did: string, @Body(new ZodPipe(deviceUpdate)) body: z.infer<typeof deviceUpdate>) {
    return this.db.tx((q) => this.svc.update(q, u, did, body));
  }

  /** Signs a device out: no more push, no more sync. */
  @Delete('devices/:id')
  @HttpCode(200)
  remove(@CurrentUser() u: string, @Param('id', id) did: string) {
    return this.db.tx((q) => this.svc.revoke(q, u, did, 'signed out by the user', true));
  }

  /** Changes since the device's last sync (`since` = the generation it last received), or everything. */
  @Get('mobile/sync')
  sync(@CurrentUser() u: string, @Query(new ZodPipe(syncQuery)) f: z.infer<typeof syncQuery>) {
    return this.db.tx((q) => this.svc.sync(q, u, f));
  }

  /** Answers made offline. Each result says whether it counted, and why not when it did not. */
  @Post('mobile/offline-actions')
  @HttpCode(200)
  @ApiZodBody(offlineUpload)
  upload(@CurrentUser() u: string, @Body(new ZodPipe(offlineUpload)) body: z.infer<typeof offlineUpload>) {
    return this.svc.upload(Context.require().tenantId, u, body);
  }

  @Get('admin/devices')
  @RequirePermission('DEVICE', 'MANAGE', 'tenant')
  adminList(@Query(new ZodPipe(z.object({ userId: z.string().uuid().optional() }))) f: { userId?: string }) {
    return this.db.tx((q) => this.svc.adminList(q, f.userId));
  }

  @Post('admin/devices/:id/revoke')
  @HttpCode(200)
  @RequirePermission('DEVICE', 'MANAGE', 'tenant')
  adminRevoke(@CurrentUser() u: string, @Param('id', id) did: string) {
    return this.db.tx((q) => this.svc.revoke(q, u, did, 'revoked by an administrator', false));
  }
}

@Module({
  imports: [IamModule, NotificationsModule, WorkModule],
  controllers: [MobileController],
  providers: [MobileService],
})
export class MobileModule {}
