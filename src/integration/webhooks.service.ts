import { createHmac, randomBytes } from 'node:crypto';
import { Inject, Injectable, Logger, ServiceUnavailableException } from '@nestjs/common';
import { z } from 'zod';
import { AuditService } from '../audit/audit.service.js';
import { APP_CONFIG, AppConfig } from '../common/config.js';
import { badRequest, notFound, preconditionFailed } from '../common/errors.js';
import { newId } from '../common/ids.js';
import { Db, Tx } from '../database/db.service.js';
import { NotificationService } from '../notifications/notifications.js';
import { EVENT_TYPES, matches } from './events.js';
import { assertSafeUrl, OutboundPolicy, postJson } from './outbound.js';
import { SECRET_BOX, SecretBox } from './secret-box.js';

const filter = z.string().refine((f) => f === '*' || EVENT_TYPES.includes(f) || (f.endsWith('.*') && EVENT_TYPES.some((e) => e.startsWith(f.slice(0, -1)))), 'Unknown event type');
export const webhookCreate = z.object({ url: z.string().url().max(2000), eventTypes: z.array(filter).min(1).max(50), description: z.string().max(500).optional() });
export const webhookUpdate = z.object({ url: z.string().url().max(2000).optional(), eventTypes: z.array(filter).min(1).max(50).optional(), active: z.boolean().optional(), description: z.string().max(500).optional() });
export const eventsQuery = z.object({ after: z.coerce.number().int().min(0).default(0), limit: z.coerce.number().int().min(1).max(500).default(100), type: z.string().max(80).optional() });

/** Retry schedule after each failed attempt (seconds); after the last one the delivery is dead. */
export const BACKOFF = [60, 300, 1800, 7200, 21600, 86400];
const MAX_ATTEMPTS = BACKOFF.length + 1;
const DISABLE_AFTER_DEAD = 5;
const LEASE_SECONDS = 120;

/** Standard Webhooks signature: base64 HMAC-SHA256 over "<id>.<timestamp>.<body>" with the secret's bytes. */
export function sign(secret: string, id: string, timestamp: number, body: string): string {
  const key = Buffer.from(secret.replace(/^whsec_/, ''), 'base64');
  return `v1,${createHmac('sha256', key).update(`${id}.${timestamp}.${body}`).digest('base64')}`;
}

const COLS = 'id, url, description, event_types, active, consecutive_dead, disabled_reason, created_by, created_at, version';

@Injectable()
export class WebhookService {
  private readonly log = new Logger(WebhookService.name);
  private readonly policy: OutboundPolicy;
  constructor(
    private readonly db: Db,
    private readonly audit: AuditService,
    private readonly notifications: NotificationService,
    @Inject(APP_CONFIG) cfg: AppConfig,
    @Inject(SECRET_BOX) private readonly box: SecretBox | null,
  ) {
    this.policy = { allowHttp: cfg.OUTBOUND_ALLOW_HTTP, allowPrivate: cfg.OUTBOUND_ALLOW_PRIVATE };
  }

  private requireBox(): SecretBox {
    if (!this.box) throw new ServiceUnavailableException('Integrations are not configured (INTEGRATION_SECRET_KEY is missing)');
    return this.box;
  }

  private async checkUrl(url: string) {
    try {
      await assertSafeUrl(url, this.policy);
    } catch (e) {
      throw badRequest('unsafe_url', (e as Error).message);
    }
  }

  /** The signing secret is shown once, at creation or rotation. */
  async create(q: Tx, actor: string, input: z.infer<typeof webhookCreate>) {
    const box = this.requireBox();
    await this.checkUrl(input.url);
    const id = newId();
    const secret = `whsec_${randomBytes(32).toString('base64')}`;
    await q.query('INSERT INTO webhook_subscription (tenant_id, id, url, description, event_types, secret_enc, created_by) VALUES ($1, $2, $3, $4, $5, $6, $7)', [
      q.tenantId, id, input.url, input.description ?? null, input.eventTypes, box.seal(secret, `${q.tenantId}:${id}`), actor,
    ]);
    await this.audit.record(q, { objectType: 'WEBHOOK', objectId: id, action: 'create', after: { url: input.url, eventTypes: input.eventTypes.join(',') } });
    return { ...(await this.get(q, id)), secret };
  }

  async get(q: Tx, id: string) {
    const w = await q.one<{ version: number; url: string; active: boolean }>(`SELECT ${COLS} FROM webhook_subscription WHERE id = $1`, [id]);
    if (!w) throw notFound('Webhook');
    return w;
  }

  list(q: Tx) {
    return q.query(`SELECT ${COLS} FROM webhook_subscription ORDER BY created_at`);
  }

  async update(q: Tx, id: string, version: number, input: z.infer<typeof webhookUpdate>) {
    const before = await this.get(q, id);
    if (input.url) await this.checkUrl(input.url);
    const row = await q.one(
      `UPDATE webhook_subscription SET url = coalesce($3, url), event_types = coalesce($4, event_types), description = coalesce($5, description),
              active = coalesce($6, active), consecutive_dead = CASE WHEN $6 THEN 0 ELSE consecutive_dead END,
              disabled_reason = CASE WHEN $6 THEN NULL ELSE disabled_reason END, version = version + 1
        WHERE id = $1 AND version = $2 RETURNING id`,
      [id, version, input.url ?? null, input.eventTypes ?? null, input.description ?? null, input.active ?? null],
    );
    if (!row) throw preconditionFailed();
    const after = await this.get(q, id);
    await this.audit.record(q, { objectType: 'WEBHOOK', objectId: id, action: 'update', before: { ...before }, after: { ...after } });
    return after;
  }

  async rotate(q: Tx, id: string) {
    const box = this.requireBox();
    await this.get(q, id);
    const secret = `whsec_${randomBytes(32).toString('base64')}`;
    await q.query('UPDATE webhook_subscription SET secret_enc = $2, version = version + 1 WHERE id = $1', [id, box.seal(secret, `${q.tenantId}:${id}`)]);
    await this.audit.record(q, { objectType: 'WEBHOOK', objectId: id, action: 'update', before: { secret: 'previous' }, after: { secret: 'rotated' } });
    return { ...(await this.get(q, id)), secret };
  }

  deliveries(q: Tx, id: string) {
    return q.query(
      `SELECT d.id, d.event_id, e.event_type, d.status, d.attempts, d.next_attempt_at, d.last_status, d.last_error, d.delivered_at, d.created_at
         FROM webhook_delivery d JOIN event_outbox e ON e.tenant_id = d.tenant_id AND e.id = d.event_id WHERE d.subscription_id = $1 ORDER BY d.created_at DESC LIMIT 200`,
      [id],
    );
  }

  async redeliver(q: Tx, deliveryId: string) {
    const row = await q.one("UPDATE webhook_delivery SET status = 'pending', attempts = 0, next_attempt_at = now(), last_error = NULL WHERE id = $1 RETURNING id", [deliveryId]);
    if (!row) throw notFound('Delivery');
    await this.audit.record(q, { objectType: 'WEBHOOK_DELIVERY', objectId: deliveryId, action: 'update', before: null, after: { redeliver: 'requested' } });
    return row;
  }

  /** Pull alternative to webhooks: the tenant's event feed by sequence number. */
  feed(q: Tx, f: z.infer<typeof eventsQuery>) {
    return q.query(
      `SELECT id, seq::float8 AS seq, event_type, object_type, object_id, payload, occurred_at FROM event_outbox
        WHERE event_outbox.seq > $1 AND ($3::text IS NULL OR event_type = $3) ORDER BY event_outbox.seq LIMIT $2`,
      [f.after, f.limit, f.type ?? null],
    );
  }

  private envelope(tenantId: string, e: { id: string; eventType: string; occurredAt: Date | string; payload: unknown }) {
    return JSON.stringify({ id: e.id, type: e.eventType, occurredAt: new Date(e.occurredAt).toISOString(), tenantId, data: e.payload });
  }

  private async send(tenantId: string, subId: string, sealed: string, url: string, e: { id: string; eventType: string; occurredAt: Date | string; payload: unknown }) {
    const secret = this.requireBox().open(sealed, `${tenantId}:${subId}`);
    const body = this.envelope(tenantId, e);
    const ts = Math.floor(Date.now() / 1000);
    return postJson(url, body, { 'webhook-id': e.id, 'webhook-timestamp': String(ts), 'webhook-signature': sign(secret, e.id, ts, body), 'user-agent': 'ERM-Webhooks/1' }, this.policy);
  }

  /** Sends a synthetic ping so the receiver can check its signature verification. */
  async test(q: Tx, id: string) {
    const w = await q.one<{ url: string; secretEnc: string }>('SELECT url, secret_enc FROM webhook_subscription WHERE id = $1', [id]);
    if (!w) throw notFound('Webhook');
    try {
      const r = await this.send(q.tenantId!, id, w.secretEnc, w.url, { id: newId(), eventType: 'webhook.ping', occurredAt: new Date(), payload: { subscriptionId: id } });
      return { ok: r.status >= 200 && r.status < 300, status: r.status };
    } catch (err) {
      return { ok: false, error: (err as Error).message };
    }
  }

  // ---------- dispatcher ----------
  /** Creates one delivery per matching active subscription for every event not yet fanned out. */
  async fanOut(q: Tx): Promise<number> {
    const events = await q.query<{ id: string; eventType: string; occurredAt: Date }>('SELECT id, event_type, occurred_at FROM event_outbox WHERE NOT fanned_out ORDER BY seq LIMIT 1000 FOR UPDATE SKIP LOCKED');
    if (!events.length) return 0;
    const subs = await q.query<{ id: string; eventTypes: string[]; createdAt: Date }>('SELECT id, event_types, created_at FROM webhook_subscription WHERE active');
    let n = 0;
    for (const e of events) {
      for (const s of subs) {
        // A subscription receives events from its creation onwards, not history.
        if (new Date(e.occurredAt) < new Date(s.createdAt) || !matches(s.eventTypes, e.eventType)) continue;
        await q.query('INSERT INTO webhook_delivery (tenant_id, id, subscription_id, event_id) VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING', [q.tenantId, newId(), s.id, e.id]);
        n++;
      }
    }
    await q.query('UPDATE event_outbox SET fanned_out = true WHERE id = ANY($1::uuid[])', [events.map((e) => e.id)]);
    return n;
  }

  /**
   * Claims due deliveries in a short transaction (lease), calls receivers outside any transaction,
   * then records each outcome. At-least-once: receivers dedupe on the webhook-id header.
   */
  async deliverDue(tenantId: string, limit = 50): Promise<{ delivered: number; failed: number; dead: number }> {
    const claimed = await this.db.txAs(tenantId, null, (q) =>
      q.query<{ id: string; subscriptionId: string; attempts: number; url: string; secretEnc: string; eventId: string; eventType: string; occurredAt: Date; payload: unknown }>(
        `WITH due AS (
           SELECT d.id FROM webhook_delivery d JOIN webhook_subscription s ON s.tenant_id = d.tenant_id AND s.id = d.subscription_id
            WHERE d.status = 'pending' AND d.next_attempt_at <= now() AND s.active ORDER BY d.next_attempt_at LIMIT $1 FOR UPDATE OF d SKIP LOCKED)
         UPDATE webhook_delivery d SET attempts = d.attempts + 1, next_attempt_at = now() + make_interval(secs => $2)
           FROM due, webhook_subscription s, event_outbox e
          WHERE d.id = due.id AND s.tenant_id = d.tenant_id AND s.id = d.subscription_id AND e.tenant_id = d.tenant_id AND e.id = d.event_id
         RETURNING d.id, d.subscription_id, d.attempts, s.url, s.secret_enc, e.id AS event_id, e.event_type, e.occurred_at, e.payload`,
        [limit, LEASE_SECONDS],
      ),
    );
    const out = { delivered: 0, failed: 0, dead: 0 };
    for (const d of claimed) {
      let status: number | null = null;
      let error: string | null = null;
      try {
        const r = await this.send(tenantId, d.subscriptionId, d.secretEnc, d.url, { id: d.eventId, eventType: d.eventType, occurredAt: d.occurredAt, payload: d.payload });
        status = r.status;
        if (r.status < 200 || r.status >= 300) error = `HTTP ${r.status}`;
      } catch (err) {
        error = (err as Error).message.slice(0, 500);
      }
      await this.db.txAs(tenantId, null, async (q) => {
        if (!error) {
          await q.query("UPDATE webhook_delivery SET status = 'delivered', delivered_at = now(), last_status = $2, last_error = NULL WHERE id = $1", [d.id, status]);
          await q.query('UPDATE webhook_subscription SET consecutive_dead = 0 WHERE id = $1', [d.subscriptionId]);
          out.delivered++;
          return;
        }
        // 410 Gone means the receiver has gone for good: stop sending.
        if (status === 410) return this.disable(q, d.subscriptionId, d.id, status, error);
        if (d.attempts >= MAX_ATTEMPTS) {
          await q.query("UPDATE webhook_delivery SET status = 'dead', last_status = $2, last_error = $3 WHERE id = $1", [d.id, status, error]);
          const s = await q.one<{ consecutiveDead: number }>('UPDATE webhook_subscription SET consecutive_dead = consecutive_dead + 1 WHERE id = $1 RETURNING consecutive_dead', [d.subscriptionId]);
          out.dead++;
          if (s && s.consecutiveDead >= DISABLE_AFTER_DEAD) await this.disable(q, d.subscriptionId, null, status, `${DISABLE_AFTER_DEAD} deliveries in a row failed every retry`);
          return;
        }
        await q.query('UPDATE webhook_delivery SET last_status = $2, last_error = $3, next_attempt_at = now() + make_interval(secs => $4) WHERE id = $1', [d.id, status, error, BACKOFF[d.attempts - 1]]);
        out.failed++;
      });
    }
    return out;
  }

  private async disable(q: Tx, subId: string, deliveryId: string | null, status: number | null, reason: string) {
    if (deliveryId) await q.query("UPDATE webhook_delivery SET status = 'dead', last_status = $2, last_error = $3 WHERE id = $1", [deliveryId, status, reason]);
    const s = await q.one<{ createdBy: string; url: string }>('UPDATE webhook_subscription SET active = false, disabled_reason = $2, version = version + 1 WHERE id = $1 AND active RETURNING created_by, url', [subId, reason]);
    if (!s) return;
    await this.audit.record(q, { objectType: 'WEBHOOK', objectId: subId, action: 'update', before: { active: true }, after: { active: false, disabledReason: reason } });
    await this.notifications.notify(q, [s.createdBy], 'webhook.disabled', { webhookId: subId, url: s.url, reason });
  }
}
