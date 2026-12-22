import { Controller, Get, HttpCode, Param, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { decodeCursor, pageQuery, PageQuery, toPage } from '../common/paging.js';
import { ApiCursorQuery, uuidParam, ZodPipe } from '../common/zod.js';
import { Db } from '../database/db.service.js';
import { RequirePermission } from '../iam/decorators.js';
import { Context } from '../common/context.js';
import { AnchorService } from './anchor.service.js';
import { AuditService } from './audit.service.js';
import { SecurityEventService } from './security-event.service.js';

const objectType = z.string().regex(/^[A-Z][A-Z0-9_]{1,39}$/);

@ApiTags('Audit')
@ApiBearerAuth()
@Controller()
export class AuditController {
  constructor(
    private readonly db: Db,
    private readonly audit: AuditService,
    private readonly events: SecurityEventService,
    private readonly anchors: AnchorService,
  ) {}

  /** Change documents for one record: who changed what, when, from which value to which. */
  @Get('audit/history/:objectType/:id')
  @RequirePermission('AUDIT_LOG', 'DISPLAY', 'any')
  history(@Param('objectType', new ZodPipe(objectType)) type: string, @Param('id', new ZodPipe(uuidParam)) id: string) {
    return this.db.tx((q) => this.audit.history(q, type, id));
  }

  /** Checks recent daily anchors against their write-once copies. */
  @Post('audit/anchors/verify')
  @HttpCode(200)
  @RequirePermission('AUDIT_LOG', 'VERIFY')
  verifyAnchors() {
    return this.anchors.verifyAnchors(Context.require().tenantId);
  }

  @Post('audit/verify')
  @HttpCode(200)
  @RequirePermission('AUDIT_LOG', 'VERIFY')
  verify() {
    return this.db.tx(async (q) => {
      const result = await this.audit.verify(q);
      await this.events.record(q, result.ok ? 'audit.chain_verified' : 'audit.chain_broken', { ...result });
      return result;
    });
  }

  @Get('security-events')
  @ApiCursorQuery()
  @RequirePermission('SECURITY_EVENT', 'DISPLAY')
  async securityEvents(@Query(new ZodPipe(pageQuery)) page: PageQuery) {
    return this.db.tx(async (q) => toPage(await this.events.list(q, decodeCursor(page.cursor), page.limit), page.limit));
  }
}
