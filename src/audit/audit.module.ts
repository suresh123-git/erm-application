import { Global, Module } from '@nestjs/common';
import { APP_CONFIG, AppConfig } from '../common/config.js';
import { AnchorService } from './anchor.service.js';
import { ANCHOR_STORE, FileAnchorStore } from './anchor.store.js';
import { AuditController } from './audit.controller.js';
import { AuditService } from './audit.service.js';
import { SecurityEventService } from './security-event.service.js';

@Global()
@Module({
  controllers: [AuditController],
  providers: [
    AuditService,
    SecurityEventService,
    AnchorService,
    { provide: ANCHOR_STORE, inject: [APP_CONFIG], useFactory: (c: AppConfig) => new FileAnchorStore(c.ANCHOR_DIR) },
  ],
  exports: [AuditService, SecurityEventService, AnchorService],
})
export class AuditModule {}
