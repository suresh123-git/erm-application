import type pg from 'pg';
import type { TenantKeyResolver } from './s3.js';

/** Looks up each tenant's KMS key (tenant.kms_key_arn), cached for five minutes. */
export function tenantKeys(pool: pg.Pool): TenantKeyResolver {
  const cache = new Map<string, { arn: string | null; at: number }>();
  return async (tenantId) => {
    const hit = cache.get(tenantId);
    if (hit && Date.now() - hit.at < 300_000) return hit.arn;
    const r = await pool.query<{ kms_key_arn: string | null }>('SELECT kms_key_arn FROM tenant WHERE id = $1', [tenantId]);
    const arn = r.rows[0]?.kms_key_arn ?? null;
    cache.set(tenantId, { arn, at: Date.now() });
    return arn;
  };
}
