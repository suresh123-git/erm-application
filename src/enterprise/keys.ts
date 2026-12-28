import { DecryptCommand, DescribeKeyCommand, GenerateDataKeyCommand, KMSClient } from '@aws-sdk/client-kms';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import { AuditService } from '../audit/audit.service.js';
import { SecurityEventService } from '../audit/security-event.service.js';
import { APP_CONFIG, AppConfig } from '../common/config.js';
import { ApiError, badRequest, conflict, notFound } from '../common/errors.js';
import { newId } from '../common/ids.js';
import { Db, Tx } from '../database/db.service.js';
import { BLOB_STORE, BlobStore } from '../evidence/storage.js';
import { assertDifferentActors, AuthzService } from '../iam/authz.service.js';
import { NotificationService } from '../notifications/notifications.js';

export const keyRegister = z.object({ keyArn: z.string().trim().regex(/^arn:aws:kms:[a-z0-9-]+:\d{12}:key\/[A-Za-z0-9-]+$/, 'Give the full key ARN (arn:aws:kms:<region>:<account>:key/<id>); aliases are not accepted') });

export interface KeyCheck {
  ok: boolean;
  keyState?: string;
  keyManager?: string;
  multiRegion?: boolean;
  /** True when the key refused a request without this tenant's encryption context (recommended). */
  contextEnforced?: boolean;
  error?: string;
}

/** Checks that the API can use a key for one tenant: describe it, then a data key round trip. */
export interface KmsChecker {
  check(keyArn: string, tenantId: string): Promise<KeyCheck>;
}
export const KMS_CHECKER = Symbol('KMS_CHECKER');

export class AwsKmsChecker implements KmsChecker {
  async check(keyArn: string, tenantId: string): Promise<KeyCheck> {
    const region = keyArn.split(':')[3]!;
    const kms = new KMSClient({ region });
    try {
      const d = (await kms.send(new DescribeKeyCommand({ KeyId: keyArn }))).KeyMetadata!;
      const base = { keyState: d.KeyState, keyManager: d.KeyManager, multiRegion: d.MultiRegion ?? false };
      if (d.KeyState !== 'Enabled') return { ok: false, ...base, error: `key state is ${d.KeyState}` };
      if (d.KeyUsage !== 'ENCRYPT_DECRYPT' || d.KeySpec !== 'SYMMETRIC_DEFAULT') return { ok: false, ...base, error: 'use a symmetric encryption key (SYMMETRIC_DEFAULT, ENCRYPT_DECRYPT)' };
      if (d.MultiRegion) return { ok: false, ...base, error: 'multi-Region keys can be replicated outside India; use a single-Region key' };
      const ctx = { tenant: tenantId };
      const dk = await kms.send(new GenerateDataKeyCommand({ KeyId: keyArn, KeySpec: 'AES_256', EncryptionContext: ctx }));
      const back = await kms.send(new DecryptCommand({ KeyId: keyArn, CiphertextBlob: dk.CiphertextBlob, EncryptionContext: ctx }));
      if (!dk.Plaintext || !back.Plaintext || !timingSafeEqual(Buffer.from(dk.Plaintext), Buffer.from(back.Plaintext))) return { ok: false, ...base, error: 'data key round trip failed' };
      // A key policy that pins the tenant context refuses this; one that does not still works, with a warning.
      const contextEnforced = await kms.send(new GenerateDataKeyCommand({ KeyId: keyArn, KeySpec: 'AES_256' })).then(() => false, () => true);
      return { ok: true, ...base, contextEnforced };
    } catch (e) {
      const err = e as { name?: string; message?: string };
      return { ok: false, error: `${err.name ?? 'Error'}: ${(err.message ?? '').slice(0, 300)}` };
    } finally {
      kms.destroy();
    }
  }
}

/** Tests: a key works unless its ARN was marked refused. */
export class StubKmsChecker implements KmsChecker {
  readonly refused = new Set<string>();
  async check(keyArn: string): Promise<KeyCheck> {
    if (this.refused.has(keyArn)) return { ok: false, keyState: 'Disabled', error: 'KMS.DisabledException: key is disabled' };
    return { ok: true, keyState: 'Enabled', keyManager: 'CUSTOMER', multiRegion: false, contextEnforced: true };
  }
}

const KEY_COLS = 'id, key_arn, managed_by, status, registered_by, verified_at, activated_by, activated_at, retired_at, last_check_at, last_error, rekeyed, rekey_done_at, created_at';
const BLOB_TABLES = ['document_version', 'export_file', 'tenant_export'];

/**
 * Customer-managed keys (ENT-02, BYOK). The customer creates a symmetric, single-Region KMS key in
 * their own AWS account in Mumbai or Hyderabad and grants the API's role use of it for their tenant
 * only. A tenant administrator registers it, the platform verifies it, and a second administrator
 * activates it. New files are then written with it; existing files are re-encrypted in the background.
 * The key is checked every hour: if the customer disables it or removes our access, files become
 * unreadable at once (that is the point) and administrators are told; access returns with the key.
 */
@Injectable()
export class TenantKeyService {
  private readonly log = new Logger(TenantKeyService.name);
  constructor(
    @Inject(APP_CONFIG) private readonly cfg: AppConfig,
    @Inject(KMS_CHECKER) private readonly kms: KmsChecker | null,
    @Inject(BLOB_STORE) private readonly store: BlobStore,
    private readonly db: Db,
    private readonly audit: AuditService,
    private readonly authz: AuthzService,
    private readonly events: SecurityEventService,
    private readonly notifications: NotificationService,
  ) {}

  private checker(): KmsChecker {
    if (!this.kms) throw new ApiError(409, 'kms_unavailable', 'Customer-managed keys are not available on this deployment (KMS_DRIVER=off)');
    return this.kms;
  }

  /** The statements the customer adds to their key policy: our role, this tenant's context only. */
  policy(tenantId: string) {
    const role = this.cfg.API_ROLE_ARN ?? 'arn:aws:iam::<platform-account>:role/<api-task-role>';
    return {
      principal: role,
      statements: [
        { Sid: 'ErmUseForOneTenant', Effect: 'Allow', Principal: { AWS: role }, Action: ['kms:Encrypt', 'kms:Decrypt', 'kms:ReEncrypt*', 'kms:GenerateDataKey*'], Resource: '*', Condition: { StringEquals: { 'kms:EncryptionContext:tenant': tenantId } } },
        { Sid: 'ErmDescribe', Effect: 'Allow', Principal: { AWS: role }, Action: 'kms:DescribeKey', Resource: '*' },
      ],
      requirements: ['Symmetric key (SYMMETRIC_DEFAULT), usage ENCRYPT_DECRYPT', 'Single-Region key in ap-south-1 (Mumbai) or ap-south-2 (Hyderabad)', 'Keep automatic yearly rotation on', 'Do not schedule deletion: deleting the key makes every file encrypted with it unreadable for good'],
    };
  }

  async list(q: Tx, user: string) {
    await this.authz.assert(q, user, 'TENANT_KEY', 'DISPLAY', { scope: 'tenant' });
    const current = await q.one<{ kmsKeyArn: string | null }>('SELECT kms_key_arn FROM tenant WHERE id = $1', [q.tenantId]);
    return { current: current?.kmsKeyArn ?? null, keys: await q.query(`SELECT ${KEY_COLS} FROM tenant_key ORDER BY created_at DESC`), policy: this.policy(q.tenantId!) };
  }

  private async key(q: Tx, id: string) {
    const k = await q.one<{ id: string; keyArn: string; status: string; registeredBy: string | null; verifiedAt: Date | null; managedBy: string }>(`SELECT ${KEY_COLS} FROM tenant_key WHERE id = $1 FOR UPDATE`, [id]);
    if (!k) throw notFound('Key');
    return k;
  }

  async register(q: Tx, user: string, input: z.infer<typeof keyRegister>) {
    await this.authz.assert(q, user, 'TENANT_KEY', 'CHANGE', { scope: 'tenant' });
    const region = input.keyArn.split(':')[3]!;
    const allowed = this.cfg.KMS_ALLOWED_REGIONS.split(',').map((s) => s.trim());
    if (!allowed.includes(region)) throw badRequest('key_region_not_allowed', `Keys must be in ${allowed.join(' or ')} so tenant data stays in India; this key is in ${region}`);
    if (await q.one('SELECT 1 FROM tenant_key WHERE key_arn = $1', [input.keyArn])) throw conflict('key_exists', 'This key is already registered');
    const id = newId();
    await q.query("INSERT INTO tenant_key (tenant_id, id, key_arn, managed_by, status, registered_by) VALUES ($1, $2, $3, 'customer', 'pending', $4)", [q.tenantId, id, input.keyArn, user]);
    await this.audit.record(q, { objectType: 'TENANT_KEY', objectId: id, action: 'create', after: { keyArn: input.keyArn } });
    await this.events.record(q, 'tenant.key_registered', { keyId: id, keyArn: input.keyArn });
    return { id, status: 'pending', policy: this.policy(q.tenantId!) };
  }

  async verify(q: Tx, user: string, id: string) {
    await this.authz.assert(q, user, 'TENANT_KEY', 'CHANGE', { scope: 'tenant' });
    const k = await this.key(q, id);
    if (!['pending', 'verified', 'retired'].includes(k.status)) throw conflict('invalid_state', `A ${k.status} key is checked by the hourly job`);
    const r = await this.checker().check(k.keyArn, q.tenantId!);
    await q.query(`UPDATE tenant_key SET status = CASE WHEN $2 THEN 'verified' ELSE status END, verified_at = CASE WHEN $2 THEN now() ELSE verified_at END, last_check_at = now(), last_error = $3 WHERE id = $1`, [id, r.ok, r.ok ? null : r.error]);
    if (r.ok) await this.events.record(q, 'tenant.key_verified', { keyId: id });
    return { ...r, warnings: r.ok && !r.contextEnforced ? ['The key policy does not require this tenant\'s encryption context. Add the condition from the policy template so the key cannot be used for anything else.'] : [] };
  }

  /** A second administrator switches new files to a verified key; the previous key is retired. */
  async activate(q: Tx, user: string, id: string) {
    await this.authz.assert(q, user, 'TENANT_KEY', 'CHANGE', { scope: 'tenant' });
    const k = await this.key(q, id);
    if (k.status !== 'verified') throw conflict('not_verified', 'Verify the key first');
    if (!k.verifiedAt || Date.now() - new Date(k.verifiedAt).getTime() > 86_400_000) throw conflict('verification_stale', 'The key was verified more than a day ago; verify it again');
    assertDifferentActors(k.registeredBy, user, 'The administrator who registered a key cannot also activate it');
    const prev = await q.one<{ id: string }>("SELECT id FROM tenant_key WHERE status IN ('active', 'unavailable')");
    if (prev) await q.query("UPDATE tenant_key SET status = 'retired', retired_at = now() WHERE id = $1", [prev.id]);
    await q.query("UPDATE tenant_key SET status = 'active', activated_by = $2, activated_at = now(), rekey_cursor = NULL, rekeyed = 0, rekey_done_at = NULL WHERE id = $1", [id, user]);
    await q.query('UPDATE tenant SET kms_key_arn = $2 WHERE id = $1', [q.tenantId, k.keyArn]);
    await this.audit.record(q, { objectType: 'TENANT_KEY', objectId: id, action: 'transition', before: { status: 'verified' }, after: { status: 'active', retired: prev?.id ?? null } });
    await this.events.record(q, 'tenant.key_activated', { keyId: id, keyArn: k.keyArn, retired: prev?.id ?? null });
    const admins = (await this.authz.holders(q, 'TENANT_KEY', 'CHANGE', (await q.one<{ id: string }>('SELECT id FROM org_unit WHERE parent_id IS NULL'))!.id)).filter((u) => u !== user);
    await this.notifications.notify(q, admins, 'tenant.key_activated', { keyId: id, keyArn: k.keyArn });
    return { id, status: 'active', note: 'New files use this key now (other servers within 5 minutes). Existing files are re-encrypted in the background; keep the previous key enabled until that finishes.' };
  }

  /** A retired key is no longer needed once every file was re-encrypted after it was replaced. */
  async release(q: Tx, user: string, id: string) {
    await this.authz.assert(q, user, 'TENANT_KEY', 'CHANGE', { scope: 'tenant' });
    const k = await this.key(q, id);
    if (k.status !== 'retired') throw conflict('not_retired', 'Only a retired key can be released');
    const active = await q.one<{ rekeyDoneAt: Date | null }>("SELECT rekey_done_at FROM tenant_key WHERE status = 'active'");
    if (!active?.rekeyDoneAt) throw conflict('rekey_in_progress', 'Files are still being re-encrypted under the active key');
    await q.query("UPDATE tenant_key SET status = 'released' WHERE id = $1", [id]);
    await this.events.record(q, 'tenant.key_released', { keyId: id, keyArn: k.keyArn });
    return { id, status: 'released', note: 'Current versions of every file use the active key. Earlier stored versions (kept for retention) still need this key until they expire.' };
  }

  // ---------- jobs ----------

  /** Hourly: every active customer key still works; a failure is reported once, and so is recovery. */
  async checkAll() {
    if (!this.kms) return { checked: 0 };
    const tenants = await this.db.global((g) => g.query<{ id: string }>("SELECT id FROM tenant WHERE status = 'active' AND move_state IS NULL AND kms_key_arn IS NOT NULL"));
    let checked = 0;
    for (const t of tenants) {
      const k = await this.db.txAs(t.id, null, (q) => q.one<{ id: string; keyArn: string; status: string }>("SELECT id, key_arn, status FROM tenant_key WHERE status IN ('active', 'unavailable') AND managed_by = 'customer'"));
      if (!k) continue;
      checked++;
      const r = await this.kms.check(k.keyArn, t.id);
      await this.db.txAs(t.id, null, async (q) => {
        await q.query('UPDATE tenant_key SET last_check_at = now(), last_error = $2 WHERE id = $1', [k.id, r.ok ? null : r.error]);
        if (r.ok === (k.status === 'active')) return;
        await q.query('UPDATE tenant_key SET status = $2 WHERE id = $1', [k.id, r.ok ? 'active' : 'unavailable']);
        await this.events.record(q, r.ok ? 'tenant.key_restored' : 'tenant.key_unavailable', { keyId: k.id, error: r.error ?? null });
        const root = (await q.one<{ id: string }>('SELECT id FROM org_unit WHERE parent_id IS NULL'))!.id;
        await this.notifications.notify(q, await this.authz.holders(q, 'TENANT_KEY', 'CHANGE', root), r.ok ? 'tenant.key_restored' : 'tenant.key_unavailable', { keyId: k.id, error: r.error ?? null });
      });
    }
    return { checked };
  }

  /** Re-encrypts each tenant's stored files under its active key, a batch at a time. */
  async rekeyAll(batch = 200) {
    const tenants = await this.db.global((g) => g.query<{ id: string }>("SELECT id FROM tenant WHERE status = 'active' AND move_state IS NULL AND kms_key_arn IS NOT NULL"));
    let rekeyed = 0;
    for (const t of tenants) rekeyed += await this.rekey(t.id, batch);
    return { rekeyed };
  }

  async rekey(tenantId: string, batch = 200): Promise<number> {
    const k = await this.db.txAs(tenantId, null, (q) => q.one<{ id: string; keyArn: string; rekeyCursor: Date | null; activatedAt: Date }>("SELECT id, key_arn, rekey_cursor, activated_at FROM tenant_key WHERE status = 'active' AND rekey_done_at IS NULL"));
    if (!k) return 0;
    if (!this.store.rekey) {
      await this.db.txAs(tenantId, null, (q) => q.query('UPDATE tenant_key SET rekey_done_at = now() WHERE id = $1', [k.id]));
      return 0;
    }
    // Only files written before the key became active can be under another key.
    const due = await this.db.txAs(tenantId, null, (q) =>
      q.query<{ storageKey: string; createdAt: Date }>(
        `SELECT storage_key, created_at FROM (${BLOB_TABLES.map((tb) => `SELECT storage_key, created_at FROM ${tb}`).join(' UNION ALL ')}) f
          WHERE created_at < $1 AND ($2::timestamptz IS NULL OR created_at > $2) ORDER BY created_at LIMIT $3`,
        [k.activatedAt, k.rekeyCursor, batch],
      ),
    );
    let done = 0;
    let stopped = false;
    for (const f of due) {
      try {
        await this.store.rekey(f.storageKey, k.keyArn);
        done++;
      } catch (e) {
        // Missing objects (purged by retention) are skipped; anything else stops this run for the tenant.
        if (!/NoSuchKey|NotFound/.test((e as { name?: string }).name ?? '')) {
          this.log.warn(`rekey ${tenantId}: ${(e as Error).message}`);
          stopped = true;
          break;
        }
      }
      await this.db.txAs(tenantId, null, (q) => q.query('UPDATE tenant_key SET rekey_cursor = $2, rekeyed = rekeyed + 1 WHERE id = $1', [k.id, f.createdAt]));
    }
    if (due.length < batch && !stopped) await this.db.txAs(tenantId, null, (q) => q.query('UPDATE tenant_key SET rekey_done_at = now() WHERE id = $1', [k.id]));
    return done;
  }
}
