import { createHash } from 'node:crypto';
import { canonicalJson } from '../common/canonical.js';

export const GENESIS = 'GENESIS';

export interface ChangeItem {
  fieldName: string;
  oldValue: string | null;
  newValue: string | null;
}

export interface ChainEntry {
  id: string;
  tenantId: string;
  objectType: string;
  objectId: string;
  action: string;
  actorId: string | null;
  requestId: string | null;
  occurredAt: Date;
  items: ChangeItem[];
}

/** hash = sha256(prevHash + "\n" + canonical JSON of the entry). Any edit to any earlier row breaks every later hash. */
export function chainHash(prevHash: string, e: ChainEntry): string {
  const items = [...e.items].sort((a, b) => a.fieldName.localeCompare(b.fieldName));
  const payload = canonicalJson({ ...e, occurredAt: e.occurredAt.toISOString(), items });
  return createHash('sha256').update(`${prevHash}\n${payload}`).digest('hex');
}

const IGNORED = new Set(['version', 'createdAt', 'createdBy', 'updatedAt', 'updatedBy', 'tenantId']);

const asText = (v: unknown): string | null => {
  if (v === undefined || v === null) return null;
  if (typeof v === 'string') return v;
  if (v instanceof Date) return v.toISOString();
  return canonicalJson(v);
};

/** Field-level differences between two versions of a record, like SAP CDPOS items. */
export function diff(before: Record<string, unknown> | null, after: Record<string, unknown> | null): ChangeItem[] {
  const keys = new Set([...Object.keys(before ?? {}), ...Object.keys(after ?? {})]);
  const items: ChangeItem[] = [];
  for (const k of keys) {
    if (IGNORED.has(k)) continue;
    const o = asText(before?.[k]);
    const n = asText(after?.[k]);
    if (o !== n) items.push({ fieldName: k, oldValue: o, newValue: n });
  }
  return items.sort((a, b) => a.fieldName.localeCompare(b.fieldName));
}
