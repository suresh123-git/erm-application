# Business continuity and disaster recovery policy

> **Draft for adoption.** Prepared from how the platform and its infrastructure actually work, so each statement can be evidenced. Your security and compliance owners adapt the roles and frequencies, then the Board or its delegate approves it. The policy only takes effect once approved.

| | |
|---|---|
| Owner | Engineering lead |
| Approved by | _(Board / ITSC, date)_ |
| Review | At least yearly, and after a major incident or change |
| Maps to | ISO 27001 A.5.29-5.30, A.8.13-8.14; SOC 2 A1; RBI 2026 Ch V-Y |
## Policy
1. **Recovery objectives** for the platform:

   | Objective | Target |
   |---|---|
   | RTO | 4 hours |
   | RPO | 15 minutes |
   | RPO, evidence and anchors | near zero (cross-region replication) |

2. **Backups:**
   - The database has continuous backup with 35 days of point-in-time recovery.
   - Evidence and anchors are versioned and replicated to `ap-south-2`.
3. **Restore drills:**
   - A restore drill is run at least half-yearly, and after major database changes (`ops/rds-restore-drill.sh`).
   - Each drill records RTO and RPO evidence and checks the audit chain, row-level security and anchors.
4. **Resilience:**
   - The service runs across three availability zones.
   - Losing one zone must not stop it.
5. **Scope of the plan.** The continuity plan covers loss of a region, loss of the identity provider and loss of key suppliers. It is reviewed yearly.

## Evidence
`ops/drills/`, `docs/runbooks/backup-restore.md`, `infra/terraform/replication.tf`.
