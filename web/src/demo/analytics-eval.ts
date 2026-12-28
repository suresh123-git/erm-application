import type { QueryDef, QueryFilter, QueryResult } from '../api/models';
import { camel, measureName } from '../features/analytics/rules';

/**
 * The preview has no reporting store, so the report designer runs here, over a copy of each
 * dataset taken when the preview was built. It follows the API's rules closely enough to explore;
 * the live service is the reference.
 */
type Row = Record<string, unknown>;

const day = 864e5;
function matches(row: Row, f: QueryFilter, now: number) {
  const v = row[camel(f.field)];
  const x = f.value;
  switch (f.op) {
    case 'is_null':
      return v === null || v === undefined || v === '';
    case 'not_null':
      return !(v === null || v === undefined || v === '');
    case 'eq':
      return String(v) === String(x);
    case 'ne':
      return String(v) !== String(x);
    case 'in':
      return Array.isArray(x) && x.map(String).includes(String(v));
    case 'not_in':
      return Array.isArray(x) && !x.map(String).includes(String(v));
    case 'contains':
      return String(v ?? '')
        .toLowerCase()
        .includes(String(x).toLowerCase());
    case 'within_days':
      return v != null && Date.parse(String(v)) >= now - Number(x) * day;
    case 'older_than_days':
      return v != null && Date.parse(String(v)) < now - Number(x) * day;
    default: {
      if (v === null || v === undefined) return false;
      const [a, b] = typeof v === 'number' ? [v, Number(x)] : [String(v), String(x)];
      return f.op === 'gt' ? a > b : f.op === 'gte' ? a >= b : f.op === 'lt' ? a < b : a <= b;
    }
  }
}

export function evaluate(def: QueryDef, source: QueryResult, now = Date.now()): QueryResult {
  const t0 = performance.now();
  const rows = source.rows.filter((r) => def.filters.every((f) => matches(r, f, now)));
  let out: Row[];
  if (def.columns.length) out = rows.map((r) => Object.fromEntries(def.columns.map((c) => [camel(c), r[camel(c)] ?? null])));
  else {
    const groups = new Map<string, Row[]>();
    for (const r of rows) {
      const k = JSON.stringify(def.groupBy.map((g) => r[camel(g)] ?? null));
      groups.set(k, [...(groups.get(k) ?? []), r]);
    }
    if (!def.groupBy.length && !groups.size) groups.set('[]', []);
    out = [...groups.entries()].map(([k, rs]) => {
      const keys = JSON.parse(k) as unknown[];
      const o: Row = Object.fromEntries(def.groupBy.map((g, i) => [camel(g), keys[i]]));
      for (const m of def.measures) {
        const vals = m.field ? rs.map((r) => r[camel(m.field!)]).filter((v) => v !== null && v !== undefined) : rs;
        const nums = vals.map(Number).filter(Number.isFinite);
        o[camel(measureName(m))] =
          m.fn === 'count'
            ? vals.length
            : m.fn === 'count_distinct'
              ? new Set(vals.map(String)).size
              : m.fn === 'sum'
                ? nums.reduce((a, b) => a + b, 0)
                : m.fn === 'avg'
                  ? nums.length
                    ? nums.reduce((a, b) => a + b, 0) / nums.length
                    : null
                  : m.fn === 'min'
                    ? (vals.sort()[0] ?? null)
                    : (vals.sort().at(-1) ?? null);
      }
      return o;
    });
  }
  const order = def.orderBy.length ? def.orderBy : def.groupBy.map((g) => ({ field: g, dir: 'asc' as const }));
  out.sort((a, b) => {
    for (const o of order) {
      const [x, y] = [a[camel(o.field)], b[camel(o.field)]];
      if (x === y) continue;
      const c = x === null || x === undefined ? 1 : y === null || y === undefined ? -1 : (x as number) < (y as number) ? -1 : 1;
      return o.dir === 'desc' ? -c : c;
    }
    return 0;
  });
  return { dataset: def.dataset, rows: out.slice(0, def.limit), truncated: out.length > def.limit, ms: Math.round(performance.now() - t0), asOf: source.asOf };
}
