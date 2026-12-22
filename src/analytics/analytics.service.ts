import { Injectable } from '@nestjs/common';
import { z } from 'zod';
import { AuditService } from '../audit/audit.service.js';
import { badRequest, forbidden, notFound, preconditionFailed } from '../common/errors.js';
import { newId } from '../common/ids.js';
import { Tx } from '../database/db.service.js';
import { AuthzService, coversOrg } from '../iam/authz.service.js';
import { DATASETS, fieldsOf, type Dataset, type FieldType } from './datasets.js';

const ident = z.string().regex(/^[a-z][a-z0-9_]{0,39}$/);
const scalar = z.union([z.string().max(500), z.number(), z.boolean()]);
const filter = z.object({
  field: ident,
  op: z.enum(['eq', 'ne', 'in', 'not_in', 'gt', 'gte', 'lt', 'lte', 'contains', 'is_null', 'not_null', 'within_days', 'older_than_days']),
  value: z.union([scalar, z.array(scalar).max(200)]).optional(),
});
export const queryDefinition = z.object({
  dataset: z.enum(Object.keys(DATASETS) as [string, ...string[]]),
  columns: z.array(ident).max(40).default([]),
  filters: z.array(filter).max(30).default([]),
  groupBy: z.array(ident).max(4).default([]),
  measures: z.array(z.object({ fn: z.enum(['count', 'sum', 'avg', 'min', 'max', 'count_distinct']), field: ident.optional(), as: ident.optional() })).max(10).default([]),
  orderBy: z.array(z.object({ field: ident, dir: z.enum(['asc', 'desc']).default('asc') })).max(5).default([]),
  limit: z.number().int().min(1).max(10_000).default(1000),
});
export type QueryDefinition = z.infer<typeof queryDefinition>;
export const reportCreate = z.object({ name: z.string().trim().min(3).max(200), description: z.string().max(2000).optional(), definition: queryDefinition, shared: z.boolean().default(false) });
export const reportUpdate = reportCreate.partial();
export const trendQuery = z.object({
  dataset: z.enum(Object.keys(DATASETS) as [string, ...string[]]),
  measure: z.object({ fn: z.enum(['count', 'sum', 'avg']), field: ident.optional() }).default({ fn: 'count' }),
  groupBy: ident.optional(),
  filters: z.array(filter).max(30).default([]),
  from: z.iso.date(),
  to: z.iso.date(),
});

/** Query rows come back with camelCase keys. */
const camel = (s: string) => s.replace(/_([a-z0-9])/g, (_, c: string) => c.toUpperCase());

const CAST: Record<FieldType, string> = { text: 'text', number: 'numeric', boolean: 'boolean', date: 'date', timestamp: 'timestamptz' };

/**
 * Compiles a definition to SQL over an_object (or an_snapshot). Only field names from the
 * dataset's whitelist become SQL, as fixed expressions; every value is a bound parameter.
 */
export function compile(ds: Dataset, def: Omit<QueryDefinition, 'dataset'>, table: 'an_object' | 'an_snapshot', firstParam: number) {
  const fields = fieldsOf(ds);
  const params: unknown[] = [];
  const p = (v: unknown) => {
    params.push(v);
    return `$${firstParam + params.length - 1}`;
  };
  const expr = (name: string) => {
    const f = fields[name];
    if (!f) throw badRequest('unknown_field', `${name} is not a field of this dataset`);
    if (f.derived) return { sql: ds.derived![name]!.sql, type: f.type };
    return { sql: `(a.attrs->>'${name}')::${CAST[f.type]}`, type: f.type };
  };
  const where: string[] = [];
  for (const f of def.filters) {
    const e = expr(f.field);
    const one = () => {
      if (f.value === undefined || Array.isArray(f.value)) throw badRequest('invalid_filter', `${f.field} ${f.op} needs one value`);
      return p(f.value);
    };
    const many = () => {
      if (!Array.isArray(f.value) || !f.value.length) throw badRequest('invalid_filter', `${f.field} ${f.op} needs a list`);
      return `${p(f.value.map(String))}::${CAST[e.type]}[]`;
    };
    const days = () => {
      if (typeof f.value !== 'number' || f.value < 0 || f.value > 36500) throw badRequest('invalid_filter', `${f.op} needs a number of days`);
      if (!['date', 'timestamp'].includes(e.type)) throw badRequest('invalid_filter', `${f.field} is not a date`);
      return p(f.value);
    };
    switch (f.op) {
      case 'eq': where.push(`${e.sql} = ${one()}::${CAST[e.type]}`); break;
      case 'ne': where.push(`${e.sql} IS DISTINCT FROM ${one()}::${CAST[e.type]}`); break;
      case 'gt': where.push(`${e.sql} > ${one()}::${CAST[e.type]}`); break;
      case 'gte': where.push(`${e.sql} >= ${one()}::${CAST[e.type]}`); break;
      case 'lt': where.push(`${e.sql} < ${one()}::${CAST[e.type]}`); break;
      case 'lte': where.push(`${e.sql} <= ${one()}::${CAST[e.type]}`); break;
      case 'in': where.push(`${e.sql} = ANY(${many()})`); break;
      case 'not_in': where.push(`NOT (${e.sql} = ANY(${many()}))`); break;
      case 'contains':
        if (e.type !== 'text') throw badRequest('invalid_filter', `${f.field} is not text`);
        where.push(`${e.sql} ILIKE '%' || ${one()} || '%'`);
        break;
      case 'is_null': where.push(`${e.sql} IS NULL`); break;
      case 'not_null': where.push(`${e.sql} IS NOT NULL`); break;
      case 'within_days': where.push(`${e.sql} >= now() - make_interval(days => ${days()}::int)`); break;
      case 'older_than_days': where.push(`${e.sql} < now() - make_interval(days => ${days()}::int)`); break;
    }
  }
  const aggregated = def.groupBy.length > 0 || def.measures.length > 0;
  const select: string[] = [];
  const outNames = new Set<string>();
  if (aggregated) {
    if (def.columns.length) throw badRequest('invalid_definition', 'Use groupBy and measures, or columns, not both');
    for (const g of def.groupBy) {
      select.push(`${expr(g).sql} AS "${g}"`);
      outNames.add(g);
    }
    const measures = def.measures.length ? def.measures : [{ fn: 'count' as const }];
    for (const m of measures) {
      const name = m.as ?? (m.field ? `${m.fn}_${m.field}` : m.fn);
      if (outNames.has(name)) throw badRequest('invalid_definition', `Two outputs are both called ${name}`);
      outNames.add(name);
      if (m.fn === 'count' && !m.field) {
        select.push(`count(*)::int AS "${name}"`);
        continue;
      }
      if (!m.field) throw badRequest('invalid_definition', `${m.fn} needs a field`);
      const e = expr(m.field);
      if (['sum', 'avg'].includes(m.fn) && e.type !== 'number') throw badRequest('invalid_definition', `${m.fn} needs a number field`);
      const sql = m.fn === 'count_distinct' ? `count(DISTINCT ${e.sql})::int` : m.fn === 'count' ? `count(${e.sql})::int` : m.fn === 'avg' ? `round(avg(${e.sql}), 4)::float8` : `${m.fn}(${e.sql})${e.type === 'number' ? '::float8' : ''}`;
      select.push(`${sql} AS "${name}"`);
    }
  } else {
    const cols = def.columns.length ? def.columns : Object.keys(ds.fields);
    for (const c of cols) {
      const e = expr(c);
      select.push(`${e.sql}${e.type === 'number' ? '::float8' : ''} AS "${c}"`);
      outNames.add(c);
    }
    select.unshift('a.object_id AS "_id"');
  }
  const order = def.orderBy.map((o) => {
    if (!outNames.has(o.field)) throw badRequest('invalid_definition', `Sort by an output column (${o.field} is not one)`);
    return `"${o.field}" ${o.dir === 'desc' ? 'DESC' : 'ASC'} NULLS LAST`;
  });
  return {
    select: select.join(', '),
    where: where.length ? where.join(' AND ') : 'true',
    groupBy: def.groupBy.length ? `GROUP BY ${def.groupBy.map((_, i) => i + 1).join(', ')}` : '',
    orderBy: order.length ? `ORDER BY ${order.join(', ')}` : aggregated ? (def.groupBy.length ? `ORDER BY ${def.groupBy.map((_, i) => i + 1).join(', ')}` : '') : 'ORDER BY 2',
    params,
    table,
  };
}

@Injectable()
export class AnalyticsService {
  constructor(
    private readonly audit: AuditService,
    private readonly authz: AuthzService,
  ) {}

  private dataset(name: string) {
    const ds = DATASETS[name];
    if (!ds) throw notFound('Dataset');
    return ds;
  }

  catalog(q: Tx, user: string) {
    return Promise.all(
      Object.entries(DATASETS).map(async ([key, ds]) => ({
        key, label: ds.label, available: await this.authz.has(q, user, ds.permission[0], ds.permission[1]),
        fields: Object.entries(fieldsOf(ds)).map(([name, f]) => ({ name, ...f })),
      })),
    );
  }

  // ---------- the store (DWH-01) ----------

  private async refresh(q: Tx, dsName: string, ids: string[] | null) {
    const ds = this.dataset(dsName);
    const rows = await q.query<{ id: string; orgUnitId: string | null; attrs: Record<string, unknown> }>(ds.select, [ids]);
    for (const r of rows) {
      await q.query(
        `INSERT INTO an_object (tenant_id, dataset, object_id, org_unit_id, attrs, refreshed_at) VALUES ($1, $2, $3, $4, $5, now())
         ON CONFLICT (tenant_id, dataset, object_id) DO UPDATE SET org_unit_id = EXCLUDED.org_unit_id, attrs = EXCLUDED.attrs, refreshed_at = now()`,
        [q.tenantId, dsName, r.id, r.orgUnitId, r.attrs],
      );
    }
    // Rows that no longer exist at the source leave the store.
    if (ids) {
      const gone = ids.filter((id) => !rows.some((r) => r.id === id));
      if (gone.length) await q.query('DELETE FROM an_object WHERE dataset = $1 AND object_id = ANY($2)', [dsName, gone]);
    } else {
      await q.query('DELETE FROM an_object WHERE dataset = $1 AND NOT (object_id = ANY($2))', [dsName, rows.map((r) => r.id)]);
    }
    return rows.length;
  }

  /**
   * Reads the change log past the cursor (the domain's own change data capture: every write is
   * recorded there in the same transaction) and refreshes the rows it touched. Runs every few
   * minutes; a nightly full refresh catches values that change without a write, such as scores
   * recomputed by a profile change.
   */
  async sync(q: Tx, batch = 5000) {
    const cur = (await q.one<{ lastSeq: string }>('SELECT last_seq::text FROM an_cursor WHERE tenant_id = $1 FOR UPDATE', [q.tenantId])) ??
      (await q.one<{ lastSeq: string }>('INSERT INTO an_cursor (tenant_id) VALUES ($1) RETURNING last_seq::text', [q.tenantId]))!;
    const changes = await q.query<{ seq: string; objectType: string; objectId: string }>(
      'SELECT c.seq::text AS seq, c.object_type, c.object_id FROM change_log c WHERE c.seq > $1::bigint ORDER BY c.seq LIMIT $2',
      [cur.lastSeq, batch],
    );
    if (!changes.length) return { changes: 0, refreshed: {} as Record<string, number> };
    const refreshed: Record<string, number> = {};
    for (const [name, ds] of Object.entries(DATASETS)) {
      let all = false;
      const ids = new Set<string>();
      for (const [type, how] of Object.entries(ds.sources)) {
        const touched = [...new Set(changes.filter((c) => c.objectType === type).map((c) => c.objectId))];
        if (!touched.length) continue;
        if (how === 'all') all = true;
        else if (how === 'self') touched.forEach((t) => ids.add(t));
        else (await q.query<Record<string, string>>(how, [touched])).forEach((r) => ids.add(Object.values(r)[0]!));
      }
      if (all) refreshed[name] = await this.refresh(q, name, null);
      else if (ids.size) refreshed[name] = await this.refresh(q, name, [...ids]);
    }
    await q.query('UPDATE an_cursor SET last_seq = $2::bigint, updated_at = now() WHERE tenant_id = $1', [q.tenantId, changes[changes.length - 1]!.seq]);
    return { changes: changes.length, refreshed };
  }

  async fullRefresh(q: Tx) {
    const out: Record<string, number> = {};
    for (const name of Object.keys(DATASETS)) out[name] = await this.refresh(q, name, null);
    await q.query('UPDATE an_cursor SET last_full_refresh = now() WHERE tenant_id = $1', [q.tenantId]);
    return out;
  }

  async status(q: Tx) {
    const c = await q.one<{ lastSeq: string; lastFullRefresh: Date | null; updatedAt: Date }>('SELECT last_seq::text, last_full_refresh, updated_at FROM an_cursor WHERE tenant_id = $1', [q.tenantId]);
    const head = (await q.one<{ seq: string | null }>('SELECT max(seq)::text AS seq FROM change_log'))!.seq ?? '0';
    const counts = await q.query('SELECT dataset, count(*)::int AS rows, max(refreshed_at) AS last_refreshed FROM an_object GROUP BY dataset ORDER BY dataset');
    const periods = await q.query('SELECT period::text, count(*)::int AS rows FROM an_snapshot GROUP BY period ORDER BY period DESC LIMIT 36');
    return { cursor: c?.lastSeq ?? '0', head, lag: Number(head) - Number(c?.lastSeq ?? 0), lastFullRefresh: c?.lastFullRefresh ?? null, datasets: counts, snapshots: periods };
  }

  /** Copies the current store into a period (normally a month end). Re-running replaces it. */
  async snapshot(q: Tx, period: string) {
    await q.query('DELETE FROM an_snapshot WHERE period = $1', [period]);
    const r = await q.query('INSERT INTO an_snapshot (tenant_id, period, dataset, object_id, org_unit_id, attrs) SELECT tenant_id, $1, dataset, object_id, org_unit_id, attrs FROM an_object RETURNING 1', [period]);
    return { period, rows: r.length };
  }

  // ---------- the query engine (DWH-02) ----------

  async run(q: Tx, user: string, def: QueryDefinition) {
    const ds = this.dataset(def.dataset);
    await this.authz.assert(q, user, ds.permission[0], ds.permission[1]);
    const c = compile(ds, def, 'an_object', 3);
    const started = Date.now();
    // Rows are limited to the org units where the user holds the dataset's permission.
    const rows = await q.query(
      `SELECT ${c.select} FROM an_object a
        WHERE a.dataset = $1 AND (a.org_unit_id IS NULL OR ${coversOrg(ds.permission[0], ds.permission[1], 'a.org_unit_id', '$2')}) AND ${c.where}
        ${c.groupBy} ${c.orderBy} LIMIT ${def.limit + 1}`,
      [def.dataset, user, ...c.params],
    );
    const truncated = rows.length > def.limit;
    return { dataset: def.dataset, rows: truncated ? rows.slice(0, def.limit) : rows, truncated, ms: Date.now() - started, asOf: (await this.status(q)).datasets.find((d) => (d as { dataset: string }).dataset === def.dataset) ?? null };
  }

  async report(q: Tx, user: string, id: string) {
    const r = await q.one<{ id: string; ownerId: string; shared: boolean; definition: QueryDefinition; version: number; name: string }>(
      'SELECT id, name, description, dataset, definition, owner_id, shared, version, created_at, updated_at FROM report_definition WHERE id = $1',
      [id],
    );
    if (!r || (!r.shared && r.ownerId !== user)) throw notFound('Report');
    return r;
  }

  listReports(q: Tx, user: string) {
    return q.query('SELECT id, name, description, dataset, owner_id, shared, updated_at FROM report_definition WHERE shared OR owner_id = $1 ORDER BY name', [user]);
  }

  /** Saving runs the definition once, so a broken report is refused at save time. */
  async createReport(q: Tx, user: string, input: z.infer<typeof reportCreate>) {
    await this.authz.assert(q, user, 'REPORT', 'DESIGN');
    await this.run(q, user, { ...input.definition, limit: 1 });
    const id = newId();
    await q.query('INSERT INTO report_definition (tenant_id, id, name, description, dataset, definition, owner_id, shared) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)', [
      q.tenantId, id, input.name, input.description ?? null, input.definition.dataset, input.definition, user, input.shared,
    ]);
    await this.audit.record(q, { objectType: 'REPORT_DEFINITION', objectId: id, action: 'create', after: { ...input } });
    return this.report(q, user, id);
  }

  async updateReport(q: Tx, user: string, id: string, version: number, input: z.infer<typeof reportUpdate>) {
    const r = await this.report(q, user, id);
    if (r.ownerId !== user) throw forbidden('Only the owner changes a report');
    if (input.definition) await this.run(q, user, { ...input.definition, limit: 1 });
    const row = await q.one(
      `UPDATE report_definition SET name = coalesce($3, name), description = coalesce($4, description), definition = coalesce($5, definition),
              dataset = coalesce($6, dataset), shared = coalesce($7, shared), version = version + 1, updated_at = now() WHERE id = $1 AND version = $2 RETURNING id`,
      [id, version, input.name ?? null, input.description ?? null, input.definition ?? null, input.definition?.dataset ?? null, input.shared ?? null],
    );
    if (!row) throw preconditionFailed();
    await this.audit.record(q, { objectType: 'REPORT_DEFINITION', objectId: id, action: 'update', before: { name: r.name }, after: { ...input } });
    return this.report(q, user, id);
  }

  async deleteReport(q: Tx, user: string, id: string) {
    const r = await this.report(q, user, id);
    if (r.ownerId !== user) throw forbidden('Only the owner deletes a report');
    await q.query('DELETE FROM report_definition WHERE id = $1', [id]);
    await this.audit.record(q, { objectType: 'REPORT_DEFINITION', objectId: id, action: 'delete', before: { name: r.name } });
  }

  /** Each viewer sees the report's rows limited to their own access, whoever saved it. */
  async runReport(q: Tx, user: string, id: string) {
    const r = await this.report(q, user, id);
    return { report: { id: r.id, name: r.name }, ...(await this.run(q, user, r.definition)) };
  }

  // ---------- trends (DWH-03) ----------

  /**
   * A measure per snapshot period (and per group), with the change from the previous period.
   * Periods with no snapshot are not shown rather than guessed.
   */
  async trend(q: Tx, user: string, t: z.infer<typeof trendQuery>) {
    const ds = this.dataset(t.dataset);
    await this.authz.assert(q, user, ds.permission[0], ds.permission[1]);
    if (t.to < t.from) throw badRequest('invalid_period', 'to must not be before from');
    const def = { columns: [], filters: t.filters, groupBy: t.groupBy ? [t.groupBy] : [], measures: [{ fn: t.measure.fn, field: t.measure.field, as: 'value' }], orderBy: [], limit: 10_000 };
    const c = compile(ds, def, 'an_snapshot', 5);
    const rows = await q.query<Record<string, unknown> & { period: string; value: number }>(
      `SELECT a.period::text AS period, ${c.select} FROM an_snapshot a
        WHERE a.dataset = $1 AND a.period BETWEEN $3 AND $4 AND (a.org_unit_id IS NULL OR ${coversOrg(ds.permission[0], ds.permission[1], 'a.org_unit_id', '$2')}) AND ${c.where}
        GROUP BY 1${t.groupBy ? ', 2' : ''} ORDER BY 1${t.groupBy ? ', 2' : ''}`,
      [t.dataset, user, t.from, t.to, ...c.params],
    );
    const series = new Map<string, { period: string; value: number }[]>();
    for (const r of rows) {
      const key = t.groupBy ? String(r[camel(t.groupBy)] ?? '(none)') : 'all';
      series.set(key, [...(series.get(key) ?? []), { period: r.period, value: Number(r.value ?? 0) }]);
    }
    const periods = [...new Set(rows.map((r) => r.period))].sort();
    return {
      dataset: t.dataset, measure: t.measure, groupBy: t.groupBy ?? null, periods,
      series: [...series.entries()].map(([key, points]) => ({
        key,
        points: periods.map((p, i) => {
          const v = points.find((x) => x.period === p)?.value ?? 0;
          const prev = i ? (points.find((x) => x.period === periods[i - 1])?.value ?? 0) : null;
          return { period: p, value: v, change: prev === null ? null : Math.round((v - prev) * 10000) / 10000, changePct: prev ? Math.round(((v - prev) / prev) * 1000) / 10 : null };
        }),
      })),
    };
  }
}
