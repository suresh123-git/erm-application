# Infrastructure (FND-05)

Terraform for AWS. It builds one environment (staging or production) in `ap-south-1` (Mumbai), with a disaster-recovery copy of evidence and anchors in `ap-south-2` (Hyderabad), so data stays in India.

| Area | What is built |
|---|---|
| Network | 3-AZ VPC; private subnets for everything but the load balancer; VPC endpoints for S3, KMS, Secrets Manager, ECR, logs and STS; flow logs |
| Compute | ECS Fargate (ARM64): the API (autoscaling on CPU, rolling deploys with rollback), a migration task, ClamAV and Gotenberg as private services |
| Edge | HTTPS load balancer (TLS 1.2+/1.3), AWS WAF (managed rule sets plus a per-IP rate limit), `/metrics` blocked from the internet |
| Data | PostgreSQL 16 on RDS: encrypted, TLS forced, Multi-AZ in production, 35-day point-in-time recovery, deletion protection |
| Storage | Evidence bucket (versioned, KMS); anchors bucket (Object Lock compliance mode, 7 years); access-log bucket; cross-region replicas |
| Keys | Platform KMS key, one key per listed tenant (usable only with that tenant's encryption context), yearly rotation |
| Secrets | Every API secret generated and kept in Secrets Manager, then injected by ECS. Nothing is in code or images. |
| Enterprise (B10) | Dedicated PostgreSQL instances per enterprise tenant (`dedicated_databases`), optionally encrypted with the customer's own key; a read replica of the main database in Hyderabad with backups copied there; the DR VPC peered with the primary; secrets replicated to Hyderabad; API permission to use customer keys in India, with a tenant context only |
| Alerts | Audit-chain mismatch, uploads refused while scanning is down, 5xx rate, database CPU and storage, all sent to e-mail through SNS |

## First deploy
1. Create a state bucket with versioning and KMS encryption. Copy `environments/<env>.backend.hcl.example` to `<env>.backend.hcl` and fill it in.
2. Copy `environments/<env>.tfvars.example` to `<env>.tfvars`. You need an ACM certificate, the image built from this repo's `Dockerfile` and pushed to ECR, and the OIDC issuer.
3. Run:
   ```bash
   terraform init -backend-config=environments/production.backend.hcl
   terraform plan -var-file=environments/production.tfvars -out plan
   terraform apply plan
   ```
4. Run the migration task once (`migrate_task_definition` output), then let the API service start.
5. Point the DNS name at `load_balancer_dns`. If email is on, put the real SMTP login into the `…/SMTP_URL` secret.
6. For each tenant with its own key, set the key from the `tenant_key_arns` output on the tenant: `PUT /v1/tenant/security`.

## Enterprise tier
- **Dedicated database for a tenant:** add it to `dedicated_databases` (for example `acme = { instance_class = "db.r7g.large", allocated_storage_gb = 200 }`) and apply. The migrate task then migrates it as well. Move the tenant with the migrate task definition and the command `node dist/scripts/tenant-move.js move <tenant-id> acme --by "<your name>"`; requests for that tenant get 503 for about a minute while it is copied and checked. After a day in use, remove the copy left in the shared database with `... evict <tenant-id> shared --by "<your name>"`.
- **Customer's own key for the database:** set `customer_kms_key_arn` on the entry. Their key policy must let RDS in this account use it. For files, tenant administrators register their key in the app (`/v1/encryption/keys`); the policy they need is shown there.
- **Failover drill:** `ENV=production API_URL=... OPERATOR="<name>" ops/dr-failover-drill.sh` builds a temporary replica in Hyderabad, promotes it, checks it, records RPO and RTO through the API and deletes it. Run it every six months; `GET /v1/platform/dr/status` says when one is due.
- **Push notifications:** put the Firebase service account JSON and the APNs `.p8` key into their secrets (`…/FCM_SERVICE_ACCOUNT_JSON`, `…/APNS_KEY_P8`), set `push_enabled = true` with `apns_key_id`, `apns_team_id` and `apns_bundle_id`, and apply.

## Each deploy
Build and push the image tagged with the git SHA, then run the migrate task, then update the API service with the new `image`. Migrations only add, so the old version keeps working while the new one rolls out.

## Not in this code (decide per customer)
- **DNS:** many customers manage it elsewhere.
- **AWS Organizations, SCPs and the CloudTrail organization trail.**
- **The CI deploy role (OIDC from GitHub to AWS).**
- **Standby compute in Hyderabad:** the database replica, backup copies, evidence and anchor replicas and secrets are there; the load balancer and ECS services for a failover are started by the runbook procedure, not kept running.
- **A shared config-transport key:** staging and production each generate their own `CONFIG_TRANSPORT_KEY`. To move bundles between them, copy the value from one secret into the other.

## Checks
CI runs `terraform fmt -check`, `terraform validate` and Checkov. Some Checkov findings are skipped on purpose. Each has its reason in a `#checkov:skip` comment next to the resource.
