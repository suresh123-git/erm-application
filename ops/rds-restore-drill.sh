#!/usr/bin/env bash
# SEC-03: production-provider restore drill for AWS RDS (built by infra/terraform).
#
# 1. Restores the live database to a point in time (default: 15 minutes ago) as a NEW instance.
#    The source is never touched.
# 2. Proves the copy: it runs the same checks as ops/backup-drill.sh (audit chain intact, forced RLS
#    on the same tables, API role rights), plus anchor verification against S3 Object Lock.
# 3. Records RTO (start to verified) and RPO (newest change in the copy vs the restore target).
# 4. Deletes the drill instance without a final snapshot.
#
# Run it from a host inside the VPC (for example an ECS task using the migrate task definition) with
# an IAM role that may restore and delete RDS instances, and with the AWS CLI and psql installed.
#
#   ENV=production ops/rds-restore-drill.sh
#   ENV=production RESTORE_TIME=2026-12-20T18:30:00Z ops/rds-restore-drill.sh
#
# Nothing here holds a password: the owner password comes from Secrets Manager at run time.
set -euo pipefail
: "${ENV:?ENV is required (staging or production)}"
REGION="${AWS_REGION:-ap-south-1}"
SOURCE="erm-${ENV}"
STAMP=$(date -u +%Y%m%dT%H%M%SZ)
DRILL="erm-${ENV}-drill-$(date -u +%Y%m%d%H%M)"
RESTORE_TIME="${RESTORE_TIME:-$(date -u -d '15 minutes ago' +%Y-%m-%dT%H:%M:%SZ)}"
REPORT_DIR="$(dirname "$0")/drills"; mkdir -p "$REPORT_DIR"
REPORT="$REPORT_DIR/rds-drill-$ENV-$STAMP.md"
aws() { command aws --region "$REGION" "$@"; }

cleanup() {
  if aws rds describe-db-instances --db-instance-identifier "$DRILL" >/dev/null 2>&1; then
    aws rds delete-db-instance --db-instance-identifier "$DRILL" --skip-final-snapshot --delete-automated-backups >/dev/null
    echo "drill instance $DRILL deleted"
  fi
}
trap cleanup EXIT

SRC=$(aws rds describe-db-instances --db-instance-identifier "$SOURCE" --query 'DBInstances[0]')
SUBNETS=$(echo "$SRC" | jq -r '.DBSubnetGroup.DBSubnetGroupName')
SGS=$(echo "$SRC" | jq -r '[.VpcSecurityGroups[].VpcSecurityGroupId] | join(" ")')
PARAMS=$(echo "$SRC" | jq -r '.DBParameterGroups[0].DBParameterGroupName')
CLASS=$(echo "$SRC" | jq -r '.DBInstanceClass')
LATEST=$(echo "$SRC" | jq -r '.LatestRestorableTime')
echo "restoring $SOURCE to $RESTORE_TIME as $DRILL (latest restorable: $LATEST)"

t0=$(date +%s)
aws rds restore-db-instance-to-point-in-time \
  --source-db-instance-identifier "$SOURCE" --target-db-instance-identifier "$DRILL" \
  --restore-time "$RESTORE_TIME" --db-instance-class "$CLASS" --db-subnet-group-name "$SUBNETS" \
  --vpc-security-group-ids $SGS --db-parameter-group-name "$PARAMS" --no-multi-az --no-publicly-accessible \
  --no-deletion-protection --tags Key=purpose,Value=restore-drill >/dev/null
aws rds wait db-instance-available --db-instance-identifier "$DRILL"
t1=$(date +%s)

HOST=$(aws rds describe-db-instances --db-instance-identifier "$DRILL" --query 'DBInstances[0].Endpoint.Address' --output text)
OWNER_URL=$(aws secretsmanager get-secret-value --secret-id "erm-${ENV}/DATABASE_OWNER_URL" --query SecretString --output text)
# Same credentials, the drill instance's host.
DRILL_URL=$(echo "$OWNER_URL" | sed -E "s#@[^:/]+(:[0-9]+)?/#@${HOST}:5432/#")
q() { psql -At "$DRILL_URL" -c "$1"; }

BROKEN=$(q "SELECT count(*) FROM (SELECT prev_hash, lag(hash) OVER (PARTITION BY tenant_id ORDER BY seq) AS expected, row_number() OVER (PARTITION BY tenant_id ORDER BY seq) AS rn FROM change_log) x WHERE rn > 1 AND prev_hash <> expected")
RLS=$(q "SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND c.relforcerowsecurity")
RLS_SRC=$(psql -At "$OWNER_URL" -c "SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND c.relforcerowsecurity")
GRANT_OK=$(q "SELECT NOT has_table_privilege('erm_app', 'change_log', 'DELETE') AND has_table_privilege('erm_app', 'risk', 'SELECT')")
SCHEMA=$(q "SELECT max(version) FROM schema_migrations")
TENANTS=$(q "SELECT count(*) FROM tenant")
NEWEST=$(q "SELECT to_char(max(occurred_at) AT TIME ZONE 'UTC', 'YYYY-MM-DD\"T\"HH24:MI:SS\"Z\"') FROM change_log")
# Every anchor in the copy must match its write-once copy in S3.
BUCKET=$(aws s3api list-buckets --query "Buckets[?starts_with(Name, 'erm-${ENV}-anchors-') && !contains(Name, '-dr-')].Name | [0]" --output text)
ANCHOR_BAD=0; ANCHORS=0
while IFS='|' read -r tenant day hash; do
  [ -z "$tenant" ] && continue
  ANCHORS=$((ANCHORS + 1))
  stored=$(aws s3 cp "s3://$BUCKET/$tenant/$day.json" - 2>/dev/null | jq -r '.chainHeadHash' || echo missing)
  [ "$stored" = "$hash" ] || ANCHOR_BAD=$((ANCHOR_BAD + 1))
done < <(q "SELECT tenant_id, anchor_date, chain_head_hash FROM ledger_anchor WHERE anchor_date >= current_date - 7")
t2=$(date +%s)

RPO_S=$(( $(date -u -d "$RESTORE_TIME" +%s) - $(date -u -d "${NEWEST:-$RESTORE_TIME}" +%s) ))
cat > "$REPORT" <<MD
# RDS point-in-time restore drill, $ENV, $STAMP

| Check | Result |
|---|---|
| Source instance | $SOURCE |
| Restore target time | $RESTORE_TIME |
| Restore to available | $((t1 - t0)) s |
| Verification | $((t2 - t1)) s |
| **RTO evidence (start to verified)** | **$((t2 - t0)) s** |
| Newest change in the copy | ${NEWEST:-none} |
| **RPO evidence (target minus newest change)** | **${RPO_S} s** (an upper bound: a quiet period also counts) |
| Schema version | $SCHEMA |
| Tenants | $TENANTS |
| Audit chain links broken | $BROKEN |
| Tables with forced RLS (live / copy) | $RLS_SRC / $RLS |
| API role rights intact | $GRANT_OK |
| Anchors checked against S3 Object Lock (last 7 days) | $ANCHORS checked, $ANCHOR_BAD mismatched |

The drill instance was deleted after the checks.
MD
cat "$REPORT"
[ "$BROKEN" = 0 ] && [ "$RLS" = "$RLS_SRC" ] && [ "$GRANT_OK" = t ] && [ "$ANCHOR_BAD" = 0 ] || { echo "DRILL FAILED"; exit 1; }
