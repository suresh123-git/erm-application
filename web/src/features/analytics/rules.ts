import type { DatasetField, FieldType, FilterOp, MeasureFn, QueryDef } from '../../api/models';

/** The API camel-cases result keys (risk_no → riskNo); output names stay snake_case in requests. */
export const camel = (s: string) => s.replace(/_([a-z0-9])/g, (_, c: string) => c.toUpperCase());

/** The name the API gives a measure's output column. */
export const measureName = (m: { fn: MeasureFn; field?: string; as?: string }) => m.as ?? (m.field ? `${m.fn}_${m.field}` : m.fn);

/** Output columns in order: listed columns, or group-by fields then measures. */
export function outputColumns(def: QueryDef): { name: string; field?: string; measure?: QueryDef['measures'][number] }[] {
  if (def.columns.length) return def.columns.map((c) => ({ name: c, field: c }));
  return [...def.groupBy.map((g) => ({ name: g, field: g })), ...def.measures.map((m) => ({ name: measureName(m), measure: m }))];
}

/** Which filter operators make sense for each field type. */
export function opsFor(type: FieldType): FilterOp[] {
  const always: FilterOp[] = ['is_null', 'not_null'];
  if (type === 'number') return ['eq', 'ne', 'gt', 'gte', 'lt', 'lte', ...always];
  if (type === 'boolean') return ['eq', ...always];
  if (type === 'date' || type === 'timestamp') return ['within_days', 'older_than_days', 'gte', 'lte', ...always];
  return ['eq', 'ne', 'in', 'not_in', 'contains', ...always];
}

export const needsValue = (op: FilterOp) => op !== 'is_null' && op !== 'not_null';

/** Turn a typed filter value into what the API expects for the field and operator. */
export function filterValue(type: FieldType, op: FilterOp, raw: string): string | number | boolean | (string | number)[] | undefined {
  if (!needsValue(op)) return undefined;
  if (op === 'within_days' || op === 'older_than_days') return Number(raw);
  if (op === 'in' || op === 'not_in')
    return raw
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
      .map((s) => (type === 'number' ? Number(s) : s));
  if (type === 'number') return Number(raw);
  if (type === 'boolean') return raw === 'true';
  return raw;
}

/** The problems a definition has before it is sent; values are i18n keys under `an.err`. */
export function checkDefinition(def: QueryDef, fields: DatasetField[], mode?: 'rows' | 'summary'): string[] {
  const out: string[] = [];
  const byName = new Map(fields.map((f) => [f.name, f]));
  const summary = mode ? mode === 'summary' : def.groupBy.length > 0 || def.measures.length > 0;
  if (!summary && def.columns.length === 0) out.push('noColumns');
  if (summary && def.measures.length === 0) out.push('noMeasures');
  for (const m of def.measures) {
    if (m.fn !== 'count' && !m.field) out.push('measureField');
    if ((m.fn === 'sum' || m.fn === 'avg') && m.field && byName.get(m.field)?.type !== 'number') out.push('measureNumber');
  }
  const names = outputColumns(def).map((c) => c.name);
  if (new Set(names).size !== names.length) out.push('duplicateMeasure');
  for (const f of def.filters) {
    if (!needsValue(f.op)) continue;
    const v = f.value;
    if (v === undefined || v === '' || (Array.isArray(v) && v.length === 0)) out.push('filterValue');
    else if (typeof v === 'number' && !Number.isFinite(v)) out.push('filterNumber');
  }
  if (def.orderBy.some((o) => !names.includes(o.field))) out.push('orderBy');
  if (!(def.limit >= 1 && def.limit <= 10_000)) out.push('limit');
  return [...new Set(out)];
}

/**
 * CSV a spreadsheet opens safely: every cell quoted, and cells that start like a formula
 * (= + - @, tab or carriage return) prefixed with an apostrophe so they are read as text.
 */
export function toCsv(headers: string[], rows: unknown[][]): string {
  const cell = (v: unknown) => {
    let s = v === null || v === undefined ? '' : v instanceof Date ? v.toISOString() : String(v);
    if (/^[=+\-@\t\r]/.test(s) && !(typeof v === 'number')) s = `'${s}`;
    return `"${s.replace(/"/g, '""')}"`;
  };
  return [headers, ...rows].map((r) => r.map(cell).join(',')).join('\r\n') + '\r\n';
}

export const blankDefinition = (dataset = 'risks'): QueryDef => ({ dataset, columns: [], filters: [], groupBy: [], measures: [], orderBy: [], limit: 1000 });
