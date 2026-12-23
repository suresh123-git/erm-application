import { Body, Controller, Get, HttpCode, Module, Param, Post, Query, Res, UploadedFile, UseInterceptors, Delete } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiBearerAuth, ApiBody, ApiConsumes, ApiQuery, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { z } from 'zod';
import { APP_CONFIG, AppConfig } from '../common/config.js';
import { ApiZodBody, uuidParam, ZodPipe } from '../common/zod.js';
import { Db } from '../database/db.service.js';
import { CurrentUser, Public, RequirePermission } from '../iam/decorators.js';
import { IamModule } from '../iam/iam.module.js';
import { NotificationsModule } from '../notifications/notifications.js';
import { EVIDENCE_OBJECTS, EvidenceService, requestCreate, type UploadedFile as File } from './evidence.service.js';
import type pg from 'pg';
import { PG_POOL } from '../database/db.service.js';
import { s3Client, S3BlobStore } from '../storage/s3.js';
import { tenantKeys } from '../storage/tenant-keys.js';
import { ClamAvScanner } from './clamav.js';
import { GotenbergConverter, PREVIEW_CONVERTER, SofficeConverter } from './preview.js';
import { BLOB_STORE, EicarOnlyScanner, FileBlobStore, SCANNER } from './storage.js';

const uploadFields = z.object({ objectType: z.enum(EVIDENCE_OBJECTS), objectId: z.string().uuid(), title: z.string().trim().min(1).max(300) });
const holdInput = z.object({ hold: z.boolean(), reason: z.string().trim().min(10).max(2000) });
const submitInput = z.object({ documentId: z.string().uuid(), response: z.string().max(4000).optional() });
const decisionInput = z.object({ decision: z.enum(['accept', 'reject']), comment: z.string().max(4000).optional() });
const listQuery = z.object({ objectType: z.enum(EVIDENCE_OBJECTS), objectId: z.string().uuid() });
// Multer's hard ceiling; the configured MAX_UPLOAD_MB is enforced in the service.
const upload = () => UseInterceptors(FileInterceptor('file', { limits: { fileSize: 500 * 1024 * 1024, files: 1 } }));
const multipart = { schema: { type: 'object', properties: { file: { type: 'string', format: 'binary' }, objectType: { type: 'string' }, objectId: { type: 'string' }, title: { type: 'string' } } } };

@ApiTags('Evidence')
@ApiBearerAuth()
@Controller()
export class EvidenceController {
  constructor(
    private readonly db: Db,
    private readonly svc: EvidenceService,
  ) {}

  @Get('documents')
  @ApiQuery({ name: 'objectType', required: true })
  @ApiQuery({ name: 'objectId', required: true })
  list(@CurrentUser() u: string, @Query(new ZodPipe(listQuery)) f: z.infer<typeof listQuery>) {
    return this.db.tx((q) => this.svc.list(q, u, f.objectType, f.objectId));
  }

  /** Documents past retention and not on hold: the people who manage legal hold decide what is purged. */
  @Get('documents/retention-due')
  @RequirePermission('EVIDENCE', 'LEGAL_HOLD', 'any')
  retentionDue() {
    return this.db.tx((q) => this.svc.retentionDue(q));
  }

  @Post('documents')
  @upload()
  @ApiConsumes('multipart/form-data')
  @ApiBody(multipart)
  create(@CurrentUser() u: string, @Body(new ZodPipe(uploadFields)) body: z.infer<typeof uploadFields>, @UploadedFile() file?: File) {
    return this.db.tx((q) => this.svc.upload(q, u, body, file));
  }

  @Get('documents/:id')
  get(@CurrentUser() u: string, @Param('id', new ZodPipe(uuidParam)) id: string) {
    return this.db.tx((q) => this.svc.get(q, u, id));
  }

  @Post('documents/:id/versions')
  @upload()
  @ApiConsumes('multipart/form-data')
  @ApiBody(multipart)
  addVersion(@CurrentUser() u: string, @Param('id', new ZodPipe(uuidParam)) id: string, @UploadedFile() file?: File) {
    return this.db.tx((q) => this.svc.addVersion(q, u, id, file));
  }

  @Get('documents/:id/download-url')
  @ApiQuery({ name: 'version', required: false })
  downloadUrl(@CurrentUser() u: string, @Param('id', new ZodPipe(uuidParam)) id: string, @Query('version', new ZodPipe(z.coerce.number().int().positive().optional())) version?: number) {
    return this.db.tx((q) => this.svc.downloadUrl(q, u, id, version));
  }

  /** Inline preview. Office files are shown as PDF; the response is sandboxed so it cannot run script. */
  @Get('documents/:id/preview')
  @ApiQuery({ name: 'version', required: false })
  async preview(@CurrentUser() u: string, @Param('id', new ZodPipe(uuidParam)) id: string, @Query('version', new ZodPipe(z.coerce.number().int().positive().optional())) version: number | undefined, @Res() res: Response) {
    const p = await this.db.tx((q) => this.svc.preview(q, u, id, version));
    res.setHeader('Content-Type', p.mime.startsWith('text/') ? 'text/plain; charset=utf-8' : p.mime);
    res.setHeader('Content-Disposition', 'inline');
    res.setHeader('Content-Security-Policy', "sandbox; default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'");
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'private, no-store');
    res.send(p.data);
  }

  @Post('documents/:id/legal-hold')
  @HttpCode(200)
  @ApiZodBody(holdInput)
  hold(@CurrentUser() u: string, @Param('id', new ZodPipe(uuidParam)) id: string, @Body(new ZodPipe(holdInput)) body: z.infer<typeof holdInput>) {
    return this.db.tx((q) => this.svc.setLegalHold(q, u, id, body.hold, body.reason));
  }

  @Delete('documents/:id')
  @HttpCode(204)
  async purge(@CurrentUser() u: string, @Param('id', new ZodPipe(uuidParam)) id: string) {
    await this.db.tx((q) => this.svc.purge(q, u, id));
  }

  /** Signed, short-lived download. No bearer token needed; the link itself is the credential. */
  @Public()
  @Get('files/:token')
  async file(@Param('token', new ZodPipe(z.string().max(1000))) token: string, @Res() res: Response) {
    const p = this.svc.verifyToken(token);
    const f = await this.db.txAs(p.t, null, (q) => this.svc.read(q, p.d, p.v));
    res.setHeader('Content-Type', f.mime);
    res.setHeader('Content-Disposition', `attachment; filename="${f.filename.replace(/"/g, '')}"`);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('Digest', `sha-256=${Buffer.from(f.sha256, 'hex').toString('base64')}`);
    res.send(f.data);
  }

  // ----- evidence requests -----
  @Get('evidence-requests')
  requests(@CurrentUser() u: string) {
    return this.db.tx((q) => this.svc.requests(q, u));
  }

  @Post('evidence-requests')
  @ApiZodBody(requestCreate)
  request(@CurrentUser() u: string, @Body(new ZodPipe(requestCreate)) body: z.infer<typeof requestCreate>) {
    return this.db.tx((q) => this.svc.request(q, u, body));
  }

  @Post('evidence-requests/:id/submit')
  @HttpCode(200)
  @ApiZodBody(submitInput)
  submit(@CurrentUser() u: string, @Param('id', new ZodPipe(uuidParam)) id: string, @Body(new ZodPipe(submitInput)) body: z.infer<typeof submitInput>) {
    return this.db.tx((q) => this.svc.submitRequest(q, u, id, body.documentId, body.response));
  }

  @Post('evidence-requests/:id/decision')
  @HttpCode(200)
  @ApiZodBody(decisionInput)
  decide(@CurrentUser() u: string, @Param('id', new ZodPipe(uuidParam)) id: string, @Body(new ZodPipe(decisionInput)) body: z.infer<typeof decisionInput>) {
    return this.db.tx((q) => this.svc.decideRequest(q, u, id, body.decision, body.comment));
  }
}

@Module({
  imports: [IamModule, NotificationsModule],
  controllers: [EvidenceController],
  providers: [
    EvidenceService,
    {
      provide: BLOB_STORE,
      inject: [APP_CONFIG, PG_POOL],
      useFactory: (c: AppConfig, pool: pg.Pool) =>
        c.STORAGE_DRIVER === 's3'
          ? new S3BlobStore(s3Client({ region: c.S3_REGION, endpoint: c.S3_ENDPOINT, forcePathStyle: c.S3_FORCE_PATH_STYLE }), c.EVIDENCE_BUCKET!, tenantKeys(pool))
          : new FileBlobStore(c.EVIDENCE_DIR),
    },
    {
      provide: SCANNER,
      inject: [APP_CONFIG],
      useFactory: (c: AppConfig) => (c.SCANNER === 'clamav' ? new ClamAvScanner(c.CLAMAV_HOST!, c.CLAMAV_PORT, c.CLAMAV_TIMEOUT_MS) : new EicarOnlyScanner()),
    },
    {
      provide: PREVIEW_CONVERTER,
      inject: [APP_CONFIG],
      useFactory: (c: AppConfig) =>
        c.PREVIEW_DRIVER === 'gotenberg' ? new GotenbergConverter(c.GOTENBERG_URL!, c.PREVIEW_TIMEOUT_MS) : c.PREVIEW_DRIVER === 'soffice' ? new SofficeConverter(c.SOFFICE_BIN, c.PREVIEW_TIMEOUT_MS) : null,
    },
  ],
  exports: [EvidenceService, BLOB_STORE, SCANNER],
})
export class EvidenceModule {}
