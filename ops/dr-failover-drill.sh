#!/usr/bin/env bash
# ENT-03: cross-region failover drill. Measures what a real failover to Hyderabad would lose (RPO) and
# how long it takes (RTO), without touching the primary or the standing DR replica.
#
# 1. Creates a temporary read replica of the primary in the DR region (ap-south-2).
# 2. Writes a canary on the primary, then promotes the temporary replica: the moment of "failover".
# 3. Runs `npm run dr:verify` against it: promoted, schema version, audit chain, forced RLS, tenants,
#    canary. RPO = failover time minus the newest canary the replica has; RTO = promotion start to verified.
# 4. Records the result through POST /v1/platform/dr/drills, writes a report, deletes the instance.
#
# Run from a host that reaches both regions' databases, with an IAM role that may create, promote and
# delete RDS instances in ap-south-2, and the AWS CLI, jq, psql and node installed.
#
#   ENV=production API_URL=https://api.example.in OPERATOR="Name" ops/dr-failover-drill.sh
#
# Nothing here holds a secret: passwords and the platform key come from Secrets Manager at run time.
set -euo pipefail
: "${ENV:?ENV is required (staging or production)}"
: "${API_URL:?API_URL is required}"
: "${OPERATOR:?OPERATOR is required (who ran the drill)}"
PRIMARY_REGION="${PRIMARY_REGION:-ap-south-1}"
DR_REGION="${DR_REGION:-ap-south-2}"
SOURCE="erm-${ENV}"
STAMP=$(date -u +%Y%m%dT%H%M%SZ)
DRILL="erm-${ENV}-failover-drill-$(date -u +%Y%m%d%H%M)"
REPORT_DIR="$(dirname "$0")/drills"; mkdir -p "$REPORT_DIR"
REPORT="$REPORT_DIR/failover-drill-$ENV-$STAMP.json"
dr() { command aws --region "$DR_REGION" "$@"; }
pri() { command aws --region "$PRIMARY_REGION" "$@"; }

cleanup() {
  if dr rds describe-db-instances --db-instance-identifier "$DRILL" >/dev/null 2>&1; then
    dr rds delete-db-instance --db-instance-identifier "$DRILL" --skip-final-snapshot --delete-automated-backups >/dev/null
    echo "drill instance $DRILL deleted"
  fi
}
trap cleanup EXIT

SRC_ARN=$(pri rds describe-db-instances --db-instance-identifier "$SOURCE" --query 'DBInstances[0].DBInstanceArn' --output text)
CLASS=$(pri rds describe-db-instances --db-instance-identifier "$SOURCE" --query 'DBInstances[0].DBInstanceClass' --output text)
DR_KEY=$(dr kms describe-key --key-id "alias/erm-${ENV}-dr" --query KeyMetadata.Arn --output text)
started=$(date -u +%Y-%m-%dT%H:%M:%SZ)
echo "creating temporary replica $DRILL in $DR_REGION"
dr rds create-db-instance-read-replica --db-instance-identifier "$DRILL" --source-db-instance-identifier "$SRC_ARN" \
  --source-region "$PRIMARY_REGION" --db-instance-class "$CLASS" --kms-key-id "$DR_KEY" \
  --db-subnet-group-name "erm-${ENV}-dr" --no-publicly-accessible --tags Key=purpose,Value=failover-drill >/dev/null
dr rds wait db-instance-available --db-instance-identifier "$DRILL"

OWNER_URL=$(pri secretsmanager get-secret-value --secret-id "erm-${ENV}/DATABASE_OWNER_URL" --query SecretString --output text)
psql -At "$OWNER_URL" -c "INSERT INTO dr_canary (id, written_at) VALUES (1, now()) ON CONFLICT (id) DO UPDATE SET written_at = now()" >/dev/null
sleep 5
failover_at=$(date -u +%Y-%m-%dT%H:%M:%SZ); t0=$(date +%s)
echo "promoting $DRILL at $failover_at"
dr rds promote-read-replica --db-instance-identifier "$DRILL" >/dev/null
dr rds wait db-instance-available --db-instance-identifier "$DRILL"
HOST=$(dr rds describe-db-instances --db-instance-identifier "$DRILL" --query 'DBInstances[0].Endpoint.Address' --output text)
DR_VERIFY_URL=$(echo "$OWNER_URL" | sed -E "s#@[^:/]+(:[0-9]+)?/#@${HOST}:5432/#")
set +e
DR_VERIFY_URL="$DR_VERIFY_URL" node "$(dirname "$0")/../dist/scripts/dr-verify.js" --failover-at "$failover_at" --expect promoted > "$REPORT.verify"
set -e
rto=$(( $(date +%s) - t0 ))
finished=$(date -u +%Y-%m-%dT%H:%M:%SZ)
PLATFORM_KEY=$(pri secretsmanager get-secret-value --secret-id "erm-${ENV}/PLATFORM_API_KEY" --query SecretString --output text)
jq -n --slurpfile v "$REPORT.verify" --arg env "$ENV" --arg src "$PRIMARY_REGION" --arg dst "$DR_REGION" --arg s "$started" --arg f "$finished" \
  --argjson rto "$rto" --arg by "$OPERATOR" \
  '{kind: "replica_promotion", environment: $env, sourceRegion: $src, targetRegion: $dst, startedAt: $s, finishedAt: $f,
    rpoSeconds: $v[0].rpoSeconds, rtoSeconds: $rto, checks: $v[0].checks, performedBy: $by,
    notes: "Temporary cross-region replica promoted; primary and standing replica untouched."}' > "$REPORT"
curl -fsS -X POST "$API_URL/v1/platform/dr/drills" -H "x-platform-key: $PLATFORM_KEY" -H 'content-type: application/json' --data @"$REPORT" | tee -a "$REPORT.result"
echo
echo "report: $REPORT (RTO ${rto}s, RPO $(jq -r .rpoSeconds "$REPORT")s)"
