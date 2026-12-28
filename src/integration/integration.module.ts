import { Body, Controller, Get, Headers, HttpCode, Inject, Injectable, Logger, Module, Param, Patch, Post, Query } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { JobRunner } from '../ops/jobs.js';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { APP_CONFIG, AppConfig } from '../common/config.js';
import { requireIfMatch } from '../common/etag.js';
import { ApiZodBody, uuidParam, ZodPipe } from '../common/zod.js';
import { Db } from '../database/db.service.js';
import { CurrentUser, RequirePermission } from '../iam/decorators.js';
import { IamModule } from '../iam/iam.module.js';
import { NotificationsModule } from '../notifications/notifications.js';
import { connectorCreate, ConnectorService } from './connectors.service.js';
import { EVENT_TYPES } from './events.js';
import { hrisFeed, HrisService } from './hris.service.js';
import { SECRET_BOX, secretBoxFactory } from './secret-box.js';
import { eventsQuery, webhookCreate, WebhookService, webhookUpdate } from './webhooks.service.js';

/** One loop drives the bus: fan events out to webhooks, deliver, then run connectors; plus log retention. */
@Injectable()
export class IntegrationDispatcher {
  @Inject(JobRunner) private readonly jobs!: JobRunner;
  private readonly log = new Logger(IntegrationDispatcher.name);
  private running = false;
  constructor(
    private readonly db: Db,
    private readonly webhooks: WebhookService,
    private readonly connectors: ConnectorService,
    @Inject(APP_CONFIG) private readonly cfg: AppConfig,
  ) {}

  async runTenant(tenantId: string) {
    const fanned = await this.db.txAs(tenantId, null, (q) => this.webhooks.fanOut(q));
    const delivery = await this.webhooks.deliverDue(tenantId);
    const connectors = await this.connectors.runAll(tenantId);
    return { fanned, ...delivery, connectors };
  }

  /** Scheduled entry point: runs on one server per slot (JobRunner). */
  @Cron(process.env.WEBHOOK_CRON ?? '* * * * *', { name: 'integration-dispatch' })
  cron_runAll() {
    return this.jobs.run('integration-dispatch', () => this.runAll(), { leaseSeconds: 120 });
  }

  async runAll() {
    if (this.running) return; // never overlap runs within one instance; SKIP LOCKED covers several instances
    this.running = true;
    try {
      const tenants = await this.db.global((q) => q.query<{ id: string }>("SELECT id FROM tenant WHERE status = 'active' AND move_state IS NULL"));
      for (const t of tenants) {
        try {
          await this.runTenant(t.id);
        } catch (err) {
          this.log.error({ msg: 'integration dispatch failed', tenantId: t.id, err: (err as Error).message });
        }
      }
    } finally {
      this.running = false;
    }
  }

  /** Scheduled entry point: runs on one server per slot (JobRunner). */
  @Cron(process.env.RETENTION_CRON ?? '45 1 * * *', { name: 'security-event-retention' })
  cron_purgeSecurityEvents() {
    return this.jobs.run('security-event-retention', () => this.purgeSecurityEvents(), { leaseSeconds: 900 });
  }

  /** Daily: purge security events past retention (never under 180 days, CERT-In). */
  async purgeSecurityEvents(): Promise<number> {
    const tenants = await this.db.global((q) => q.query<{ id: string }>('SELECT id FROM tenant WHERE move_state IS NULL'));
    let n = 0;
    for (const t of tenants) {
      const r = await this.db.txAs(t.id, null, async (q) => {
        // Sign-in session records (token hashes) follow the same retention as security events.
        await q.query('DELETE FROM user_session WHERE first_seen < now() - make_interval(days => $1)', [this.cfg.SECURITY_EVENT_RETENTION_DAYS]);
        return q.one<{ n: string }>('SELECT app_purge_security_events($1)::text AS n', [this.cfg.SECURITY_EVENT_RETENTION_DAYS]);
      });
      n += Number(r?.n ?? 0);
    }
    return n;
  }
}

const activeBody = z.object({ active: z.boolean() });

@ApiTags('Integration')
@ApiBearerAuth()
@Controller()
export class IntegrationController {
  constructor(
    private readonly db: Db,
    private readonly webhooks: WebhookService,
    private readonly connectors: ConnectorService,
    private readonly hris: HrisService,
  ) {}

  @Get('events/types')
  types() {
    return EVENT_TYPES;
  }

  @Get('events')
  @RequirePermission('INTEGRATION', 'DISPLAY')
  events(@Query(new ZodPipe(eventsQuery)) f: z.infer<typeof eventsQuery>) {
    return this.db.tx((q) => this.webhooks.feed(q, f));
  }

  @Get('webhooks')
  @RequirePermission('INTEGRATION', 'DISPLAY')
  list() {
    return this.db.tx((q) => this.webhooks.list(q));
  }

  @Post('webhooks')
  @ApiZodBody(webhookCreate)
  @RequirePermission('INTEGRATION', 'CHANGE')
  create(@CurrentUser() u: string, @Body(new ZodPipe(webhookCreate)) body: z.infer<typeof webhookCreate>) {
    return this.db.tx((q) => this.webhooks.create(q, u, body));
  }

  @Patch('webhooks/:id')
  @ApiZodBody(webhookUpdate)
  @RequirePermission('INTEGRATION', 'CHANGE')
  update(@Param('id', new ZodPipe(uuidParam)) id: string, @Headers('if-match') ifMatch: string | undefined, @Body(new ZodPipe(webhookUpdate)) body: z.infer<typeof webhookUpdate>) {
    return this.db.tx((q) => this.webhooks.update(q, id, requireIfMatch(ifMatch), body));
  }

  @Post('webhooks/:id/rotate-secret')
  @HttpCode(200)
  @RequirePermission('INTEGRATION', 'CHANGE')
  rotate(@Param('id', new ZodPipe(uuidParam)) id: string) {
    return this.db.tx((q) => this.webhooks.rotate(q, id));
  }

  @Post('webhooks/:id/test')
  @HttpCode(200)
  @RequirePermission('INTEGRATION', 'CHANGE')
  test(@Param('id', new ZodPipe(uuidParam)) id: string) {
    return this.db.tx((q) => this.webhooks.test(q, id));
  }

  @Get('webhooks/:id/deliveries')
  @RequirePermission('INTEGRATION', 'DISPLAY')
  deliveries(@Param('id', new ZodPipe(uuidParam)) id: string) {
    return this.db.tx((q) => this.webhooks.deliveries(q, id));
  }

  @Post('webhook-deliveries/:id/redeliver')
  @HttpCode(200)
  @RequirePermission('INTEGRATION', 'CHANGE')
  redeliver(@Param('id', new ZodPipe(uuidParam)) id: string) {
    return this.db.tx((q) => this.webhooks.redeliver(q, id));
  }

  @Get('connectors')
  @RequirePermission('INTEGRATION', 'DISPLAY')
  connectorList() {
    return this.db.tx((q) => this.connectors.list(q));
  }

  @Post('connectors')
  @ApiZodBody(connectorCreate)
  @RequirePermission('INTEGRATION', 'CHANGE')
  connectorCreate(@CurrentUser() u: string, @Body(new ZodPipe(connectorCreate)) body: z.infer<typeof connectorCreate>) {
    return this.db.tx((q) => this.connectors.create(q, u, body));
  }

  @Post('connectors/:id/active')
  @HttpCode(200)
  @ApiZodBody(activeBody)
  @RequirePermission('INTEGRATION', 'CHANGE')
  connectorActive(@Param('id', new ZodPipe(uuidParam)) id: string, @Body(new ZodPipe(activeBody)) body: z.infer<typeof activeBody>) {
    return this.db.tx((q) => this.connectors.setActive(q, id, body.active));
  }

  @Get('issues/:id/external-links')
  @RequirePermission('INTEGRATION', 'DISPLAY')
  links(@Param('id', new ZodPipe(uuidParam)) id: string) {
    return this.db.tx((q) => this.connectors.links(q, 'ISSUE', id));
  }

  @Post('integrations/hris/users')
  @HttpCode(200)
  @ApiZodBody(hrisFeed)
  hrisFeed(@CurrentUser() u: string, @Body(new ZodPipe(hrisFeed)) body: z.infer<typeof hrisFeed>) {
    return this.db.tx((q) => this.hris.apply(q, u, body));
  }
}

@Module({
  imports: [IamModule, NotificationsModule],
  controllers: [IntegrationController],
  providers: [
    WebhookService, ConnectorService, HrisService, IntegrationDispatcher,
    { provide: SECRET_BOX, inject: [APP_CONFIG], useFactory: secretBoxFactory },
  ],
  exports: [IntegrationDispatcher],
})
export class IntegrationModule {}
