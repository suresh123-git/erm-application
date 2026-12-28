import { Inject, Injectable, OnApplicationShutdown } from '@nestjs/common';
import pg from 'pg';
import { z } from 'zod';
import { APP_CONFIG, AppConfig } from '../common/config.js';
import { newId } from '../common/ids.js';
import { Db } from '../database/db.service.js';
import { BLOB_STORE, BlobStore } from '../evidence/storage.js';
import { EXPECTED_MIGRATION } from '../ops/schema.js';

export const drillInput = z.object({
  kind: z.enum(['replica_promotion', 'backup_restore', 'region_failover', 'tenant_restore']),
  environment: z.string().regex(/^[a-z][a-z0-9-]{1,30}$/),
  sourceRegion: z.string().regex(/^[a-z]{2}(-[a-z]+)+-\d$/),
  targetRegion: z.string().regex(/^[a-z]{2}(-[a-z]+)+-\d$/),
  startedAt: z.iso.datetime({ offset: true }),
  finishedAt: z.iso.datetime({ offset: true }),
  rpoSeconds: z.number().int().min(0).nullable(),
  rtoSeconds: z.number().int().min(0),
  checks: z.array(z.object({ name: z.string().min(1).max(100), ok: z.boolean(), detail: z.string().max(2000).optional() })).min(1).max(100),
  notes: z.string().max(4000).optional(),
  // Taken from the sign-in when an operator records the drill; the drill script with the shared key gives it.
  performedBy: z.string().trim().min(2).max(200).optional(),
});

/** Days after which a drill of a kind is overdue. Half-yearly, as Indian regulators expect DR drills. */
const DRILL_EVERY_DAYS = 182;

/**
 * Disaster recovery (ENT-03). The database replicates continuously to Hyderabad (ap-south-2) and
 * evidence files replicate to a bucket there. This service:
 * - writes a canary row in every database each minute, so a promoted replica shows how much was lost;
 * - reports replica health: reachable, in recovery, replay lag, schema version, canary age;
 * - records failover drills with measured RPO and RTO against the targets, and says when one is due.
 */
@Injectable()
export class DrService implements OnApplicationShutdown {
  private replica: pg.Pool | null = null;
  constructor(
    @Inject(APP_CONFIG) private readonly cfg: AppConfig,
    @Inject(BLOB_STORE) private readonly store: BlobStore,
    private readonly db: Db,
  ) {}

  private replicaPool(): pg.Pool | null {
    if (!this.cfg.DATABASE_DR_URL) return null;
    this.replica ??= new pg.Pool({ connectionString: this.cfg.DATABASE_DR_URL, max: 2, connectionTimeoutMillis: 5_000, statement_timeout: 5_000, application_name: 'erm-api:dr-check' });
    return this.replica;
  }

  async onApplicationShutdown() {
    await this.replica?.end();
  }

  /** Every minute, in every database. */
  async canary() {
    const at = new Date();
    await this.db.everywhere((q) => q.query('INSERT INTO dr_canary (id, written_at) VALUES (1, $1) ON CONFLICT (id) DO UPDATE SET written_at = EXCLUDED.written_at', [at]));
    return { writtenAt: at.toISOString() };
  }

  async status() {
    const rpo = this.cfg.DR_RPO_TARGET_SECONDS;
    const pool = this.replicaPool();
    let replica: Record<string, unknown> = { configured: false };
    if (pool) {
      try {
        const r = await pool.query<{ in_recovery: boolean; lag: number | null; version: string | null; canary: Date | null }>(
          `SELECT pg_is_in_recovery() AS in_recovery, extract(epoch FROM now() - pg_last_xact_replay_timestamp())::int AS lag,
                  (SELECT max(version) FROM schema_migrations) AS version, (SELECT written_at FROM dr_canary WHERE id = 1) AS canary`,
        );
        const x = r.rows[0]!;
        const canaryAge = x.canary ? Math.round((Date.now() - new Date(x.canary).getTime()) / 1000) : null;
        const problems = [
          !x.in_recovery && 'the DR database is not a replica (promoted or misconfigured)',
          canaryAge === null && 'no canary row on the replica yet',
          canaryAge !== null && canaryAge > rpo && `the replica is ${canaryAge}s behind, beyond the ${rpo}s RPO target`,
          x.version !== EXPECTED_MIGRATION && `replica schema ${x.version} differs from ${EXPECTED_MIGRATION}`,
        ].filter(Boolean);
        replica = { configured: true, reachable: true, inRecovery: x.in_recovery, replayLagSeconds: x.lag, canaryAgeSeconds: canaryAge, schema: x.version, ok: !problems.length, problems };
      } catch (e) {
        replica = { configured: true, reachable: false, ok: false, problems: [`replica unreachable: ${(e as Error).message.slice(0, 200)}`] };
      }
    }
    return { targets: { rpoSeconds: rpo, rtoSeconds: this.cfg.DR_RTO_TARGET_SECONDS }, replica, files: await this.fileReplication(), drills: await this.drillSummary() };
  }

  /** Replication state of the newest stored file, where the store replicates. */
  private async fileReplication() {
    if (!this.store.replicationStatus) return { checked: false, reason: 'storage does not replicate (development)' };
    const tenants = await this.db.global((g) => g.query<{ id: string }>("SELECT id FROM tenant WHERE status = 'active' AND move_state IS NULL ORDER BY created_at DESC LIMIT 20"));
    for (const t of tenants) {
      const f = await this.db.txAs(t.id, null, (q) => q.one<{ storageKey: string; createdAt: Date }>("SELECT storage_key, created_at FROM document_version WHERE created_at < now() - interval '15 minutes' ORDER BY created_at DESC LIMIT 1"));
      if (!f) continue;
      const status = await this.store.replicationStatus(f.storageKey).catch((e: Error) => `error: ${e.message.slice(0, 100)}`);
      return { checked: true, objectAgeMinutes: Math.round((Date.now() - new Date(f.createdAt).getTime()) / 60_000), status, ok: status === 'COMPLETED' };
    }
    return { checked: false, reason: 'no file older than 15 minutes yet' };
  }

  async recordDrill(input: z.infer<typeof drillInput> & { performedBy: string }) {
    const passed = input.checks.every((c) => c.ok) && input.rtoSeconds <= this.cfg.DR_RTO_TARGET_SECONDS && (input.rpoSeconds === null ? input.kind === 'backup_restore' : input.rpoSeconds <= this.cfg.DR_RPO_TARGET_SECONDS);
    const id = newId();
    await this.db.global((g) =>
      g.query(
        `INSERT INTO dr_drill (id, kind, environment, source_region, target_region, started_at, finished_at, rpo_seconds, rto_seconds, rpo_target_seconds, rto_target_seconds, passed, checks, notes, performed_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)`,
        [id, input.kind, input.environment, input.sourceRegion, input.targetRegion, input.startedAt, input.finishedAt, input.rpoSeconds, input.rtoSeconds, this.cfg.DR_RPO_TARGET_SECONDS, this.cfg.DR_RTO_TARGET_SECONDS, passed, JSON.stringify(input.checks), input.notes ?? null, input.performedBy],
      ),
    );
    return { id, passed };
  }

  drills(limit = 50) {
    return this.db.global((g) => g.query('SELECT * FROM dr_drill ORDER BY started_at DESC LIMIT $1', [limit]));
  }

  private async drillSummary() {
    const rows = await this.db.global((g) => g.query<{ kind: string; last: Date | null; lastPassed: Date | null }>("SELECT kind, max(started_at) AS last, max(started_at) FILTER (WHERE passed) AS last_passed FROM dr_drill GROUP BY kind"));
    return ['replica_promotion', 'backup_restore'].map((kind) => {
      const r = rows.find((x) => x.kind === kind);
      const days = r?.lastPassed ? Math.floor((Date.now() - new Date(r.lastPassed).getTime()) / 86_400_000) : null;
      return { kind, lastRun: r?.last ?? null, lastPassed: r?.lastPassed ?? null, due: days === null || days > DRILL_EVERY_DAYS };
    });
  }
}
