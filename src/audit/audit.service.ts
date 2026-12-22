import { Injectable } from '@nestjs/common';
import { Context } from '../common/context.js';
import { newId } from '../common/ids.js';
import type { Tx } from '../database/db.service.js';
import { toEvent } from '../integration/events.js';
import { chainHash, ChangeItem, diff, GENESIS } from './hash-chain.js';

export interface AuditInput {
  objectType: string;
  objectId: string;
  action: 'create' | 'update' | 'delete' | 'transition';
  before?: Record<string, unknown> | null;
  after?: Record<string, unknown> | null;
}

interface LogRow {
  id: string;
  seq: string;
  objectType: string;
  objectId: string;
  action: string;
  actorId: string | null;
  requestId: string | null;
  occurredAt: Date;
  prevHash: string;
  hash: string;
  items: ChangeItem[] | null;
}

export interface VerifyResult {
  ok: boolean;
  checked: number;
  headSeq: string | null;
  headHash: string | null;
  brokenAtSeq?: string;
  reason?: string;
}

const SELECT_LOG = `
  SELECT l.id, l.seq, l.object_type, l.object_id, l.action, l.actor_id, l.request_id, l.occurred_at, l.prev_hash, l.hash,
         (SELECT json_agg(json_build_object('fieldName', i.field_name, 'oldValue', i.old_value, 'newValue', i.new_value)
                          ORDER BY i.field_name)
            FROM change_log_item i WHERE i.tenant_id = l.tenant_id AND i.change_log_id = l.id) AS items
    FROM change_log l`;

@Injectable()
export class AuditService {
  /**
   * Writes a change document in the caller's transaction, so the record and its audit entry
   * commit or roll back together. Entries are chained per tenant under an advisory lock.
   */
  async record(q: Tx, input: AuditInput): Promise<void> {
    const tenantId = q.tenantId;
    if (!tenantId) throw new Error('audit requires a tenant transaction');
    const items = diff(input.before ?? null, input.after ?? null);
    if (input.action === 'update' && items.length === 0) return;

    await q.query('SELECT pg_advisory_xact_lock(hashtextextended($1::text, 7341))', [tenantId]);
    const last = await q.one<{ hash: string }>('SELECT hash FROM change_log ORDER BY seq DESC LIMIT 1');
    const prevHash = last?.hash ?? GENESIS;
    const ctx = Context.get();
    const entry = {
      id: newId(),
      tenantId,
      objectType: input.objectType,
      objectId: input.objectId,
      action: input.action,
      actorId: q.userId,
      requestId: ctx?.requestId ?? null,
      occurredAt: new Date(),
      items,
    };
    const hash = chainHash(prevHash, entry);
    await q.query(
      `INSERT INTO change_log (tenant_id, id, object_type, object_id, action, actor_id, request_id, occurred_at, prev_hash, hash)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
      [tenantId, entry.id, entry.objectType, entry.objectId, entry.action, entry.actorId, entry.requestId, entry.occurredAt, prevHash, hash],
    );
    for (const it of items) {
      await q.query(
        'INSERT INTO change_log_item (tenant_id, change_log_id, field_name, old_value, new_value) VALUES ($1, $2, $3, $4, $5)',
        [tenantId, entry.id, it.fieldName, it.oldValue, it.newValue],
      );
    }
    // Transactional outbox: the event commits or rolls back with the change it describes.
    const ev = toEvent(input.objectType, input.objectId, input.action, items);
    if (ev) {
      await q.query('INSERT INTO event_outbox (tenant_id, id, event_type, object_type, object_id, payload, occurred_at) VALUES ($1, $2, $3, $4, $5, $6, $7)', [
        tenantId, newId(), ev.eventType, input.objectType, input.objectId, ev.payload, entry.occurredAt,
      ]);
    }
  }

  async history(q: Tx, objectType: string, objectId: string) {
    const rows = await q.query<LogRow>(`${SELECT_LOG} WHERE l.object_type = $1 AND l.object_id = $2 ORDER BY l.seq`, [
      objectType,
      objectId,
    ]);
    return rows.map((r) => ({
      id: r.id,
      seq: r.seq,
      action: r.action,
      actorId: r.actorId,
      occurredAt: r.occurredAt,
      requestId: r.requestId,
      items: r.items ?? [],
    }));
  }

  /** Recomputes the tenant's whole chain and checks every stored anchor against it. */
  async verify(q: Tx): Promise<VerifyResult> {
    const tenantId = q.tenantId!;
    let prev = GENESIS;
    let checked = 0;
    let headSeq: string | null = null;
    let after = '0';
    const hashes = new Map<string, string>();
    for (;;) {
      const rows = await q.query<LogRow>(`${SELECT_LOG} WHERE l.seq > $1 ORDER BY l.seq LIMIT 1000`, [after]);
      if (rows.length === 0) break;
      for (const r of rows) {
        const expected = chainHash(prev, {
          id: r.id,
          tenantId,
          objectType: r.objectType,
          objectId: r.objectId,
          action: r.action,
          actorId: r.actorId,
          requestId: r.requestId,
          occurredAt: new Date(r.occurredAt),
          items: r.items ?? [],
        });
        if (r.prevHash !== prev || r.hash !== expected) {
          return { ok: false, checked, headSeq, headHash: prev, brokenAtSeq: r.seq, reason: 'hash_mismatch' };
        }
        prev = r.hash;
        headSeq = r.seq;
        hashes.set(r.seq, r.hash);
        checked++;
      }
      after = rows.at(-1)!.seq;
    }
    const anchors = await q.query<{ headSeq: string; chainHeadHash: string }>(
      'SELECT head_seq, chain_head_hash FROM ledger_anchor ORDER BY anchor_date',
    );
    for (const a of anchors) {
      if (hashes.get(a.headSeq) !== a.chainHeadHash) {
        return { ok: false, checked, headSeq, headHash: prev, brokenAtSeq: a.headSeq, reason: 'anchor_mismatch' };
      }
    }
    return { ok: true, checked, headSeq, headHash: checked ? prev : null };
  }
}
