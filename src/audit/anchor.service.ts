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
    const tenants = await this.db.global((q) => q.query<{ id: string }>("SELECT id FROM tenant WHERE status = 'active'"));
    let written = 0;
    for (const t of tenants) {
      try {
        if (await this.anchorTenant(t.id)) written++;
      } catch (err) {
        this.log.error({ msg: 'anchor failed', tenantId: t.id, err: (err as Error).message });
      }
    }
    return written;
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
