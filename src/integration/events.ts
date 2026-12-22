import type { ChangeItem } from '../audit/hash-chain.js';

/** Object types whose changes are published as events. Internal plumbing (sessions, seeds, rules) stays private. */
export const PUBLIC_OBJECTS = new Set([
  'RISK', 'RISK_ASSESSMENT', 'RISK_TREATMENT', 'ACTION_PLAN', 'INDICATOR',
  'CONTROL', 'CONTROL_TEST', 'ISSUE', 'INCIDENT', 'BOARD_PACK', 'DOCUMENT',
]);

/** Every event type a subscriber can ask for, for validation and documentation. */
export const EVENT_TYPES = [...PUBLIC_OBJECTS].flatMap((o) => ['created', 'updated', 'status_changed', 'deleted'].map((a) => `${o.toLowerCase()}.${a}`));

export interface OutboxEvent {
  eventType: string;
  payload: { objectType: string; objectId: string; action: string; changedFields: string[]; status?: string | null; previousStatus?: string | null };
}

/**
 * Turns an audit record into a thin public event: ids, type and changed field names, never field values
 * (apart from status), so a webhook can't leak data the receiver couldn't read through the API.
 */
export function toEvent(objectType: string, objectId: string, action: string, items: ChangeItem[]): OutboxEvent | null {
  if (!PUBLIC_OBJECTS.has(objectType)) return null;
  const status = items.find((i) => i.fieldName === 'status');
  const verb = action === 'create' ? 'created' : action === 'delete' ? 'deleted' : action === 'transition' || status ? 'status_changed' : 'updated';
  return {
    eventType: `${objectType.toLowerCase()}.${verb}`,
    payload: {
      objectType, objectId, action,
      changedFields: items.map((i) => i.fieldName).slice(0, 50),
      ...(status && verb === 'status_changed' ? { status: status.newValue, previousStatus: status.oldValue } : {}),
    },
  };
}

/** Subscription filters: exact type, '<object>.*' or '*'. */
export function matches(filters: string[], eventType: string): boolean {
  return filters.some((f) => f === '*' || f === eventType || (f.endsWith('.*') && eventType.startsWith(f.slice(0, -1))));
}
