import { Inject, Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { JobRunner } from '../ops/jobs.js';
import { Db } from '../database/db.service.js';
import { ANCHOR_STORE, AnchorStore } from './anchor.store.js';
import { AuditService } from './audit.service.js';
import { SecurityEventService } from './security-event.service.js';

@Injectable()
export class AnchorService {
  @Inject(JobRunner) private readonly jobs!: JobRunner;
  private readonly log = new Logger(AnchorService.name);
  constructor(
    private readonly db: Db,
    @Inject(ANCHOR_STORE) private readonly store: AnchorStore,
    private readonly audit: AuditService,
    private readonly events: SecurityEventService,
  ) {}

  /** Scheduled entry point: runs on one server per slot (JobRunner). */
  @Cron(process.env.ANCHOR_CRON ?? '15 0 * * *', { name: 'audit-anchor' })
  cron_anchorAllTenants() {
    return this.jobs.run('audit-anchor', () => this.anchorAllTenants(), { leaseSeconds: 900 });
  }

  async anchorAllTenants(): Promise<number> {
    const tenants = await this.db.global((q) => q.query<{ id: string }>("SELECT id FROM tenant WHERE status = 'active' AND move_state IS NULL"));
    let written = 0;
    for (const t of tenants) {
      try {
        if (await this.anchorTenant(t.id)) written++;
        await this.verifyAnchors(t.id, 7);
      } catch (err) {
        this.log.error({ msg: 'anchor failed', tenantId: t.id, err: (err as Error).message });
      }
    }
    return written;
  }

  /**
   * Compares recent anchors in the database with their copies in the write-once store (AUD-02), and
   * with the chain itself. Someone who rewrites the audit chain and the anchor table still cannot
   * change the stored copies, so the mismatch shows here.
   */
  async verifyAnchors(tenantId: string, limit = 30) {
    const rows = await this.db.txAs(tenantId, null, (q) =>
      q.query<{ anchorDate: string; headSeq: string; chainHeadHash: string; chainHash: string | null }>(
        `SELECT a.anchor_date::text AS anchor_date, a.head_seq::text AS head_seq, a.chain_head_hash,
                (SELECT l.hash FROM change_log l WHERE l.seq = a.head_seq) AS chain_hash
           FROM ledger_anchor a ORDER BY a.anchor_date DESC LIMIT $1`,
        [limit],
      ),
    );
    const results: { anchorDate: string; result: 'match' | 'mismatch' | 'missing'; reason?: string }[] = [];
    for (const r of rows) {
      const stored = await this.store.read(tenantId, r.anchorDate);
      let result: 'match' | 'mismatch' | 'missing' = 'match';
      let reason: string | undefined;
      if (!stored) [result, reason] = ['missing', 'no copy in the write-once store'];
      else if (stored.chainHeadHash !== r.chainHeadHash || String(stored.headSeq) !== r.headSeq) [result, reason] = ['mismatch', 'database anchor differs from the stored copy'];
      else if (r.chainHash !== stored.chainHeadHash) [result, reason] = ['mismatch', 'audit chain at the anchored sequence differs from the stored copy'];
      results.push({ anchorDate: r.anchorDate, result, reason });
      await this.db.txAs(tenantId, null, async (q) => {
        await q.query('INSERT INTO ledger_anchor_check (tenant_id, anchor_date, result, reason) VALUES ($1, $2, $3, $4)', [tenantId, r.anchorDate, result, reason ?? null]);
        if (result !== 'match') await this.events.record(q, 'audit.chain_broken', { source: 'anchor_verify', anchorDate: r.anchorDate, result, reason });
      });
      if (result !== 'match') this.log.error({ msg: 'AUDIT ANCHOR MISMATCH', alert: 'audit_chain_broken', tenantId, anchorDate: r.anchorDate, result, reason });
    }
    return { checked: results.length, ok: results.every((r) => r.result === 'match'), results };
  }

  /**
   * Verifies the tenant's whole chain, then anchors today's head. A broken chain is never anchored:
   * it raises a security event and an error log line for alerting instead.
   */
  async anchorTenant(tenantId: string, today = new Date().toISOString().slice(0, 10)): Promise<boolean> {
    const check = await this.db.txAs(tenantId, null, async (q) => {
      const result = await this.audit.verify(q);
      if (!result.ok) await this.events.record(q, 'audit.chain_broken', { ...result, source: 'scheduled' });
      return result;
    });
    if (!check.ok) {
      this.log.error({ msg: 'AUDIT CHAIN BROKEN', alert: 'audit_chain_broken', tenantId, brokenAtSeq: check.brokenAtSeq, reason: check.reason });
      return false;
    }
    return this.db.txAs(tenantId, null, async (q) => {
      const head = await q.one<{ seq: string; hash: string }>('SELECT seq, hash FROM change_log ORDER BY seq DESC LIMIT 1');
      if (!head) return false;
      const exists = await q.one('SELECT 1 FROM ledger_anchor WHERE anchor_date = $1', [today]);
      if (exists) return false;
      const key = await this.store.write({
        tenantId,
        anchorDate: today,
        headSeq: head.seq,
        chainHeadHash: head.hash,
        createdAt: new Date().toISOString(),
      });
      await q.query(
        'INSERT INTO ledger_anchor (tenant_id, anchor_date, head_seq, chain_head_hash, storage_key) VALUES ($1, $2, $3, $4, $5)',
        [tenantId, today, head.seq, head.hash, key],
      );
      return true;
    });
  }
}
