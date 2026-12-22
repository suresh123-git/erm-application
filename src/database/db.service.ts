import { Inject, Injectable, OnApplicationShutdown } from '@nestjs/common';
import pg from 'pg';
import { Context } from '../common/context.js';

export const PG_POOL = Symbol('PG_POOL');

// Keep DATE columns as 'YYYY-MM-DD' strings instead of shifting them through local time.
pg.types.setTypeParser(1082, (v: string) => v);

const toCamel = (s: string) => s.replace(/_([a-z0-9])/g, (_, c: string) => c.toUpperCase());
function camelRow<T>(row: Record<string, unknown>): T {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(row)) out[toCamel(k)] = v;
  return out as T;
}

/** A transaction handle. Rows come back with camelCase keys. */
export interface Tx {
  query<R = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<R[]>;
  one<R = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<R | undefined>;
  /** Rows exactly as PostgreSQL returns them (snake_case keys), for exports. */
  queryRaw(sql: string, params?: unknown[]): Promise<Record<string, unknown>[]>;
  readonly tenantId: string | null;
  readonly userId: string | null;
  /** Binds this same transaction to a tenant (used once, when a new tenant is bootstrapped). */
  bindTenant(tenantId: string): Promise<Tx>;
}

class ClientTx implements Tx {
  constructor(
    private readonly client: pg.PoolClient,
    readonly tenantId: string | null,
    readonly userId: string | null,
  ) {}
  async query<R>(sql: string, params: unknown[] = []): Promise<R[]> {
    const res = await this.client.query(sql, params);
    return res.rows.map((r) => camelRow<R>(r));
  }
  async one<R>(sql: string, params: unknown[] = []): Promise<R | undefined> {
    return (await this.query<R>(sql, params))[0];
  }
  async queryRaw(sql: string, params: unknown[] = []): Promise<Record<string, unknown>[]> {
    return (await this.client.query(sql, params)).rows;
  }
  async bindTenant(tenantId: string): Promise<Tx> {
    await this.client.query("SELECT set_config('app.tenant_id', $1, true)", [tenantId]);
    return new ClientTx(this.client, tenantId, this.userId);
  }
}

/**
 * All data access goes through here. Every tenant transaction sets app.tenant_id first,
 * so PostgreSQL row-level security scopes every statement, even one missing a WHERE clause.
 */
@Injectable()
export class Db implements OnApplicationShutdown {
  constructor(@Inject(PG_POOL) private readonly pool: pg.Pool) {}

  /** Runs fn in a transaction bound to the authenticated request's tenant and user. */
  tx<T>(fn: (q: Tx) => Promise<T>): Promise<T> {
    const ctx = Context.require();
    return this.txAs(ctx.tenantId, ctx.userId, fn);
  }

  /** Runs fn in a transaction for an explicit tenant (jobs, bootstrap, authentication). */
  async txAs<T>(tenantId: string, userId: string | null, fn: (q: Tx) => Promise<T>): Promise<T> {
    return this.run(tenantId, userId, fn);
  }

  /** Runs fn with no tenant set: only cross-tenant tables (tenant, permission) are visible. */
  global<T>(fn: (q: Tx) => Promise<T>): Promise<T> {
    return this.run(null, null, fn);
  }

  /**
   * Deadlocks (40P01) and serialization failures (40001) are retried up to twice with jitter:
   * the whole transaction is rolled back, so re-running fn is safe for database work.
   */
  private async run<T>(tenantId: string | null, userId: string | null, fn: (q: Tx) => Promise<T>): Promise<T> {
    for (let attempt = 1; ; attempt++) {
      try {
        return await this.once(tenantId, userId, fn);
      } catch (err) {
        const code = (err as { code?: string }).code;
        if ((code === '40P01' || code === '40001') && attempt < 3) {
          this.onRetry?.();
          await new Promise((r) => setTimeout(r, 20 * attempt + Math.random() * 30));
          continue;
        }
        throw err;
      }
    }
  }

  /** Set by the ops module to count retries without a dependency cycle. */
  onRetry?: () => void;

  private async once<T>(tenantId: string | null, userId: string | null, fn: (q: Tx) => Promise<T>): Promise<T> {
    let client: pg.PoolClient;
    try {
      client = await this.pool.connect();
    } catch (err) {
      // pg reports pool exhaustion as a plain Error; give it a code the problem filter maps to 503.
      if (/timeout exceeded when trying to connect/i.test((err as Error).message)) throw Object.assign(new Error('database connection pool exhausted'), { code: 'POOL_TIMEOUT' });
      throw err;
    }
    try {
      await client.query('BEGIN');
      // The session clock follows the tenant's time zone, so current_date, date_trunc and "overdue"
      // mean the tenant's local day everywhere in SQL. Cross-tenant work runs in UTC.
      await client.query(
        `SELECT set_config('app.tenant_id', $1, true), set_config('app.user_id', $2, true),
                set_config('TimeZone', coalesce((SELECT time_zone FROM tenant WHERE id = nullif($1, '')::uuid), 'UTC'), true)`,
        [tenantId ?? '', userId ?? ''],
      );
      const result = await fn(new ClientTx(client, tenantId, userId));
      await client.query('COMMIT');
      return result;
    } catch (err) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }

  async ping(): Promise<boolean> {
    const r = await this.pool.query('SELECT 1 AS ok');
    return r.rows[0]?.ok === 1;
  }

  /** Last step of shutdown, after the HTTP server has finished in-flight requests. */
  async onApplicationShutdown(): Promise<void> {
    await this.pool.end();
  }
}
