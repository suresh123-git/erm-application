#!/usr/bin/env bash
# Backup and restore drill: dump a database, restore it into a scratch database, and prove the copy
# is complete (row counts per table match) and intact (every tenant's audit hash chain still links).
# Usage: SOURCE_URL=postgres://owner@host/erm ADMIN_URL=postgres://owner@host/postgres ops/backup-drill.sh
# Writes a dated report to ops/drills/. Production uses continuous WAL archiving for point-in-time
# recovery (see docs/runbooks/backup-restore.md); this drill proves the logical restore path.
set -euo pipefail
: "${SOURCE_URL:?SOURCE_URL is required}" "${ADMIN_URL:?ADMIN_URL is required}"
STAMP=$(date -u +%Y%m%dT%H%M%SZ)
SCRATCH="erm_restore_drill_${STAMP,,}"
DUMP=$(mktemp -d)/erm.dump
REPORT_DIR="$(dirname "$0")/drills"; mkdir -p "$REPORT_DIR"
REPORT="$REPORT_DIR/drill-$STAMP.md"
SCRATCH_URL="${ADMIN_URL%/*}/$SCRATCH"

t0=$(date +%s.%N)
pg_dump --format=custom --file "$DUMP" "$SOURCE_URL"
t1=$(date +%s.%N)
psql -q "$ADMIN_URL" -c "CREATE DATABASE \"$SCRATCH\""
# Roles are cluster-level and must exist first (erm_app). Owners and grants are restored as dumped,
# so row-level security and the API role's limited rights come back exactly.
pg_restore --exit-on-error --dbname "$SCRATCH_URL" "$DUMP"
t2=$(date +%s.%N)

counts() {
  psql -At "$1" <<'SQL'
SELECT table_name, (xpath('/row/c/text()', query_to_xml(format('SELECT count(*) AS c FROM %I', table_name), false, true, '')))[1]::text
  FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE' ORDER BY table_name;
SQL
}
diff <(counts "$SOURCE_URL") <(counts "$SCRATCH_URL") > /tmp/drill-diff.txt && COUNTS=match || COUNTS=MISMATCH
TABLES=$(counts "$SCRATCH_URL" | wc -l)
ROWS=$(counts "$SCRATCH_URL" | awk -F'|' '{s+=$2} END {print s}')
# Every change_log row must point at the previous row's hash within its tenant.
BROKEN=$(psql -At "$SCRATCH_URL" -c "SELECT count(*) FROM (SELECT prev_hash, lag(hash) OVER (PARTITION BY tenant_id ORDER BY seq) AS expected, row_number() OVER (PARTITION BY tenant_id ORDER BY seq) AS rn FROM change_log) x WHERE rn > 1 AND prev_hash <> expected")
# Security posture must survive the restore: forced RLS on the same tables, and the API role still
# unable to delete from append-only tables.
rls() { psql -At "$1" -c "SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND c.relforcerowsecurity"; }
RLS_SRC=$(rls "$SOURCE_URL"); RLS_DST=$(rls "$SCRATCH_URL")
GRANT_OK=$(psql -At "$SCRATCH_URL" -c "SELECT NOT has_table_privilege('erm_app', 'change_log', 'DELETE') AND has_table_privilege('erm_app', 'risk', 'SELECT')")
t3=$(date +%s.%N)
psql -q "$ADMIN_URL" -c "DROP DATABASE \"$SCRATCH\""
SIZE=$(du -h "$DUMP" | cut -f1)

cat > "$REPORT" <<MD
# Backup and restore drill $STAMP

| Step | Result |
|---|---|
| Dump (pg_dump, custom format) | $(printf '%.1f' "$(echo "$t1 - $t0" | bc)") s, $SIZE |
| Restore into scratch database | $(printf '%.1f' "$(echo "$t2 - $t1" | bc)") s |
| Verification | $(printf '%.1f' "$(echo "$t3 - $t2" | bc)") s |
| Tables compared | $TABLES |
| Rows restored | $ROWS |
| Row counts source vs restore | $COUNTS |
| Audit chain links broken | $BROKEN |
| Tables with forced RLS (source / restore) | $RLS_SRC / $RLS_DST |
| API role rights restored | $GRANT_OK |
| Total restore time (RTO evidence) | $(printf '%.1f' "$(echo "$t3 - $t1" | bc)") s |
MD
cat "$REPORT"
[ "$COUNTS" = match ] && [ "$BROKEN" = 0 ] && [ "$RLS_SRC" = "$RLS_DST" ] && [ "$GRANT_OK" = t ] || { echo "DRILL FAILED"; cat /tmp/drill-diff.txt; exit 1; }
