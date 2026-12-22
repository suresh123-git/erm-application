import { Global, Module } from '@nestjs/common';
import { APP_CONFIG, AppConfig } from '../common/config.js';
import { s3Client, S3AnchorStore } from '../storage/s3.js';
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
    {
      provide: ANCHOR_STORE,
      inject: [APP_CONFIG],
      useFactory: (c: AppConfig) =>
        c.STORAGE_DRIVER === 's3'
          ? new S3AnchorStore(s3Client({ region: c.S3_REGION, endpoint: c.S3_ENDPOINT, forcePathStyle: c.S3_FORCE_PATH_STYLE }), c.ANCHOR_BUCKET!, c.ANCHOR_RETENTION_DAYS)
          : new FileAnchorStore(c.ANCHOR_DIR),
    },
  ],
  exports: [AuditService, SecurityEventService, AnchorService, ANCHOR_STORE],
})
export class AuditModule {}
