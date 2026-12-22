import { randomUUID } from 'node:crypto';
import pg from 'pg';

/** Owner connections to every database, by name; "shared" is the directory. */
export type OwnerPools = Map<string, pg.Pool>;

export interface MoveOptions {
  tenantId: string;
  to: string;
  performedBy: string;
  /** How long to wait after blocking the tenant, so every server's cached directory has expired. */
  settleMs?: number;
  batchSize?: number;
  log?: (line: string) => void;
}

export interface MoveResult {
  moveId: string;
  from: string;
  to: string;
  tables: number;
  rows: number;
  checksums: Record<string, { rows: number; md5: string }>;
  resumed: boolean;
}

interface Table {
  name: string;
  columns: string[];
  identity: string[];
  pk: string[];
  /** Columns of a foreign key to the same table, paired with the columns they reference. */
  selfRefs: { cols: string[]; refs: string[] }[];
}

const ident = (s: string) => `"${s.replace(/"/g, '""')}"`;
// Not a tenant's data: rate buckets stay with the database that counts them.
const SKIP = new Set(['rate_bucket']);

/**
 * Moves one tenant between databases (ENT-01), for example from the shared database to a dedicated
 * one in the same Indian region, or back.
 *
 * 1. The directory marks the tenant "moving": every server answers its requests with 503 and skips it
 *    in jobs once its cached directory expires, so nothing is written while it is copied.
 * 2. Every row is copied in one transaction on the target, from one consistent snapshot of the source,
 *    parents before children; self-referencing tables (org units, categories) are inserted in rounds.
 * 3. Each table is checked: row count and a hash of every row must match. Rows changed by triggers on
 *    the target (current scores) are corrected from the source, then checked again.
 * 4. Only then does the directory point at the target. The copy left in the source is removed later
 *    with {@link evict}, after the move has been checked in use.
 *
 * Re-running after a failure is safe: a partial copy on the target is evicted first, and a copy that
 * was already switched on the target is checked again and the directory finished.
 */
export class TenantMover {
  constructor(private readonly pools: OwnerPools) {}

  private pool(name: string) {
    const p = this.pools.get(name);
    if (!p) throw new Error(`no owner connection for database "${name}"`);
    return p;
  }

  async move(o: MoveOptions): Promise<MoveResult> {
    const log = o.log ?? (() => undefined);
    const dir = this.pool('shared');
    const t = (await dir.query<{ db_cluster: string; move_state: string | null; code: string }>('SELECT db_cluster, move_state, code FROM tenant WHERE id = $1', [o.tenantId])).rows[0];
    if (!t) throw new Error('tenant not found');
    const from = t.db_cluster;
    if (from === o.to) throw new Error(`tenant ${t.code} already lives in "${o.to}"`);
    const src = this.pool(from);
    const dst = this.pool(o.to);
    const [sv, dv, dname] = await Promise.all([
      src.query<{ v: string }>('SELECT max(version) AS v FROM schema_migrations'),
      dst.query<{ v: string }>('SELECT max(version) AS v FROM schema_migrations'),
      dst.query<{ name: string }>('SELECT name FROM cluster_identity'),
    ]);
    if (sv.rows[0]!.v !== dv.rows[0]!.v) throw new Error(`schema versions differ: ${from} at ${sv.rows[0]!.v}, ${o.to} at ${dv.rows[0]!.v}; migrate both first`);
    if (dname.rows[0]!.name !== o.to) throw new Error(`the database configured as "${o.to}" calls itself "${dname.rows[0]!.name}"`);

    const moveId = randomUUID();
    await dir.query("INSERT INTO tenant_move (id, moved_tenant, from_cluster, to_cluster, status, performed_by) VALUES ($1, $2, $3, $4, 'copying', $5)", [moveId, o.tenantId, from, o.to, o.performedBy]);
    await dir.query("UPDATE tenant SET move_state = 'moving', move_target = $2 WHERE id = $1", [o.tenantId, o.to]);
    if (from !== 'shared') await src.query("UPDATE tenant SET move_state = 'moving', move_target = $2 WHERE id = $1", [o.tenantId, o.to]);
    log(`${t.code}: blocked; waiting ${o.settleMs ?? 35_000} ms for every server to see it`);
    await new Promise((r) => setTimeout(r, o.settleMs ?? 35_000));

    try {
      const prior = (await dst.query<{ db_cluster: string }>('SELECT db_cluster FROM tenant WHERE id = $1', [o.tenantId])).rows[0];
      let resumed = false;
      let checksums: MoveResult['checksums'];
      let rows = 0;
      if (prior?.db_cluster === o.to) {
        // A previous run switched the target but not the directory: check it again and finish.
        resumed = true;
        log(`${t.code}: target already switched by an earlier run; checking it again`);
        checksums = await this.compare(src, dst, o.tenantId, await this.tables(dst));
      } else {
        if (prior) {
          log(`${t.code}: removing a partial copy left on ${o.to} by an earlier run`);
          await this.evictOn(dst, o.tenantId);
        }
        ({ checksums, rows } = await this.copy(src, dst, o.tenantId, o.to, o.batchSize ?? 1000, log));
      }
      // The directory, then the copy of the tenant row in the old database, point at the new home.
      const tier = o.to === 'shared' ? 'pooled' : 'dedicated';
      await dir.query('UPDATE tenant SET db_cluster = $2, tier = $3, move_state = NULL, move_target = NULL, updated_at = now() WHERE id = $1', [o.tenantId, o.to, tier]);
      if (from !== 'shared') await src.query('UPDATE tenant SET db_cluster = $2, tier = $3, move_state = NULL, move_target = NULL WHERE id = $1', [o.tenantId, o.to, tier]);
      await dir.query("UPDATE tenant_move SET status = 'switched', switched_at = now(), tables = $2, rows_copied = $3, checksums = $4 WHERE id = $1", [moveId, Object.keys(checksums).length, rows, JSON.stringify(checksums)]);
      log(`${t.code}: now served from ${o.to}`);
      return { moveId, from, to: o.to, tables: Object.keys(checksums).length, rows, checksums, resumed };
    } catch (e) {
      // Nothing on the target was committed (or it was evicted): reopen the tenant where it was.
      await dir.query('UPDATE tenant SET move_state = NULL, move_target = NULL WHERE id = $1', [o.tenantId]);
      if (from !== 'shared') await src.query('UPDATE tenant SET move_state = NULL, move_target = NULL WHERE id = $1', [o.tenantId]).catch(() => undefined);
      await dir.query("UPDATE tenant_move SET status = 'failed', error = $2 WHERE id = $1", [moveId, (e as Error).message.slice(0, 2000)]);
      throw e;
    }
  }

  /** Removes the copy a move left in the old database. Refused there unless the tenant lives elsewhere. */
  async evict(tenantId: string, cluster: string): Promise<unknown> {
    const dir = this.pool('shared');
    const home = (await dir.query<{ db_cluster: string }>('SELECT db_cluster FROM tenant WHERE id = $1', [tenantId])).rows[0]?.db_cluster;
    if (!home) throw new Error('tenant not found');
    if (home === cluster) throw new Error(`tenant lives in "${cluster}"; nothing to evict there`);
    const result = await this.evictOn(this.pool(cluster), tenantId);
    await dir.query("UPDATE tenant_move SET status = 'cleaned', cleaned_at = now() WHERE moved_tenant = $1 AND from_cluster = $2 AND status = 'switched'", [tenantId, cluster]);
    return result;
  }

  private async evictOn(p: pg.Pool, tenantId: string) {
    const c = await p.connect();
    try {
      await c.query('BEGIN');
      const r = await c.query<{ r: unknown }>('SELECT app_evict_tenant($1) AS r', [tenantId]);
      // The tenant row stays in the shared database: it is the directory entry.
      const me = (await c.query<{ name: string }>('SELECT name FROM cluster_identity')).rows[0]!.name;
      if (me !== 'shared') await c.query('DELETE FROM tenant WHERE id = $1', [tenantId]);
      await c.query('COMMIT');
      return r.rows[0]!.r;
    } catch (e) {
      await c.query('ROLLBACK');
      throw e;
    } finally {
      c.release();
    }
  }

  /** Tenant tables in an order where every table comes after the tables it references. */
  private async tables(p: pg.Pool): Promise<Table[]> {
    const cols = await p.query<{ table_name: string; column_name: string; is_identity: string; is_generated: string }>(
      `SELECT c.table_name, c.column_name, c.is_identity, c.is_generated FROM information_schema.columns c
         JOIN information_schema.tables t ON t.table_schema = c.table_schema AND t.table_name = c.table_name AND t.table_type = 'BASE TABLE'
        WHERE c.table_schema = 'public' AND c.table_name IN (SELECT table_name FROM information_schema.columns WHERE table_schema = 'public' AND column_name = 'tenant_id')
        ORDER BY c.table_name, c.ordinal_position`,
    );
    const byName = new Map<string, Table>();
    for (const r of cols.rows) {
      if (SKIP.has(r.table_name)) continue;
      const tb = byName.get(r.table_name) ?? { name: r.table_name, columns: [], identity: [], pk: [], selfRefs: [] };
      if (r.is_generated === 'NEVER') tb.columns.push(r.column_name);
      if (r.is_identity === 'YES') tb.identity.push(r.column_name);
      byName.set(r.table_name, tb);
    }
    const pks = await p.query<{ rel: string; col: string }>(
      `SELECT c.relname AS rel, a.attname AS col FROM pg_index i JOIN pg_class c ON c.oid = i.indrelid JOIN pg_namespace n ON n.oid = c.relnamespace
         JOIN LATERAL unnest(i.indkey) WITH ORDINALITY k(attnum, ord) ON true JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum = k.attnum
        WHERE i.indisprimary AND n.nspname = 'public' ORDER BY c.relname, k.ord`,
    );
    for (const r of pks.rows) byName.get(r.rel)?.pk.push(r.col);
    const fks = await p.query<{ child: string; parent: string; cols: string[]; refs: string[] }>(
      `SELECT c.relname AS child, f.relname AS parent,
              ARRAY(SELECT attname FROM unnest(k.conkey) WITH ORDINALITY u(n, o) JOIN pg_attribute ON attrelid = k.conrelid AND attnum = u.n ORDER BY u.o)::text[] AS cols,
              ARRAY(SELECT attname FROM unnest(k.confkey) WITH ORDINALITY u(n, o) JOIN pg_attribute ON attrelid = k.confrelid AND attnum = u.n ORDER BY u.o)::text[] AS refs
         FROM pg_constraint k JOIN pg_class c ON c.oid = k.conrelid JOIN pg_class f ON f.oid = k.confrelid JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE k.contype = 'f' AND n.nspname = 'public'`,
    );
    const deps = new Map<string, Set<string>>([...byName.keys()].map((k) => [k, new Set<string>()]));
    for (const f of fks.rows) {
      if (!byName.has(f.child)) continue;
      if (f.child === f.parent) byName.get(f.child)!.selfRefs.push({ cols: f.cols, refs: f.refs });
      else if (byName.has(f.parent)) deps.get(f.child)!.add(f.parent);
    }
    const order: Table[] = [];
    const done = new Set<string>();
    while (done.size < byName.size) {
      const ready = [...byName.keys()].filter((n) => !done.has(n) && [...deps.get(n)!].every((d) => done.has(d))).sort();
      if (!ready.length) throw new Error(`foreign keys form a cycle among: ${[...byName.keys()].filter((n) => !done.has(n)).join(', ')}`);
      for (const n of ready) {
        done.add(n);
        order.push(byName.get(n)!);
      }
    }
    return order;
  }

  private async copy(src: pg.Pool, dst: pg.Pool, tenantId: string, to: string, batch: number, log: (l: string) => void) {
    const tables = await this.tables(dst);
    const s = await src.connect();
    const d = await dst.connect();
    let rows = 0;
    try {
      // One snapshot of the source for every table, so the copy is consistent with itself.
      await s.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
      await d.query('BEGIN');
      for (const c of [s, d]) await c.query("SELECT set_config('app.tenant_id', $1, true), set_config('TimeZone', 'UTC', true)", [tenantId]);

      // The tenant row first (every table references it), still pointing at its old home.
      const tenantRow = (await s.query('SELECT row_to_json(t) AS r FROM tenant t WHERE id = $1', [tenantId])).rows[0]!.r;
      const tcols = (await d.query<{ column_name: string }>("SELECT column_name FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'tenant' ORDER BY ordinal_position")).rows.map((r) => r.column_name);
      // Into the shared database the row already exists: it is the directory entry, brought up to date.
      await d.query(
        `INSERT INTO tenant (${tcols.map(ident).join(', ')}) SELECT ${tcols.map(ident).join(', ')} FROM json_populate_record(NULL::tenant, $1)
         ON CONFLICT (id) DO UPDATE SET ${tcols.filter((c) => c !== 'id').map((c) => `${ident(c)} = EXCLUDED.${ident(c)}`).join(', ')}`,
        [tenantRow],
      );
      // A sandbox's production tenant must resolve too: its row is copied as a reference only.
      const parentId = (tenantRow as { parent_tenant_id: string | null }).parent_tenant_id;
      if (parentId) {
        const parent = (await s.query('SELECT row_to_json(t) AS r FROM tenant t WHERE id = $1', [parentId])).rows[0]?.r;
        if (parent) await d.query(`INSERT INTO tenant (${tcols.map(ident).join(', ')}) SELECT ${tcols.map(ident).join(', ')} FROM json_populate_record(NULL::tenant, $1) ON CONFLICT (id) DO NOTHING`, [parent]);
      }
      // Shared catalog rows the tenant's data refers to (frameworks and requirements).
      await this.copyCatalog(s, d);

      for (const tb of tables) {
        const n = await this.copyTable(s, d, tb, tenantId, batch);
        rows += n;
        if (n) log(`  ${tb.name}: ${n}`);
      }
      // Identity sequences on the target must continue after the copied values.
      for (const tb of tables) {
        for (const col of tb.identity) {
          await d.query(
            `SELECT setval(pg_get_serial_sequence($1, $2), greatest((SELECT last_value FROM pg_sequences WHERE schemaname = 'public' AND sequencename = split_part(pg_get_serial_sequence($1, $2), '.', 2)), coalesce((SELECT max(${ident(col)}) FROM ${ident(tb.name)}), 1), 1))`,
            [tb.name, col],
          );
        }
      }
      const checksums = await this.compareOn(s, d, tables, tenantId, true);
      await d.query('UPDATE tenant SET db_cluster = $2, tier = $3, move_state = NULL, move_target = NULL WHERE id = $1', [tenantId, to, to === 'shared' ? 'pooled' : 'dedicated']);
      await d.query('COMMIT');
      await s.query('COMMIT');
      return { checksums, rows };
    } catch (e) {
      await d.query('ROLLBACK').catch(() => undefined);
      await s.query('ROLLBACK').catch(() => undefined);
      throw e;
    } finally {
      s.release();
      d.release();
    }
  }

  private async copyCatalog(s: pg.PoolClient, d: pg.PoolClient) {
    for (const table of ['framework', 'requirement']) {
      const cols = (await d.query<{ column_name: string }>("SELECT column_name FROM information_schema.columns WHERE table_schema = 'public' AND table_name = $1 AND is_generated = 'NEVER' ORDER BY ordinal_position", [table])).rows.map((r) => r.column_name);
      const list = cols.map(ident).join(', ');
      const src = (await s.query(`SELECT coalesce(json_agg(t), '[]') AS r FROM ${table} t`)).rows[0]!.r as unknown[];
      if (!src.length) continue;
      await d.query(`CREATE TEMP TABLE stage_${table} ON COMMIT DROP AS SELECT ${list} FROM json_populate_recordset(NULL::${table}, $1)`, [JSON.stringify(src)]);
      // Frameworks point at the code that supersedes them; requirements at their parent: insert in rounds.
      const ref = table === 'framework' ? { col: 'superseded_by', key: 'code' } : { col: 'parent_id', key: 'id' };
      const key = table === 'framework' ? 'code' : 'id';
      for (let round = 0; round < 100; round++) {
        const r = await d.query(
          `INSERT INTO ${table} (${list}) SELECT ${list} FROM stage_${table} s
            WHERE NOT EXISTS (SELECT 1 FROM ${table} x WHERE x.${key} = s.${key})
              AND (s.${ref.col} IS NULL OR EXISTS (SELECT 1 FROM ${table} p WHERE p.${ref.key} = s.${ref.col}))
           ON CONFLICT DO NOTHING`,
        );
        if (!r.rowCount) break;
      }
    }
  }

  private async copyTable(s: pg.PoolClient, d: pg.PoolClient, tb: Table, tenantId: string, batch: number): Promise<number> {
    const list = tb.columns.map(ident).join(', ');
    const overriding = tb.identity.length ? 'OVERRIDING SYSTEM VALUE' : '';
    const cursor = `c_${tb.name}`;
    // Filtered explicitly, not only by row-level security: an owner that is a superuser bypasses it.
    // DECLARE takes no bind parameters: the id is checked to be a UUID and written as a literal.
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(tenantId)) throw new Error('invalid tenant id');
    await s.query(`DECLARE ${cursor} NO SCROLL CURSOR FOR SELECT row_to_json(t) AS r FROM ${ident(tb.name)} t WHERE t.tenant_id = '${tenantId}'::uuid`);
    let total = 0;
    if (tb.selfRefs.length) await d.query(`CREATE TEMP TABLE ${ident(`stage_${tb.name}`)} ON COMMIT DROP AS SELECT ${list} FROM ${ident(tb.name)} WITH NO DATA`);
    for (;;) {
      const got = await s.query<{ r: unknown }>(`FETCH ${batch} FROM ${cursor}`);
      if (!got.rows.length) break;
      const json = JSON.stringify(got.rows.map((x) => x.r));
      if (tb.selfRefs.length) {
        await d.query(`INSERT INTO ${ident(`stage_${tb.name}`)} (${list}) SELECT ${list} FROM json_populate_recordset(NULL::${ident(tb.name)}, $1)`, [json]);
      } else {
        await d.query(`INSERT INTO ${ident(tb.name)} (${list}) ${overriding} SELECT ${list} FROM json_populate_recordset(NULL::${ident(tb.name)}, $1) ON CONFLICT DO NOTHING`, [json]);
      }
      total += got.rows.length;
    }
    await s.query(`CLOSE ${cursor}`);
    if (tb.selfRefs.length) {
      // Parents before children: each round inserts the rows whose parent is already there.
      const stage = ident(`stage_${tb.name}`);
      const pkMatch = tb.pk.map((c) => `x.${ident(c)} = s.${ident(c)}`).join(' AND ');
      const parentOk = tb.selfRefs
        .map((f) => `(${f.cols.map((c) => `s.${ident(c)} IS NULL`).join(' OR ')} OR EXISTS (SELECT 1 FROM ${ident(tb.name)} p WHERE ${f.refs.map((r, i) => `p.${ident(r)} = s.${ident(f.cols[i]!)}`).join(' AND ')}))`)
        .join(' AND ');
      for (let round = 0; ; round++) {
        const r = await d.query(`INSERT INTO ${ident(tb.name)} (${list}) ${overriding} SELECT ${list} FROM ${stage} s WHERE NOT EXISTS (SELECT 1 FROM ${ident(tb.name)} x WHERE ${pkMatch}) AND ${parentOk}`);
        if (!r.rowCount) break;
        if (round > 200) throw new Error(`${tb.name}: parent references did not resolve`);
      }
    }
    return total;
  }

  private async compare(src: pg.Pool, dst: pg.Pool, tenantId: string, tables: Table[]) {
    const s = await src.connect();
    const d = await dst.connect();
    try {
      for (const c of [s, d]) {
        await c.query('BEGIN');
        await c.query("SELECT set_config('app.tenant_id', $1, true), set_config('TimeZone', 'UTC', true)", [tenantId]);
      }
      const r = await this.compareOn(s, d, tables, tenantId, false);
      for (const c of [s, d]) await c.query('COMMIT');
      return r;
    } finally {
      s.release();
      d.release();
    }
  }

  /** Row count and a hash of every row, per table, on both sides; optionally repairs trigger-written rows. */
  private async compareOn(s: pg.PoolClient, d: pg.PoolClient, tables: Table[], tenantId: string, repair: boolean) {
    const out: MoveResult['checksums'] = {};
    const sum = async (c: pg.PoolClient, tb: Table) => {
      // Only the copied columns: a generated column is recomputed identically and needs no check.
      const list = tb.columns.map(ident).join(', ');
      const r = await c.query<{ n: string; h: string | null }>(
        `SELECT count(*) AS n, md5(string_agg(h, ',' ORDER BY h)) AS h FROM (SELECT md5(row_to_json(x)::text) AS h FROM (SELECT ${list} FROM ${ident(tb.name)} WHERE tenant_id = $1) x) y`,
        [tenantId],
      );
      return { rows: Number(r.rows[0]!.n), md5: r.rows[0]!.h ?? '' };
    };
    for (const tb of tables) {
      const a = await sum(s, tb);
      let b = await sum(d, tb);
      if (a.md5 !== b.md5 && repair && tb.pk.length && a.rows === b.rows) {
        // A trigger on the target rewrote rows as their history was inserted: set them back.
        const set = tb.columns.filter((c) => !tb.pk.includes(c)).map((c) => `${ident(c)} = v.${ident(c)}`).join(', ');
        const rows = (await s.query(`SELECT coalesce(json_agg(t), '[]') AS r FROM ${ident(tb.name)} t WHERE t.tenant_id = $1`, [tenantId])).rows[0]!.r;
        await d.query(`UPDATE ${ident(tb.name)} x SET ${set} FROM json_populate_recordset(NULL::${ident(tb.name)}, $1) v WHERE x.tenant_id = $2 AND ${tb.pk.map((c) => `x.${ident(c)} = v.${ident(c)}`).join(' AND ')}`, [JSON.stringify(rows), tenantId]);
        b = await sum(d, tb);
      }
      if (a.rows !== b.rows || a.md5 !== b.md5) throw new Error(`${tb.name}: copy does not match (source ${a.rows} rows, target ${b.rows})`);
      if (a.rows) out[tb.name] = a;
    }
    return out;
  }
}
