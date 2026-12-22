# Runbook: backup and restore

## Targets (proposed, confirm with the business)

| Target | Value | How |
|---|---|---|
| RPO (data loss) | 15 minutes | Managed PostgreSQL with continuous WAL archiving and point-in-time recovery |
| RTO (time to restore) | 4 hours | Restore to a new instance, run checks, repoint the API |
| Backup retention | 35 days point-in-time; monthly logical dumps kept 1 year | Provider snapshots plus `pg_dump` |

## Restore procedure
1. **Freeze writes.** Scale the API to zero, or put it into maintenance at the load balancer.
2. **Restore.**
   - Point-in-time: restore the managed instance to the chosen time as a new instance.
   - Logical: create roles first (`erm_app`), then run `pg_restore` without `--no-owner` or `--no-acl`, so ownership, grants and RLS come back exactly.
3. **Verify** with the same checks as the drill:
   - Row counts against the last known counts.
   - Audit chain links per tenant, then `POST /v1/audit/verify` for each tenant. It compares the chain head with the external daily anchors.
   - The same forced-RLS tables as before.
   - `erm_app` still unable to delete from append-only tables.
4. **Repoint.** Update `DATABASE_URL`, start the API, check `/health`, and run a smoke test (sign in, list risks).
5. **Record.** Write down the incident, the restore time and the data-loss window. If customers lost data, follow the breach runbook.

## Drill
`ops/backup-drill.sh` dumps a database, restores it into a scratch database, verifies it and writes a report to `ops/drills/`. Run it quarterly against a production-sized copy.

**Latest drill (21 Dec 2026, local, 2.2 million rows, 797 MB database):**

| Check | Result |
|---|---|
| Dump | 3.9 s |
| Restore | 14.1 s |
| Row counts | Matched |
| Audit chain breaks | 0 |
| Forced RLS on tables | 68 of 68 |
| API role rights | Restored |

The report is in `ops/drills/`.

**Still to do (SEC-03):**
- Run the drill against the production backup provider, with point-in-time recovery.
- Time the whole RTO end to end, including DNS and repointing.

## Production drill on RDS (SEC-03)
`ENV=staging ops/rds-restore-drill.sh` restores the live database to a point in time as a new instance, without touching the source. It checks the audit chain, forced RLS, the API role's rights and recent anchors against S3 Object Lock, records RTO and RPO evidence in `ops/drills/`, then deletes the copy. Run it at least half-yearly in production (RBI 2026 Ch V-Y).
