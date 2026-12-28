import { Body, Controller, Delete, Get, HttpCode, Inject, Injectable, Logger, Module, Param, Post, Put, Query } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { AuditService } from '../audit/audit.service.js';
import { APP_CONFIG, AppConfig } from '../common/config.js';
import { badRequest, notFound } from '../common/errors.js';
import { newId } from '../common/ids.js';
import { decodeCursor, pageQuery, PageQuery, toPage } from '../common/paging.js';
import { ApiCursorQuery, ApiZodBody, uuidParam, ZodPipe } from '../common/zod.js';
import { Db, Tx } from '../database/db.service.js';
import { CurrentUser, RequirePermission } from '../iam/decorators.js';
import { assertSafeUrl, OutboundPolicy, postJson } from '../integration/outbound.js';
import { SECRET_BOX, SecretBox, secretBoxFactory } from '../integration/secret-box.js';
import { PUSH_SENDER, type PushSender, pushSenderFactory } from '../mobile/push.js';
import { JobRunner } from '../ops/jobs.js';
import { MAILER, Mailer, mailerFactory } from './mailer.js';
import { escapeHtml, isUrgent, knownTemplates, preferenceFor, pushPreferenceFor, render } from './templates.js';

export { MAILER } from './mailer.js';
export type { Mailer } from './mailer.js';

const filter = z.string().regex(/^(\*|[a-z_]+\.\*|[a-z_]+\.[a-z_]+)$/).max(80);
export const preferencesInput = z.object({ preferences: z.array(z.object({ templateCode: filter, email: z.enum(['immediate', 'digest', 'off']), push: z.enum(['on', 'off']).optional() })).max(100) });
export const chatChannelInput = z.object({ kind: z.enum(['teams', 'slack']), name: z.string().trim().min(2).max(100), url: z.string().url().max(2000), templates: z.array(filter).min(1).max(50) });

const BACKOFF = [60, 300, 1800, 7200];
const MAX_ATTEMPTS = BACKOFF.length + 1;

@Injectable()
export class NotificationService {
  /**
   * In-app notifications, written in the caller's transaction so they appear only if the change
   * commits. The same transaction queues email (urgent ones at once, others in the daily digest,
   * per user preference) and team-channel messages; a dispatcher sends them afterwards.
   */
  async notify(q: Tx, userIds: string[], template: string, payload: Record<string, unknown>): Promise<void> {
    const unique = [...new Set(userIds)];
    const ids = unique.map(() => newId());
    if (unique.length) {
      await q.query(
        `INSERT INTO notification (tenant_id, id, user_id, template_code, payload)
         SELECT $1, u.id_new, u.user_id, $3, $4 FROM unnest($2::uuid[], $5::uuid[]) AS u(user_id, id_new)`,
        [q.tenantId, unique, template, payload, ids],
      );
      const prefs = await q.query<{ userId: string; templateCode: string; email: string; push: string | null }>('SELECT user_id, template_code, email, push FROM notification_preference WHERE user_id = ANY($1::uuid[])', [unique]);
      const active = new Set((await q.query<{ id: string }>("SELECT id FROM app_user WHERE id = ANY($1::uuid[]) AND status = 'active' AND erased_at IS NULL", [unique])).map((r) => r.id));
      const immediate = unique
        .map((u, i) => ({ u, n: ids[i]! }))
        .filter(({ u }) => active.has(u) && (preferenceFor(prefs.filter((p) => p.userId === u), template) ?? (isUrgent(template) ? 'immediate' : 'digest')) === 'immediate');
      if (immediate.length) {
        await q.query(
          `INSERT INTO notification_delivery (tenant_id, id, channel, notification_id, user_id, template_code, payload)
           SELECT $1, d.id, 'email', d.n, d.u, $4, $5 FROM unnest($2::uuid[], $3::uuid[], $6::uuid[]) AS d(u, n, id)`,
          [q.tenantId, immediate.map((x) => x.u), immediate.map((x) => x.n), template, payload, immediate.map(() => newId())],
        );
      }
      // Push (MOB-01): people with an active device, for urgent notifications unless they chose otherwise.
      const withDevice = new Set((await q.query<{ userId: string }>("SELECT DISTINCT user_id FROM mobile_device WHERE user_id = ANY($1::uuid[]) AND status = 'active' AND push_enabled AND push_token_enc IS NOT NULL", [unique])).map((r) => r.userId));
      const push = unique.map((u, i) => ({ u, n: ids[i]! })).filter(({ u }) => active.has(u) && withDevice.has(u) && pushPreferenceFor(prefs.filter((p) => p.userId === u), template));
      if (push.length) {
        await q.query(
          `INSERT INTO notification_delivery (tenant_id, id, channel, notification_id, user_id, template_code, payload)
           SELECT $1, d.id, 'push', d.n, d.u, $4, $5 FROM unnest($2::uuid[], $3::uuid[], $6::uuid[]) AS d(u, n, id)`,
          [q.tenantId, push.map((x) => x.u), push.map((x) => x.n), template, payload, push.map(() => newId())],
        );
      }
    }
    // Team channels get one message per event, whoever the recipients are.
    const channels = await q.query<{ id: string; templates: string[] }>('SELECT id, templates FROM chat_channel WHERE active');
    for (const c of channels) {
      if (!c.templates.some((f) => f === '*' || f === template || (f.endsWith('.*') && template.startsWith(f.slice(0, -1))))) continue;
      await q.query("INSERT INTO notification_delivery (tenant_id, id, channel, chat_channel_id, template_code, payload) VALUES ($1, $2, 'chat', $3, $4, $5)", [q.tenantId, newId(), c.id, template, payload]);
    }
  }

  async list(q: Tx, userId: string, page: PageQuery) {
    const rows = await q.query<{ id: string; templateCode: string; payload: Record<string, unknown> }>(
      `SELECT id, template_code, payload, read_at, created_at FROM notification
        WHERE user_id = $1 AND ($2::uuid IS NULL OR id < $2) ORDER BY id DESC LIMIT $3`,
      [userId, decodeCursor(page.cursor), page.limit + 1],
    );
    // The same wording as the email, so the notification centre and the inbox say the same thing.
    return toPage(rows.map((r) => ({ ...r, ...render(r.templateCode, r.payload ?? {}) })), page.limit);
  }

  async markRead(q: Tx, userId: string, id: string) {
    const row = await q.one('UPDATE notification SET read_at = coalesce(read_at, now()) WHERE id = $1 AND user_id = $2 RETURNING id', [id, userId]);
    if (!row) throw notFound('Notification');
  }

  async markAllRead(q: Tx, userId: string) {
    const rows = await q.query('UPDATE notification SET read_at = now() WHERE user_id = $1 AND read_at IS NULL RETURNING id', [userId]);
    return { marked: rows.length };
  }

  preferences(q: Tx, userId: string) {
    return q.query('SELECT template_code, email, push FROM notification_preference WHERE user_id = $1 ORDER BY template_code', [userId]);
  }

  async setPreferences(q: Tx, userId: string, input: z.infer<typeof preferencesInput>) {
    await q.query('DELETE FROM notification_preference WHERE user_id = $1', [userId]);
    for (const p of input.preferences) {
      await q.query('INSERT INTO notification_preference (tenant_id, user_id, template_code, email, push) VALUES ($1, $2, $3, $4, $5) ON CONFLICT (tenant_id, user_id, template_code) DO UPDATE SET email = EXCLUDED.email, push = EXCLUDED.push', [q.tenantId, userId, p.templateCode, p.email, p.push ?? null]);
    }
    return this.preferences(q, userId);
  }
}

/** Sends queued email and chat messages, builds daily digests. Runs on one server per slot. */
@Injectable()
export class NotificationDispatcher {
  private readonly log = new Logger(NotificationDispatcher.name);
  private readonly policy: OutboundPolicy;
  constructor(
    private readonly db: Db,
    private readonly jobs: JobRunner,
    @Inject(MAILER) private readonly mailer: Mailer,
    @Inject(SECRET_BOX) private readonly box: SecretBox | null,
    @Inject(APP_CONFIG) private readonly cfg: AppConfig,
    @Inject(PUSH_SENDER) private readonly push: PushSender | null,
  ) {
    this.policy = { allowHttp: cfg.OUTBOUND_ALLOW_HTTP, allowPrivate: cfg.OUTBOUND_ALLOW_PRIVATE };
  }

  private link(path: string | null) {
    return path && this.cfg.APP_BASE_URL ? new URL(path, this.cfg.APP_BASE_URL).toString() : null;
  }

  private email(subject: string, lines: { text: string; link: string | null }[], footer: string) {
    const text = [...lines.map((l) => (l.link ? `${l.text}\n${l.link}` : l.text)), '', footer].join('\n\n');
    const html = `<!doctype html><html><body style="font-family:system-ui,sans-serif;color:#1f2933">${lines
      .map((l) => `<p>${escapeHtml(l.text)}${l.link ? `<br><a href="${escapeHtml(l.link)}">Open in ERM</a>` : ''}</p>`)
      .join('')}<p style="color:#6b7280;font-size:12px">${escapeHtml(footer)}</p></body></html>`;
    return { subject, text, html };
  }

  @Cron(process.env.NOTIFY_CRON ?? '* * * * *', { name: 'notification-dispatch' })
  cron() {
    return this.jobs.run('notification-dispatch', () => this.runAll(), { leaseSeconds: 300 });
  }

  @Cron(process.env.DIGEST_CRON ?? '5 * * * *', { name: 'notification-digest' })
  cronDigest() {
    return this.jobs.run('notification-digest', () => this.digestAll(), { leaseSeconds: 900 });
  }

  async runAll() {
    const tenants = await this.db.global((q) => q.query<{ id: string }>("SELECT id FROM tenant WHERE status = 'active' AND move_state IS NULL"));
    const out = { sent: 0, failed: 0 };
    for (const t of tenants) {
      const r = await this.deliver(t.id);
      out.sent += r.sent;
      out.failed += r.failed;
    }
    return out;
  }

  /** Claims due deliveries (lease), sends outside any transaction, records outcomes. */
  async deliver(tenantId: string, limit = 100) {
    const due = await this.db.txAs(tenantId, null, (q) =>
      q.query<{ id: string; channel: string; userId: string | null; chatChannelId: string | null; notificationId: string | null; templateCode: string; payload: Record<string, unknown>; attempts: number }>(
        `WITH d AS (SELECT id FROM notification_delivery WHERE status = 'pending' AND next_attempt_at <= now() ORDER BY next_attempt_at LIMIT $1 FOR UPDATE SKIP LOCKED)
         UPDATE notification_delivery n SET attempts = n.attempts + 1, next_attempt_at = now() + interval '5 minutes' FROM d WHERE n.id = d.id
         RETURNING n.id, n.channel, n.user_id, n.chat_channel_id, n.notification_id, n.template_code, n.payload, n.attempts`,
        [limit],
      ),
    );
    const out = { sent: 0, failed: 0 };
    for (const d of due) {
      let error: string | null = null;
      let skipped: string | null = null;
      try {
        if (d.channel === 'push') {
          const r = await this.sendPush(tenantId, d);
          if (r.skipped) skipped = r.skipped;
          else if (r.error) error = r.error;
        } else if (d.channel === 'chat') {
          const c = await this.db.txAs(tenantId, null, (q) => q.one<{ kind: string; urlEnc: string; active: boolean }>('SELECT kind, url_enc, active FROM chat_channel WHERE id = $1', [d.chatChannelId]));
          if (!c?.active) skipped = 'channel inactive';
          else {
            if (!this.box) throw new Error('INTEGRATION_SECRET_KEY is not set');
            const url = this.box.open(c.urlEnc, `${tenantId}:${d.chatChannelId}`);
            const r = render(d.templateCode, d.payload);
            const link = this.link(r.path);
            const text = `*${r.subject}*\n${r.text}${link ? `\n${link}` : ''}`;
            const body =
              c.kind === 'slack'
                ? { text }
                : { type: 'message', attachments: [{ contentType: 'application/vnd.microsoft.card.adaptive', content: { type: 'AdaptiveCard', version: '1.4', body: [{ type: 'TextBlock', text: r.subject, weight: 'Bolder', wrap: true }, { type: 'TextBlock', text: r.text, wrap: true }], ...(link ? { actions: [{ type: 'Action.OpenUrl', title: 'Open in ERM', url: link }] } : {}) } }] };
            const res = await postJson(url, JSON.stringify(body), {}, this.policy);
            if (res.status < 200 || res.status >= 300) error = `HTTP ${res.status}`;
          }
        } else {
          const u = await this.db.txAs(tenantId, null, (q) => q.one<{ email: string; name: string; status: string; erasedAt: Date | null }>('SELECT email, name, status, erased_at FROM app_user WHERE id = $1', [d.userId]));
          if (!u || u.status !== 'active' || u.erasedAt) skipped = 'recipient inactive';
          else if (d.channel === 'digest') {
            const items = (d.payload.items as { templateCode: string; payload: Record<string, unknown> }[]) ?? [];
            const lines = items.map((i) => {
              const r = render(i.templateCode, i.payload);
              return { text: `${r.subject}: ${r.text}`, link: this.link(r.path) };
            });
            await this.mailer.send({ to: u.email, ...this.email(`Your ERM summary: ${items.length} update${items.length === 1 ? '' : 's'}`, lines, 'Daily summary. Change what you receive under Notification preferences.') });
          } else {
            const r = render(d.templateCode, d.payload);
            await this.mailer.send({ to: u.email, ...this.email(r.subject, [{ text: r.text, link: this.link(r.path) }], 'You get this email for urgent updates. Change it under Notification preferences.') });
          }
        }
      } catch (err) {
        error = (err as Error).message.slice(0, 500);
      }
      await this.db.txAs(tenantId, null, async (q) => {
        if (skipped) await q.query("UPDATE notification_delivery SET status = 'skipped', last_error = $2 WHERE id = $1", [d.id, skipped]);
        else if (!error) {
          await q.query("UPDATE notification_delivery SET status = 'sent', sent_at = now(), last_error = NULL WHERE id = $1", [d.id]);
          out.sent++;
        } else if (d.attempts >= MAX_ATTEMPTS) {
          await q.query("UPDATE notification_delivery SET status = 'failed', last_error = $2 WHERE id = $1", [d.id, error]);
          out.failed++;
        } else {
          await q.query('UPDATE notification_delivery SET last_error = $2, next_attempt_at = now() + make_interval(secs => $3) WHERE id = $1', [d.id, error, BACKOFF[d.attempts - 1]]);
          out.failed++;
        }
      });
    }
    return out;
  }

  /** One notification to each of the person's devices; tokens the provider says are dead are retired. */
  private async sendPush(tenantId: string, d: { userId: string | null; notificationId: string | null; templateCode: string; payload: Record<string, unknown>; id: string }): Promise<{ skipped?: string; error?: string }> {
    if (!this.push) return { skipped: 'push not configured' };
    if (!this.box) return { error: 'INTEGRATION_SECRET_KEY is not set' };
    const { devices, detail, user } = await this.db.txAs(tenantId, null, async (q) => ({
      devices: await q.query<{ id: string; platform: 'ios' | 'android'; pushTokenEnc: string }>("SELECT id, platform, push_token_enc FROM mobile_device WHERE user_id = $1 AND status = 'active' AND push_enabled AND push_token_enc IS NOT NULL", [d.userId]),
      detail: (await q.one<{ pushDetail: string }>('SELECT push_detail FROM tenant WHERE id = $1', [tenantId]))!.pushDetail,
      user: await q.one<{ status: string; erasedAt: Date | null }>('SELECT status, erased_at FROM app_user WHERE id = $1', [d.userId]),
    }));
    if (!user || user.status !== 'active' || user.erasedAt) return { skipped: 'recipient inactive' };
    if (!devices.length) return { skipped: 'no active device' };
    const r = render(d.templateCode, d.payload);
    // A lock screen is not private: by default the message says only that something is waiting.
    const title = detail === 'subject' ? r.subject : 'ERM';
    const body = detail === 'subject' ? 'Open the app to see details.' : 'You have a new update.';
    let delivered = 0;
    const failures: string[] = [];
    for (const dev of devices) {
      const token = this.box.open(dev.pushTokenEnc, `${tenantId}:device:${dev.id}`);
      const o = await this.push.send({ platform: dev.platform, token, title, body, data: { notificationId: d.notificationId ?? '', template: d.templateCode, path: r.path ?? '' } });
      if (o.outcome === 'delivered') delivered++;
      else if (o.outcome === 'token_invalid') {
        await this.db.txAs(tenantId, null, (q) => q.query("UPDATE mobile_device SET status = 'token_invalid', push_token_enc = NULL, revoked_at = now(), revoked_reason = $2 WHERE id = $1", [dev.id, o.detail]));
      } else failures.push(o.detail);
    }
    if (delivered) return {};
    return failures.length ? { error: failures.join('; ').slice(0, 500) } : { skipped: 'every device token was invalid' };
  }

  async digestAll() {
    const tenants = await this.db.global((q) => q.query<{ id: string }>("SELECT id FROM tenant WHERE status = 'active' AND move_state IS NULL"));
    let queued = 0;
    for (const t of tenants) queued += await this.digest(t.id);
    return { queued };
  }

  /**
   * Once a day per user, at DIGEST_LOCAL_HOUR in the tenant's time zone: one email listing unread,
   * non-immediate notifications since the last digest. Users who chose "off" get nothing.
   */
  async digest(tenantId: string, force = false): Promise<number> {
    return this.db.txAs(tenantId, null, async (q) => {
      const hour = (await q.one<{ h: number }>('SELECT extract(hour FROM now())::int AS h'))!.h;
      if (!force && hour < this.cfg.DIGEST_LOCAL_HOUR) return 0;
      const users = await q.query<{ userId: string; since: Date }>(
        `SELECT u.id AS user_id, coalesce(d.last_sent_at, now() - interval '1 day') AS since FROM app_user u
           LEFT JOIN notification_digest d ON d.tenant_id = u.tenant_id AND d.user_id = u.id
          WHERE u.status = 'active' AND u.erased_at IS NULL AND (d.last_sent_at IS NULL OR d.last_sent_at < date_trunc('day', now()) OR $1)`,
        [force],
      );
      let queued = 0;
      for (const u of users) {
        const prefs = await q.query<{ templateCode: string; email: string }>('SELECT template_code, email FROM notification_preference WHERE user_id = $1', [u.userId]);
        const items = (await q.query<{ templateCode: string; payload: Record<string, unknown> }>(
          'SELECT template_code, payload FROM notification WHERE user_id = $1 AND read_at IS NULL AND created_at > $2 ORDER BY created_at LIMIT 200',
          [u.userId, u.since],
        )).filter((n) => (preferenceFor(prefs, n.templateCode) ?? (isUrgent(n.templateCode) ? 'immediate' : 'digest')) === 'digest');
        await q.query('INSERT INTO notification_digest (tenant_id, user_id, last_sent_at) VALUES ($1, $2, now()) ON CONFLICT (tenant_id, user_id) DO UPDATE SET last_sent_at = now()', [tenantId, u.userId]);
        if (!items.length) continue;
        await q.query("INSERT INTO notification_delivery (tenant_id, id, channel, user_id, template_code, payload) VALUES ($1, $2, 'digest', $3, 'digest', $4)", [tenantId, newId(), u.userId, { items: items.slice(0, 50), total: items.length }]);
        queued++;
      }
      return queued;
    });
  }
}

@Injectable()
export class ChatChannelService {
  private readonly policy: OutboundPolicy;
  constructor(
    private readonly audit: AuditService,
    @Inject(SECRET_BOX) private readonly box: SecretBox | null,
    @Inject(APP_CONFIG) cfg: AppConfig,
  ) {
    this.policy = { allowHttp: cfg.OUTBOUND_ALLOW_HTTP, allowPrivate: cfg.OUTBOUND_ALLOW_PRIVATE };
  }

  list(q: Tx) {
    return q.query('SELECT id, kind, name, templates, active, created_by, created_at FROM chat_channel ORDER BY created_at');
  }

  async create(q: Tx, actor: string, input: z.infer<typeof chatChannelInput>) {
    if (!this.box) throw badRequest('not_configured', 'Integrations are not configured (INTEGRATION_SECRET_KEY is missing)');
    try {
      await assertSafeUrl(input.url, this.policy);
    } catch (e) {
      throw badRequest('unsafe_url', (e as Error).message);
    }
    const id = newId();
    await q.query('INSERT INTO chat_channel (tenant_id, id, kind, name, url_enc, templates, created_by) VALUES ($1, $2, $3, $4, $5, $6, $7)', [
      q.tenantId, id, input.kind, input.name, this.box.seal(input.url, `${q.tenantId}:${id}`), input.templates, actor,
    ]);
    await this.audit.record(q, { objectType: 'CHAT_CHANNEL', objectId: id, action: 'create', after: { kind: input.kind, name: input.name, templates: input.templates.join(',') } });
    return (await this.list(q)).find((c) => (c as { id: string }).id === id);
  }

  async deactivate(q: Tx, id: string) {
    const r = await q.one('UPDATE chat_channel SET active = false WHERE id = $1 RETURNING id', [id]);
    if (!r) throw notFound('Channel');
    await this.audit.record(q, { objectType: 'CHAT_CHANNEL', objectId: id, action: 'update', before: { active: true }, after: { active: false } });
  }
}

@ApiTags('Notifications')
@ApiBearerAuth()
@Controller()
export class NotificationController {
  constructor(
    private readonly db: Db,
    private readonly svc: NotificationService,
    private readonly chat: ChatChannelService,
  ) {}

  @Get('notifications')
  @ApiCursorQuery()
  list(@CurrentUser() userId: string, @Query(new ZodPipe(pageQuery)) page: PageQuery) {
    return this.db.tx((q) => this.svc.list(q, userId, page));
  }

  @Post('notifications/:id/read')
  @HttpCode(204)
  async read(@CurrentUser() userId: string, @Param('id', new ZodPipe(uuidParam)) id: string) {
    await this.db.tx((q) => this.svc.markRead(q, userId, id));
  }

  @Post('notifications/read-all')
  @HttpCode(200)
  readAll(@CurrentUser() userId: string) {
    return this.db.tx((q) => this.svc.markAllRead(q, userId));
  }

  @Get('notification-templates')
  templates() {
    return knownTemplates().map((code) => ({ code, urgent: isUrgent(code) }));
  }

  @Get('me/notification-preferences')
  prefs(@CurrentUser() userId: string) {
    return this.db.tx((q) => this.svc.preferences(q, userId));
  }

  @Put('me/notification-preferences')
  @ApiZodBody(preferencesInput)
  setPrefs(@CurrentUser() userId: string, @Body(new ZodPipe(preferencesInput)) body: z.infer<typeof preferencesInput>) {
    return this.db.tx((q) => this.svc.setPreferences(q, userId, body));
  }

  @Get('chat-channels')
  @RequirePermission('INTEGRATION', 'DISPLAY')
  channels() {
    return this.db.tx((q) => this.chat.list(q));
  }

  @Post('chat-channels')
  @ApiZodBody(chatChannelInput)
  @RequirePermission('INTEGRATION', 'CHANGE')
  createChannel(@CurrentUser() u: string, @Body(new ZodPipe(chatChannelInput)) body: z.infer<typeof chatChannelInput>) {
    return this.db.tx((q) => this.chat.create(q, u, body));
  }

  @Delete('chat-channels/:id')
  @HttpCode(204)
  @RequirePermission('INTEGRATION', 'CHANGE')
  async removeChannel(@Param('id', new ZodPipe(uuidParam)) id: string) {
    await this.db.tx((q) => this.chat.deactivate(q, id));
  }
}

@Module({
  controllers: [NotificationController],
  providers: [
    NotificationService, NotificationDispatcher, ChatChannelService,
    { provide: MAILER, inject: [APP_CONFIG], useFactory: mailerFactory },
    { provide: SECRET_BOX, inject: [APP_CONFIG], useFactory: secretBoxFactory },
    { provide: PUSH_SENDER, inject: [APP_CONFIG], useFactory: pushSenderFactory },
  ],
  exports: [NotificationService, NotificationDispatcher, MAILER, PUSH_SENDER, SECRET_BOX],
})
export class NotificationsModule {}
