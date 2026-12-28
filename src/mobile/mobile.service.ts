import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { z } from 'zod';
import { AuditService } from '../audit/audit.service.js';
import { SecurityEventService } from '../audit/security-event.service.js';
import { APP_CONFIG, AppConfig } from '../common/config.js';
import { ApiError, notFound } from '../common/errors.js';
import { newId } from '../common/ids.js';
import { Db, Tx } from '../database/db.service.js';
import { SECRET_BOX, SecretBox } from '../integration/secret-box.js';
import { HandoverService } from '../work/handover.service.js';

export const deviceRegister = z.object({
  platform: z.enum(['ios', 'android']),
  pushToken: z.string().trim().min(16).max(4096).optional(),
  appVersion: z.string().trim().min(1).max(40),
  osVersion: z.string().trim().max(40).optional(),
  label: z.string().trim().max(100).optional(),
});
export const deviceUpdate = z.object({
  pushToken: z.string().trim().min(16).max(4096).nullable().optional(),
  pushEnabled: z.boolean().optional(),
  appVersion: z.string().trim().min(1).max(40).optional(),
  osVersion: z.string().trim().max(40).optional(),
});
export const syncQuery = z.object({ deviceId: z.string().uuid(), since: z.coerce.number().int().min(0).optional() });
export const offlineUpload = z.object({
  deviceId: z.string().uuid(),
  // The device's clock when it sent this batch, to correct the times it recorded.
  deviceNow: z.iso.datetime({ offset: true }),
  actions: z.array(z.object({
    clientId: z.string().min(8).max(100),
    kind: z.literal('attestation'),
    campaignId: z.string().uuid(),
    decision: z.enum(['attest', 'decline']),
    comment: z.string().trim().max(2000).optional(),
    contentHashes: z.array(z.string().regex(/^[0-9a-f]{64}$/)).max(20),
    answeredAt: z.iso.datetime({ offset: true }),
    offlineToken: z.string().max(200),
  })).min(1).max(100),
});

const MAX_DEVICES = 10;
const MAX_ITEMS = 2000;
type Item = { key: string; type: string; id: string; data: Record<string, unknown> };
const digest = (data: unknown) => createHash('sha256').update(JSON.stringify(data)).digest('hex');

/**
 * Mobile backend (MOB-01, MOB-02).
 *
 * Devices register with an optional push token, kept encrypted and used only to send a short
 * notification (by default without any detail, since lock screens are not private).
 *
 * Sync returns what changed for the person since the device's last sync: their open work, pending
 * attestations with the policy texts (so they can be read and answered offline), requested ESG
 * values and unread notifications. The server remembers what each device holds, so removals come
 * back as deletes. A device that missed a response (its `since` is not the last generation) gets a
 * full reset rather than a wrong diff.
 *
 * Offline answers are uploaded later. Each carries the signed token the device received with the
 * attestation and is idempotent by its client id. The device's clock is corrected by its reported
 * time; an answer cannot predate its download. A campaign closed while the person was offline still
 * accepts an answer made before it closed, for a few days, marked as synced late. Every other
 * conflict (answered elsewhere, excused, no longer in the audience) is reported, never overwritten.
 */
@Injectable()
export class MobileService {
  constructor(
    @Inject(APP_CONFIG) private readonly cfg: AppConfig,
    @Inject(SECRET_BOX) private readonly box: SecretBox | null,
    private readonly db: Db,
    private readonly audit: AuditService,
    private readonly events: SecurityEventService,
    private readonly work: HandoverService,
  ) {}

  // ---------- devices ----------

  private tokenHash(tenantId: string, token: string) {
    return createHash('sha256').update(`${tenantId}:${token}`).digest('hex');
  }

  private seal(tenantId: string, deviceId: string, token: string) {
    if (!this.box) throw new ApiError(409, 'push_unavailable', 'Push notifications are not available on this deployment (INTEGRATION_SECRET_KEY)');
    return this.box.seal(token, `${tenantId}:device:${deviceId}`);
  }

  async register(q: Tx, user: string, input: z.infer<typeof deviceRegister>) {
    let id = newId();
    if (input.pushToken) {
      const hash = this.tokenHash(q.tenantId!, input.pushToken);
      const same = await q.one<{ id: string; userId: string }>("SELECT id, user_id FROM mobile_device WHERE push_token_hash = $1 AND status = 'active'", [hash]);
      if (same?.userId === user) {
        await q.query('UPDATE mobile_device SET app_version = $2, os_version = $3, label = coalesce($4, label), last_seen_at = now() WHERE id = $1', [same.id, input.appVersion, input.osVersion ?? null, input.label ?? null]);
        return this.device(q, user, same.id);
      }
      // A device handed to someone else: the previous person stops receiving on it.
      if (same) await q.query("UPDATE mobile_device SET status = 'revoked', revoked_at = now(), revoked_reason = 'registered by another user', push_token_enc = NULL WHERE id = $1", [same.id]);
    }
    const active = await q.query<{ id: string }>("SELECT id FROM mobile_device WHERE user_id = $1 AND status = 'active' ORDER BY last_seen_at", [user]);
    for (const old of active.slice(0, Math.max(0, active.length - MAX_DEVICES + 1))) {
      await q.query("UPDATE mobile_device SET status = 'revoked', revoked_at = now(), revoked_reason = 'device limit', push_token_enc = NULL WHERE id = $1", [old.id]);
    }
    id = newId();
    await q.query(
      `INSERT INTO mobile_device (tenant_id, id, user_id, platform, push_token_enc, push_token_hash, app_version, os_version, label) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
      [q.tenantId, id, user, input.platform, input.pushToken ? this.seal(q.tenantId!, id, input.pushToken) : null, input.pushToken ? this.tokenHash(q.tenantId!, input.pushToken) : null, input.appVersion, input.osVersion ?? null, input.label ?? null],
    );
    await this.events.record(q, 'device.registered', { deviceId: id, platform: input.platform, push: !!input.pushToken });
    return this.device(q, user, id);
  }

  private async ownDevice(q: Tx, user: string, id: string) {
    const d = await q.one<{ id: string; userId: string; status: string; syncGeneration: string }>('SELECT id, user_id, status, sync_generation FROM mobile_device WHERE id = $1', [id]);
    if (!d || d.userId !== user) throw notFound('Device');
    if (d.status !== 'active') throw new ApiError(410, 'device_revoked', 'This device was signed out; register it again');
    return d;
  }

  async device(q: Tx, user: string, id: string) {
    const d = await q.one<{ userId: string }>('SELECT id, user_id, platform, (push_token_enc IS NOT NULL) AS has_push_token, push_enabled, app_version, os_version, label, status, last_sync_at, last_seen_at, created_at FROM mobile_device WHERE id = $1', [id]);
    if (!d || d.userId !== user) throw notFound('Device');
    return d;
  }

  mine(q: Tx, user: string) {
    return q.query("SELECT id, platform, (push_token_enc IS NOT NULL) AS has_push_token, push_enabled, app_version, os_version, label, status, last_sync_at, last_seen_at, created_at FROM mobile_device WHERE user_id = $1 AND status = 'active' ORDER BY last_seen_at DESC", [user]);
  }

  async update(q: Tx, user: string, id: string, input: z.infer<typeof deviceUpdate>) {
    await this.ownDevice(q, user, id);
    if (input.pushToken) {
      const hash = this.tokenHash(q.tenantId!, input.pushToken);
      await q.query("UPDATE mobile_device SET status = 'revoked', revoked_at = now(), revoked_reason = 'registered by another user', push_token_enc = NULL WHERE push_token_hash = $1 AND status = 'active' AND id <> $2", [hash, id]);
      await q.query('UPDATE mobile_device SET push_token_enc = $2, push_token_hash = $3 WHERE id = $1', [id, this.seal(q.tenantId!, id, input.pushToken), hash]);
    } else if (input.pushToken === null) {
      await q.query('UPDATE mobile_device SET push_token_enc = NULL, push_token_hash = NULL WHERE id = $1', [id]);
    }
    await q.query('UPDATE mobile_device SET push_enabled = coalesce($2, push_enabled), app_version = coalesce($3, app_version), os_version = coalesce($4, os_version), last_seen_at = now() WHERE id = $1', [
      id, input.pushEnabled ?? null, input.appVersion ?? null, input.osVersion ?? null,
    ]);
    return this.device(q, user, id);
  }

  async revoke(q: Tx, actor: string, id: string, reason: string, own: boolean) {
    const d = await q.one<{ userId: string; status: string }>('SELECT user_id, status FROM mobile_device WHERE id = $1', [id]);
    if (!d || (own && d.userId !== actor)) throw notFound('Device');
    if (d.status === 'active') {
      await q.query("UPDATE mobile_device SET status = 'revoked', revoked_at = now(), revoked_reason = $2, push_token_enc = NULL WHERE id = $1", [id, reason]);
      await q.query('DELETE FROM mobile_sync_item WHERE device_id = $1', [id]);
      await this.events.record(q, 'device.revoked', { deviceId: id, userId: d.userId, reason });
    }
    return { id, status: 'revoked' };
  }

  adminList(q: Tx, userId?: string) {
    return q.query(
      `SELECT d.id, d.user_id, u.name AS user_name, d.platform, d.app_version, d.os_version, d.label, d.status, d.revoked_reason, d.last_sync_at, d.last_seen_at, d.created_at
         FROM mobile_device d JOIN app_user u ON u.tenant_id = d.tenant_id AND u.id = d.user_id WHERE ($1::uuid IS NULL OR d.user_id = $1) ORDER BY d.last_seen_at DESC LIMIT 1000`,
      [userId ?? null],
    );
  }

  // ---------- offline tokens ----------

  private sign(parts: string[]) {
    return createHmac('sha256', this.cfg.MOBILE_SIGNING_SECRET!).update(parts.join('.')).digest('base64url');
  }

  private offlineToken(tenantId: string, user: string, device: string, campaign: string) {
    if (!this.cfg.MOBILE_SIGNING_SECRET) return null;
    const at = String(Date.now());
    return `${at}.${this.sign([tenantId, user, device, campaign, at])}`;
  }

  private checkToken(tenantId: string, user: string, device: string, campaign: string, token: string): number | null {
    if (!this.cfg.MOBILE_SIGNING_SECRET) return null;
    const [at, sig] = token.split('.');
    if (!at || !sig || !/^\d{13}$/.test(at)) return null;
    const want = Buffer.from(this.sign([tenantId, user, device, campaign, at]));
    const got = Buffer.from(sig);
    return want.length === got.length && timingSafeEqual(want, got) ? Number(at) : null;
  }

  // ---------- sync ----------

  private async items(q: Tx, user: string): Promise<Item[]> {
    const out: Item[] = [];
    for (const w of await this.work.work(q, user)) out.push({ key: `work:${w.type}:${w.id}`, type: 'work', id: w.id, data: { kind: w.type, no: w.no, title: w.title, orgUnitId: w.orgUnitId } });
    const campaigns = await q.query<{ campaignId: string; campaignNo: string; title: string; dueDate: string; status: string; versionIds: string[] }>(
      `SELECT c.id AS campaign_id, c.campaign_no, c.title, c.due_date::text, a.status, c.version_ids FROM policy_attestation a JOIN attestation_campaign c ON c.tenant_id = a.tenant_id AND c.id = a.campaign_id
        WHERE a.user_id = $1 AND c.status = 'open' AND a.status IN ('pending', 'overdue') ORDER BY c.due_date`,
      [user],
    );
    for (const c of campaigns) {
      const policies = await q.query('SELECT p.policy_no, p.title, v.id AS version_id, v.version_no, v.content, v.content_sha256 FROM policy_version v JOIN policy p ON p.tenant_id = v.tenant_id AND p.id = v.policy_id WHERE v.id = ANY($1) ORDER BY p.policy_no', [c.versionIds]);
      // The token is not part of the digest: a new one each sync must not count as a change.
      out.push({ key: `attestation:${c.campaignId}`, type: 'attestation', id: c.campaignId, data: { campaignNo: c.campaignNo, title: c.title, dueDate: c.dueDate, status: c.status, policies } });
    }
    for (const v of await q.query<{ id: string }>(
      `SELECT v.id, m.code AS metric_code, m.name AS metric, m.unit, o.name AS org_unit, p.code AS period, p.due_on::text AS due_on, v.status, v.value::text AS value, v.review_comment, v.version
         FROM esg_value v JOIN esg_metric m ON m.tenant_id = v.tenant_id AND m.id = v.metric_id JOIN org_unit o ON o.tenant_id = v.tenant_id AND o.id = v.org_unit_id
         JOIN esg_period p ON p.tenant_id = v.tenant_id AND p.id = v.period_id WHERE v.owner_id = $1 AND p.status = 'open' AND v.status IN ('requested', 'rejected')`,
      [user],
    )) out.push({ key: `esg:${v.id}`, type: 'esg_value', id: v.id, data: v });
    for (const n of await q.query<{ id: string }>('SELECT id, template_code, payload, created_at FROM notification WHERE user_id = $1 AND read_at IS NULL ORDER BY created_at DESC LIMIT 50', [user])) {
      out.push({ key: `notification:${n.id}`, type: 'notification', id: n.id, data: n });
    }
    return out.slice(0, MAX_ITEMS);
  }

  async sync(q: Tx, user: string, input: z.infer<typeof syncQuery>) {
    const d = await this.ownDevice(q, user, input.deviceId);
    await q.query('SELECT 1 FROM mobile_device WHERE id = $1 FOR UPDATE', [d.id]);
    const generation = Number(d.syncGeneration);
    const reset = input.since === undefined || input.since !== generation;
    const items = await this.items(q, user);
    const held = reset ? new Map<string, string>() : new Map((await q.query<{ itemKey: string; digest: string }>('SELECT item_key, digest FROM mobile_sync_item WHERE device_id = $1', [d.id])).map((r) => [r.itemKey, r.digest]));
    const current = new Map(items.map((i) => [i.key, digest(i.data)]));
    const upserts = items
      .filter((i) => held.get(i.key) !== current.get(i.key))
      .map((i) => ({ ...i, data: i.type === 'attestation' ? { ...i.data, offlineToken: this.offlineToken(q.tenantId!, user, d.id, i.id) } : i.data }));
    const deletes = [...held.keys()].filter((k) => !current.has(k));
    await q.query('DELETE FROM mobile_sync_item WHERE device_id = $1', [d.id]);
    if (items.length) {
      await q.query('INSERT INTO mobile_sync_item (tenant_id, device_id, item_key, digest) SELECT $1, $2, k, g FROM unnest($3::text[], $4::text[]) AS x(k, g)', [q.tenantId, d.id, [...current.keys()], [...current.values()]]);
    }
    const next = generation + 1;
    await q.query('UPDATE mobile_device SET sync_generation = $2, last_sync_at = now(), last_seen_at = now() WHERE id = $1', [d.id, next]);
    return { generation: next, reset, upserts, deletes, total: items.length, serverTime: new Date().toISOString(), offlineAnswers: !!this.cfg.MOBILE_SIGNING_SECRET };
  }

  // ---------- offline answers ----------

  async upload(tenantId: string, user: string, input: z.infer<typeof offlineUpload>) {
    await this.db.txAs(tenantId, user, (q) => this.ownDevice(q, user, input.deviceId));
    if (!this.cfg.MOBILE_SIGNING_SECRET) throw new ApiError(409, 'offline_unavailable', 'Offline answers are not available on this deployment (MOBILE_SIGNING_SECRET)');
    const offset = Date.now() - Date.parse(input.deviceNow);
    const results = [];
    // One transaction per answer: one conflict never blocks the others.
    for (const a of input.actions) results.push(await this.db.txAs(tenantId, user, (q) => this.answer(q, user, input.deviceId, offset, a)));
    return { serverTime: new Date().toISOString(), clockOffsetMs: offset, results };
  }

  private async answer(q: Tx, user: string, deviceId: string, offset: number, a: z.infer<typeof offlineUpload>['actions'][number]) {
    const prior = await q.one<{ outcome: string; detail: Record<string, unknown> }>('SELECT outcome, detail FROM mobile_offline_action WHERE device_id = $1 AND client_id = $2', [deviceId, a.clientId]);
    if (prior) return { clientId: a.clientId, outcome: prior.outcome, ...prior.detail, replay: true };
    const done = async (outcome: string, detail: Record<string, unknown> = {}) => {
      await q.query('INSERT INTO mobile_offline_action (tenant_id, device_id, client_id, kind, outcome, detail) VALUES ($1, $2, $3, $4, $5, $6)', [q.tenantId, deviceId, a.clientId, a.kind, outcome, JSON.stringify(detail)]);
      return { clientId: a.clientId, outcome, ...detail };
    };
    const issuedAt = this.checkToken(q.tenantId!, user, deviceId, a.campaignId, a.offlineToken);
    if (issuedAt === null) return done('rejected_token', { detail: 'The answer does not carry a valid token for this person, device and campaign' });
    let answeredAt = Date.parse(a.answeredAt) + offset;
    if (answeredAt < issuedAt - 60_000) return done('rejected_clock', { detail: 'The answer is dated before the campaign reached the device' });
    const clamped = answeredAt > Date.now() + 60_000;
    if (clamped) answeredAt = Date.now();
    const row = await q.one<{ status: string; answeredAt: Date | null; channel: string; versionIds: string[]; campaignStatus: string; closedAt: Date | null }>(
      `SELECT a.status, a.answered_at, a.channel, c.version_ids, c.status AS campaign_status, c.closed_at FROM policy_attestation a JOIN attestation_campaign c ON c.tenant_id = a.tenant_id AND c.id = a.campaign_id
        WHERE a.campaign_id = $1 AND a.user_id = $2 FOR UPDATE OF a`,
      [a.campaignId, user],
    );
    if (!row) return done('conflict_not_in_audience', { detail: 'You are no longer asked to confirm this campaign' });
    const wanted = a.decision === 'attest' ? 'attested' : 'declined';
    if (row.status === 'attested' || row.status === 'declined') {
      return row.status === wanted
        ? done('duplicate', { detail: 'Already answered the same way', answeredAt: row.answeredAt, channel: row.channel })
        : done('conflict_already_answered', { detail: `Already ${row.status} elsewhere; the earlier answer stands`, existing: { status: row.status, answeredAt: row.answeredAt, channel: row.channel } });
    }
    if (row.status === 'excused') return done('conflict_excused', { detail: 'You were excused from this campaign' });
    let late = false;
    if (row.campaignStatus !== 'open') {
      const closedAt = row.closedAt ? new Date(row.closedAt).getTime() : 0;
      if (!closedAt || answeredAt > closedAt || Date.now() - closedAt > this.cfg.MOBILE_OFFLINE_GRACE_DAYS * 86_400_000) {
        return done('conflict_campaign_closed', { detail: 'The campaign closed before this answer could count' });
      }
      late = true;
    }
    if (a.decision === 'decline' && !a.comment) return done('invalid', { detail: 'Say why you cannot confirm' });
    const expected = (await q.query<{ contentSha256: string }>('SELECT content_sha256 FROM policy_version WHERE id = ANY($1)', [row.versionIds])).map((v) => v.contentSha256).sort();
    if (a.decision === 'attest' && JSON.stringify([...a.contentHashes].sort()) !== JSON.stringify(expected)) {
      return done('conflict_content_changed', { detail: 'The texts on the device are not the campaign\'s; sync and read them again' });
    }
    const at = new Date(answeredAt);
    await q.query(
      `UPDATE policy_attestation SET status = $3, attested_hashes = $4, comment = $5, answered_at = $6, channel = 'mobile_offline', device_id = $7, device_answered_at = $6, late_sync = $8
        WHERE campaign_id = $1 AND user_id = $2`,
      [a.campaignId, user, wanted, a.decision === 'attest' ? expected : null, a.comment ?? null, at, deviceId, late],
    );
    await this.audit.record(q, { objectType: 'ATTESTATION_CAMPAIGN', objectId: a.campaignId, action: 'update', before: null, after: { user, decision: a.decision, channel: 'mobile_offline', answeredAt: at.toISOString(), lateSync: late } });
    return done(late ? 'accepted_late' : 'accepted', { answeredAt: at.toISOString(), ...(clamped ? { clockClamped: true } : {}) });
  }
}
