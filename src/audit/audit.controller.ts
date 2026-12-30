import { Controller, Get, HttpCode, Param, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiQuery, ApiTags } from '@nestjs/swagger';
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

/** Records that configure the workspace, for the Administration overview's recent changes (R1). */
export const CONFIG_TYPES = [
  'ROLE', 'SCORING_PROFILE', 'RISK_CATEGORY', 'RISK_TEMPLATE', 'CUSTOM_FIELD_DEF', 'NUMBER_RANGE', 'ORG_UNIT', 'OBJECTIVE',
  'TENANT', 'TENANT_KEY', 'SAML_CONNECTION', 'SCIM_TOKEN', 'WEBHOOK', 'CONNECTOR', 'CHAT_CHANNEL', 'REGULATOR_RULE', 'REG_FEED',
] as const;
const changesQuery = z.object({ limit: z.coerce.number().int().min(1).max(50).default(10) });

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

  /** The latest changes to workspace configuration, newest first, with who made them and which fields changed. */
  @Get('audit/config-changes')
  @ApiQuery({ name: 'limit', required: false, schema: { type: 'integer', minimum: 1, maximum: 50, default: 10 } })
  @RequirePermission('AUDIT_LOG', 'DISPLAY', 'any')
  configChanges(@Query(new ZodPipe(changesQuery)) query: z.infer<typeof changesQuery>) {
    return this.db.tx((q) =>
      q.query(
        `SELECT l.id, l.object_type, l.object_id, l.action, l.occurred_at, l.actor_id, u.name AS actor_name,
                coalesce((SELECT array_agg(i.field_name ORDER BY i.field_name) FROM change_log_item i
                           WHERE i.tenant_id = l.tenant_id AND i.change_log_id = l.id), '{}') AS fields
           FROM change_log l LEFT JOIN app_user u ON u.tenant_id = l.tenant_id AND u.id = l.actor_id
          WHERE l.object_type = ANY($1)
          ORDER BY l.seq DESC LIMIT $2`,
        [CONFIG_TYPES, query.limit],
      ),
    );
  }

  @Get('security-events')
  @ApiCursorQuery()
  @RequirePermission('SECURITY_EVENT', 'DISPLAY')
  async securityEvents(@Query(new ZodPipe(pageQuery)) page: PageQuery) {
    return this.db.tx(async (q) => toPage(await this.events.list(q, decodeCursor(page.cursor), page.limit), page.limit));
  }
}
