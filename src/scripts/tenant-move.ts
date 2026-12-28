// Moves a tenant between databases (ENT-01), or removes the copy a move left behind. Run by an operator
// with the schema owner's addresses (the same settings as `npm run db:migrate`):
//   DATABASE_OWNER_URL=... DB_CLUSTERS=acme DATABASE_OWNER_URL__ACME=... \
//     node dist/scripts/tenant-move.js move <tenant-id> acme --by "<your name>"
//   ... node dist/scripts/tenant-move.js evict <tenant-id> shared --by "<your name>"
import pg from 'pg';
import { type OwnerPools, TenantMover } from '../tenancy/mover.js';

const [cmd, tenantId, cluster] = process.argv.slice(2);
const by = process.argv.includes('--by') ? process.argv[process.argv.indexOf('--by') + 1] : undefined;
if (!['move', 'evict'].includes(cmd ?? '') || !tenantId || !cluster || !by) {
  console.error('usage: tenant-move.js move|evict <tenant-id> <database> --by "<operator>"');
  process.exit(2);
}
const shared = process.env.DATABASE_OWNER_URL;
if (!shared) {
  console.error('DATABASE_OWNER_URL is required');
  process.exit(2);
}
const pools: OwnerPools = new Map([['shared', new pg.Pool({ connectionString: shared, max: 4 })]]);
for (const n of (process.env.DB_CLUSTERS ?? '').split(',').map((s) => s.trim()).filter(Boolean)) {
  const url = process.env[`DATABASE_OWNER_URL__${n.toUpperCase().replace(/-/g, '_')}`];
  if (!url) {
    console.error(`DATABASE_OWNER_URL__${n.toUpperCase().replace(/-/g, '_')} is required for database "${n}"`);
    process.exit(2);
  }
  pools.set(n, new pg.Pool({ connectionString: url, max: 4 }));
}
const mover = new TenantMover(pools);
try {
  const result =
    cmd === 'move'
      ? await mover.move({ tenantId, to: cluster, performedBy: by, settleMs: Number(process.env.MOVE_SETTLE_MS ?? 35_000), log: (l) => console.error(l) })
      : await mover.evict(tenantId, cluster);
  console.log(JSON.stringify(result, null, 2));
} catch (e) {
  console.error(`failed: ${(e as Error).message}`);
  process.exitCode = 1;
} finally {
  await Promise.all([...pools.values()].map((p) => p.end()));
}
