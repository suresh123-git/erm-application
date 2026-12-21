/**
 * Finds breaking changes between two OpenAPI documents, from a client's point of view.
 * Breaking: an operation removed; a parameter removed, newly required, or changed in type;
 * a request body newly required; a request property removed, newly required or changed in type;
 * an enum value removed; a limit tightened (min up, max down, pattern changed).
 * Additions (new operations, optional fields, enum values) and loosened limits are not breaking.
 */
type Schema = {
  type?: string; format?: string; properties?: Record<string, Schema>; required?: string[]; items?: Schema; enum?: unknown[];
  minLength?: number; maxLength?: number; minimum?: number; maximum?: number; minItems?: number; maxItems?: number; pattern?: string;
  anyOf?: Schema[]; oneOf?: Schema[]; $ref?: string; nullable?: boolean;
};
interface Param { name: string; in: string; required?: boolean; schema?: Schema }
interface Operation { parameters?: Param[]; requestBody?: { required?: boolean; content?: Record<string, { schema?: Schema }> } }
export interface OpenApi { info?: { version?: string }; paths: Record<string, Record<string, Operation>>; components?: { schemas?: Record<string, Schema> } }

const METHODS = ['get', 'post', 'put', 'patch', 'delete'];

function deref(doc: OpenApi, s: Schema | undefined): Schema | undefined {
  if (s?.$ref) return doc.components?.schemas?.[s.$ref.split('/').pop()!];
  return s;
}
const typeOf = (s: Schema | undefined) => (s ? (s.anyOf ?? s.oneOf ?? [s]).map((x) => `${x.type ?? 'any'}${x.format ? `:${x.format}` : ''}`).sort().join('|') : 'none');

function compareSchema(a: OpenApi, b: OpenApi, oldS: Schema | undefined, newS: Schema | undefined, at: string, out: string[]) {
  const o = deref(a, oldS);
  const n = deref(b, newS);
  if (!o || !n) return;
  if (typeOf(o) !== typeOf(n)) {
    // Widening to a union that still contains the old type is fine.
    const nTypes = typeOf(n).split('|');
    if (!typeOf(o).split('|').every((t) => nTypes.includes(t))) out.push(`${at}: type changed from ${typeOf(o)} to ${typeOf(n)}`);
    return;
  }
  if (o.enum && n.enum) {
    const removed = o.enum.filter((v) => !n.enum!.includes(v));
    if (removed.length) out.push(`${at}: enum values removed: ${removed.join(', ')}`);
  } else if (!o.enum && n.enum) out.push(`${at}: now restricted to an enum`);
  const up = (k: 'minLength' | 'minimum' | 'minItems') => n[k] !== undefined && (o[k] === undefined || n[k]! > o[k]!);
  const down = (k: 'maxLength' | 'maximum' | 'maxItems') => n[k] !== undefined && (o[k] === undefined || n[k]! < o[k]!);
  for (const k of ['minLength', 'minimum', 'minItems'] as const) if (up(k)) out.push(`${at}: ${k} raised to ${n[k]}`);
  for (const k of ['maxLength', 'maximum', 'maxItems'] as const) if (down(k)) out.push(`${at}: ${k} lowered to ${n[k]}`);
  if (n.pattern && n.pattern !== o.pattern) out.push(`${at}: pattern changed`);
  if (o.properties || n.properties) {
    const op = o.properties ?? {};
    const np = n.properties ?? {};
    const oReq = new Set(o.required ?? []);
    for (const k of Object.keys(op)) {
      if (!(k in np)) out.push(`${at}.${k}: removed`);
      else compareSchema(a, b, op[k], np[k], `${at}.${k}`, out);
    }
    for (const k of n.required ?? []) if (!oReq.has(k)) out.push(`${at}.${k}: now required`);
  }
  if (o.items || n.items) compareSchema(a, b, o.items, n.items, `${at}[]`, out);
}

export function breakingChanges(a: OpenApi, b: OpenApi): string[] {
  const out: string[] = [];
  for (const [path, ops] of Object.entries(a.paths)) {
    for (const m of METHODS) {
      const o = ops[m];
      if (!o) continue;
      const n = b.paths[path]?.[m];
      const id = `${m.toUpperCase()} ${path}`;
      if (!n) {
        out.push(`${id}: removed`);
        continue;
      }
      const key = (p: Param) => `${p.in}:${p.name}`;
      const np = new Map((n.parameters ?? []).map((p) => [key(p), p]));
      const op = new Map((o.parameters ?? []).map((p) => [key(p), p]));
      for (const p of o.parameters ?? []) {
        const q = np.get(key(p));
        if (!q) out.push(`${id}: parameter ${p.name} removed`);
        else {
          if (q.required && !p.required) out.push(`${id}: parameter ${p.name} now required`);
          compareSchema(a, b, p.schema, q.schema, `${id} parameter ${p.name}`, out);
        }
      }
      for (const q of n.parameters ?? []) if (!op.has(key(q)) && q.required) out.push(`${id}: new required parameter ${q.name}`);
      const ob = o.requestBody?.content?.['application/json']?.schema;
      const nb = n.requestBody?.content?.['application/json']?.schema;
      if (n.requestBody?.required && !o.requestBody?.required) out.push(`${id}: request body now required`);
      if (ob && !nb && n.requestBody === undefined) out.push(`${id}: request body removed`);
      compareSchema(a, b, ob, nb, `${id} body`, out);
    }
  }
  return out;
}

export function additions(a: OpenApi, b: OpenApi): string[] {
  const out: string[] = [];
  for (const [path, ops] of Object.entries(b.paths)) for (const m of METHODS) if (ops[m] && !a.paths[path]?.[m]) out.push(`${m.toUpperCase()} ${path}`);
  return out;
}
