// Checks a database brought up for disaster recovery (ENT-03): a promoted replica or a restored copy.
// Prints JSON with each check and the measured RPO, for ops/dr-failover-drill.sh to record.
//   DR_VERIFY_URL=postgres://... node dist/scripts/dr-verify.js --failover-at 2026-12-22T10:00:00Z [--expect promoted]
import pg from 'pg';
import { EXPECTED_MIGRATION } from '../ops/schema.js';

const arg = (name: string) => (process.argv.includes(name) ? process.argv[process.argv.indexOf(name) + 1] : undefined);
const url = process.env.DR_VERIFY_URL;
const failoverAt = arg('--failover-at');
const expect = arg('--expect') ?? 'promoted';
if (!url || !failoverAt || Number.isNaN(Date.parse(failoverAt))) {
  console.error('DR_VERIFY_URL and --failover-at <ISO time> are required');
  process.exit(2);
}

export interface Check { name: string; ok: boolean; detail?: string }

const client = new pg.Client({ connectionString: url, statement_timeout: 300_000 });
await client.connect();
const checks: Check[] = [];
const one = async <T>(sql: string) => (await client.query(sql)).rows[0] as T;
try {
  const r = await one<{ rec: boolean }>('SELECT pg_is_in_recovery() AS rec');
  checks.push({ name: expect === 'promoted' ? 'promoted (accepts writes)' : 'still a replica', ok: expect === 'promoted' ? !r.rec : r.rec });
  const v = await one<{ v: string }>('SELECT max(version) AS v FROM schema_migrations');
  checks.push({ name: 'schema version', ok: v.v === EXPECTED_MIGRATION, detail: `${v.v} (this build expects ${EXPECTED_MIGRATION})` });
  const id = await one<{ name: string }>('SELECT name FROM cluster_identity');
  checks.push({ name: 'database identity', ok: !!id?.name, detail: id?.name });
  // Same audit-chain check as the restore drill: every entry follows the one before it.
  const broken = await one<{ n: string }>(
    `SELECT count(*) AS n FROM (SELECT prev_hash, lag(hash) OVER (PARTITION BY tenant_id ORDER BY seq) AS expected, row_number() OVER (PARTITION BY tenant_id ORDER BY seq) AS rn FROM change_log) x WHERE rn > 1 AND prev_hash <> expected`,
  );
  checks.push({ name: 'audit chain intact', ok: Number(broken.n) === 0, detail: `${broken.n} broken links` });
  const rls = await one<{ missing: string }>(
    `SELECT count(*) AS missing FROM information_schema.columns c JOIN pg_class k ON k.relname = c.table_name JOIN pg_namespace n ON n.oid = k.relnamespace AND n.nspname = 'public'
      WHERE c.table_schema = 'public' AND c.column_name = 'tenant_id' AND k.relkind = 'r' AND c.table_name <> 'rate_bucket' AND NOT (k.relrowsecurity AND k.relforcerowsecurity)`,
  );
  checks.push({ name: 'row-level security forced on every tenant table', ok: Number(rls.missing) === 0, detail: `${rls.missing} without` });
  const tenants = await one<{ n: string }>("SELECT count(*) AS n FROM tenant WHERE status = 'active'");
  checks.push({ name: 'tenants present', ok: Number(tenants.n) > 0, detail: `${tenants.n} active` });
  const canary = await one<{ at: Date | null }>('SELECT written_at AS at FROM dr_canary WHERE id = 1');
  const rpoSeconds = canary?.at ? Math.max(0, Math.round((Date.parse(failoverAt) - new Date(canary.at).getTime()) / 1000)) : null;
  checks.push({ name: 'canary present', ok: rpoSeconds !== null, detail: canary?.at ? new Date(canary.at).toISOString() : 'none' });
  console.log(JSON.stringify({ ok: checks.every((c) => c.ok), rpoSeconds, canaryAt: canary?.at ?? null, checks }, null, 2));
  if (!checks.every((c) => c.ok)) process.exitCode = 1;
} finally {
  await client.end();
}
