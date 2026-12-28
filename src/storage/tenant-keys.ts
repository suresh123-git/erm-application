import type { Db } from '../database/db.service.js';
import type { TenantKeyResolver } from './s3.js';

/**
 * Looks up the key each tenant's new files are encrypted with (tenant.kms_key_arn), cached for five
 * minutes. Read from the tenant's own database, where key changes are made (ENT-02).
 */
export function tenantKeys(db: Db): TenantKeyResolver {
  const cache = new Map<string, { arn: string | null; at: number }>();
  return async (tenantId) => {
    const hit = cache.get(tenantId);
    if (hit && Date.now() - hit.at < 300_000) return hit.arn;
    const r = await db.txAs(tenantId, null, (q) => q.one<{ kmsKeyArn: string | null }>('SELECT kms_key_arn FROM tenant WHERE id = $1', [tenantId]));
    const arn = r?.kmsKeyArn ?? null;
    cache.set(tenantId, { arn, at: Date.now() });
    return arn;
  };
}
