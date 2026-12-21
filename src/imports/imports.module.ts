import { Body, Controller, Get, HttpCode, Module, Param, Post, UploadedFile, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiBearerAuth, ApiConsumes, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { badRequest } from '../common/errors.js';
import { ApiZodBody, uuidParam, ZodPipe } from '../common/zod.js';
import { ControlsModule } from '../controls/controls.module.js';
import { CustomizingModule } from '../customizing/customizing.js';
import { Db } from '../database/db.service.js';
import { CurrentUser, RequirePermission } from '../iam/decorators.js';
import { IamModule } from '../iam/iam.module.js';
import { RiskModule } from '../risk/risk.module.js';
import { parseCsv } from './csv.js';
import { ImportService, jsonImport, loadInput, TARGET_FIELDS, templateCreate } from './import.service.js';

const csvFields = z.object({
  target: z.enum(['risk', 'control']),
  templateId: z.string().uuid().optional(),
  mapping: z.string().max(20_000).optional(),
});
const MAX_CSV_BYTES = 10 * 1024 * 1024;

@ApiTags('Imports')
@ApiBearerAuth()
@Controller('imports')
export class ImportController {
  constructor(
    private readonly db: Db,
    private readonly svc: ImportService,
  ) {}

  @Get('fields')
  fields() {
    return TARGET_FIELDS;
  }

  @Get('templates')
  @RequirePermission('IMPORT', 'DISPLAY', 'any')
  templates() {
    return this.db.tx((q) => this.svc.listTemplates(q));
  }

  @Post('templates')
  @ApiZodBody(templateCreate)
  createTemplate(@CurrentUser() u: string, @Body(new ZodPipe(templateCreate)) body: z.infer<typeof templateCreate>) {
    return this.db.tx((q) => this.svc.createTemplate(q, u, body));
  }

  @Get()
  @RequirePermission('IMPORT', 'DISPLAY', 'any')
  list() {
    return this.db.tx((q) => this.svc.list(q));
  }

  /** Dry run from a CSV file (`;` or `,` separated). Nothing is created until /load. */
  @Post('csv')
  @ApiConsumes('multipart/form-data')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: MAX_CSV_BYTES, files: 1 } }))
  csv(@CurrentUser() u: string, @Body(new ZodPipe(csvFields)) body: z.infer<typeof csvFields>, @UploadedFile() file?: { originalname: string; buffer: Buffer }) {
    if (!file) throw badRequest('file_required', 'Attach a CSV file as "file"');
    let parsed: ReturnType<typeof parseCsv>;
    let mapping: Record<string, string> | undefined;
    try {
      parsed = parseCsv(file.buffer.toString('utf8'));
      mapping = body.mapping ? (JSON.parse(body.mapping) as Record<string, string>) : undefined;
    } catch (e) {
      throw badRequest('invalid_file', (e as Error).message);
    }
    if (!parsed.rows.length) throw badRequest('invalid_file', 'The file has no data rows');
    return this.db.tx((q) => this.svc.validate(q, u, { target: body.target, fileName: file.originalname.slice(0, 200), rows: parsed.rows, mapping, templateId: body.templateId, raw: file.buffer }));
  }

  /** Dry run from rows the client already parsed (for example from an .xlsx in the browser). */
  @Post('json')
  @ApiZodBody(jsonImport)
  json(@CurrentUser() u: string, @Body(new ZodPipe(jsonImport)) body: z.infer<typeof jsonImport>) {
    return this.db.tx((q) => this.svc.validate(q, u, body));
  }

  @Get(':id')
  @RequirePermission('IMPORT', 'DISPLAY', 'any')
  report(@Param('id', new ZodPipe(uuidParam)) id: string) {
    return this.db.tx((q) => this.svc.report(q, id));
  }

  /** Loads the validated rows. Send an Idempotency-Key so a retried request cannot load twice. */
  @Post(':id/load')
  @HttpCode(200)
  @ApiZodBody(loadInput)
  load(@CurrentUser() u: string, @Param('id', new ZodPipe(uuidParam)) id: string, @Body(new ZodPipe(loadInput)) body: z.infer<typeof loadInput>) {
    return this.db.tx((q) => this.svc.load(q, u, id, body.includeDuplicates));
  }

  @Get(':id/reconciliation')
  @RequirePermission('IMPORT', 'DISPLAY', 'any')
  reconciliation(@Param('id', new ZodPipe(uuidParam)) id: string) {
    return this.db.tx((q) => this.svc.reconciliation(q, id));
  }
}

@Module({
  imports: [IamModule, CustomizingModule, RiskModule, ControlsModule],
  controllers: [ImportController],
  providers: [ImportService],
})
export class ImportsModule {}
