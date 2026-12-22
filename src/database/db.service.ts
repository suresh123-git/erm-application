import { Inject, Injectable, OnApplicationShutdown } from '@nestjs/common';
import pg from 'pg';
import { Context } from '../common/context.js';

export const PG_POOL = Symbol('PG_POOL');
/** Pools of the dedicated databases (ENT-01), by cluster name. The shared pool is PG_POOL. */
export const PG_CLUSTERS = Symbol('PG_CLUSTERS');
export type ClusterPools = Map<string, pg.Pool>;
export const SHARED = 'shared';
/** How long a server trusts its copy of the tenant directory. A move waits longer than this. */
export const DIRECTORY_TTL_MS = 15_000;

interface Home { cluster: string; moving: boolean; at: number }

/** pg reports pool exhaustion as a plain Error; give it a code the problem filter maps to 503. */
function poolError(err: unknown): unknown {
  return /timeout exceeded when trying to connect/i.test((err as Error).message) ? Object.assign(new Error('database connection pool exhausted'), { code: 'POOL_TIMEOUT' }) : err;
}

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
  private readonly homes = new Map<string, Home>();

  constructor(
    @Inject(PG_POOL) private readonly pool: pg.Pool,
    @Inject(PG_CLUSTERS) private readonly clusters: ClusterPools,
  ) {}

  /** A read of the tenant directory in the shared database, outside a transaction. */
  private async directory<R extends pg.QueryResultRow>(sql: string, params: unknown[]): Promise<R[]> {
    try {
      return (await this.pool.query<R>(sql, params)).rows;
    } catch (err) {
      throw poolError(err);
    }
  }

  /** Names of every database this server can reach, the shared one first. */
  clusterNames(): string[] {
    return [SHARED, ...this.clusters.keys()];
  }

  /**
   * Which database holds a tenant, from the directory in the shared database, cached briefly. A tenant
   * being moved gets 503 with Retry-After until the move switches it, so nothing is written mid-copy.
   */
  async home(tenantId: string): Promise<string> {
    let h = this.homes.get(tenantId);
    if (!h || Date.now() - h.at > DIRECTORY_TTL_MS) {
      const r = await this.directory<{ db_cluster: string; move_state: string | null }>('SELECT db_cluster, move_state FROM tenant WHERE id = $1', [tenantId]);
      h = { cluster: r[0]?.db_cluster ?? SHARED, moving: r[0]?.move_state === 'moving', at: Date.now() };
      this.homes.set(tenantId, h);
    }
    if (h.moving) throw Object.assign(new Error('tenant is being moved to another database'), { code: 'TENANT_MOVING' });
    return h.cluster;
  }

  /** Forgets cached homes (tests, and after a move on the server that ran it). */
  forgetHomes(): void {
    this.homes.clear();
  }

  private poolFor(cluster: string): pg.Pool {
    if (cluster === SHARED) return this.pool;
    const p = this.clusters.get(cluster);
    // A tenant in a database this server has no address for must fail loudly, never fall back.
    if (!p) throw Object.assign(new Error(`database cluster "${cluster}" is not configured on this server`), { code: 'CLUSTER_UNKNOWN' });
    return p;
  }

  /** Runs fn in a transaction bound to the authenticated request's tenant and user. */
  tx<T>(fn: (q: Tx) => Promise<T>): Promise<T> {
    const ctx = Context.require();
    return this.txAs(ctx.tenantId, ctx.userId, fn);
  }

  /** Runs fn in a transaction for an explicit tenant (jobs, bootstrap, authentication). */
  async txAs<T>(tenantId: string, userId: string | null, fn: (q: Tx) => Promise<T>): Promise<T> {
    return this.run(this.poolFor(await this.home(tenantId)), tenantId, userId, fn);
  }

  /** Runs fn in the shared database with no tenant set: only cross-tenant tables (tenant, permission) are visible. */
  global<T>(fn: (q: Tx) => Promise<T>): Promise<T> {
    return this.run(this.pool, null, null, fn);
  }

  /** Runs fn with no tenant set in every database, for lookups that must find a tenant by a token. */
  async everywhere<T>(fn: (q: Tx, cluster: string) => Promise<T>): Promise<{ cluster: string; result: T }[]> {
    const out: { cluster: string; result: T }[] = [];
    for (const c of this.clusterNames()) out.push({ cluster: c, result: await this.run(this.poolFor(c), null, null, (q) => fn(q, c)) });
    return out;
  }

  /**
   * Finds a tenant by a token through a SECURITY DEFINER lookup function run in every database. Only
   * an answer from the tenant's home counts: a copy left behind by a move may still hold a token that
   * was revoked in the tenant's new database.
   */
  async lookup<R extends { tenantId: string }>(sql: string, params: unknown[]): Promise<R | undefined> {
    for (const { cluster, result } of await this.everywhere((q) => q.one<R>(sql, params))) {
      if (!result) continue;
      const home = (await this.directory<{ db_cluster: string }>('SELECT db_cluster FROM tenant WHERE id = $1', [result.tenantId]))[0]?.db_cluster ?? SHARED;
      if (home === cluster) return result;
    }
    return undefined;
  }

  /**
   * Platform changes to the tenant row (status, limits): written to the directory and to the copy in
   * the tenant's own database, so both agree on whether the tenant may sign in.
   */
  async updateTenantRow(tenantId: string, sql: string, params: unknown[]): Promise<Record<string, unknown> | undefined> {
    const row = await this.global((g) => g.one(sql, params));
    const home = (await this.directory<{ db_cluster: string }>('SELECT db_cluster FROM tenant WHERE id = $1', [tenantId]))[0]?.db_cluster ?? SHARED;
    if (row && home !== SHARED) await this.run(this.poolFor(home), null, null, (q) => q.query(sql, params));
    return row;
  }

  /** Runs fn with no tenant set in the database that holds the tenant (tenant-row updates, purges). */
  async atHome<T>(tenantId: string, fn: (q: Tx) => Promise<T>): Promise<T> {
    const r = await this.directory<{ db_cluster: string }>('SELECT db_cluster FROM tenant WHERE id = $1', [tenantId]);
    return this.run(this.poolFor(r[0]?.db_cluster ?? SHARED), null, null, fn);
  }

  /**
   * Deadlocks (40P01) and serialization failures (40001) are retried up to twice with jitter:
   * the whole transaction is rolled back, so re-running fn is safe for database work.
   */
  private async run<T>(pool: pg.Pool, tenantId: string | null, userId: string | null, fn: (q: Tx) => Promise<T>): Promise<T> {
    for (let attempt = 1; ; attempt++) {
      try {
        return await this.once(pool, tenantId, userId, fn);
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

  private async once<T>(pool: pg.Pool, tenantId: string | null, userId: string | null, fn: (q: Tx) => Promise<T>): Promise<T> {
    let client: pg.PoolClient;
    try {
      client = await pool.connect();
    } catch (err) {
      throw poolError(err);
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

  /** Readiness of each dedicated database: reachable, and at the schema version this build expects. */
  async clusterHealth(): Promise<{ cluster: string; ok: boolean; version: string | null; error?: string }[]> {
    const out = [];
    for (const [name, p] of this.clusters) {
      try {
        const r = await p.query<{ version: string | null }>('SELECT max(version) AS version FROM schema_migrations');
        out.push({ cluster: name, ok: true, version: r.rows[0]?.version ?? null });
      } catch (e) {
        out.push({ cluster: name, ok: false, version: null, error: (e as Error).message.slice(0, 200) });
      }
    }
    return out;
  }

  /** Last step of shutdown, after the HTTP server has finished in-flight requests. */
  async onApplicationShutdown(): Promise<void> {
    await Promise.all([this.pool.end(), ...[...this.clusters.values()].map((p) => p.end())]);
  }
}
