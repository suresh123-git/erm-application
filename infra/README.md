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

## Each deploy
Build and push the image tagged with the git SHA, then run the migrate task, then update the API service with the new `image`. Migrations only add, so the old version keeps working while the new one rolls out.

## Not in this code (decide per customer)
- **DNS:** many customers manage it elsewhere.
- **AWS Organizations, SCPs and the CloudTrail organization trail.**
- **The CI deploy role (OIDC from GitHub to AWS).**
- **A shared config-transport key:** staging and production each generate their own `CONFIG_TRANSPORT_KEY`. To move bundles between them, copy the value from one secret into the other.

## Checks
CI runs `terraform fmt -check`, `terraform validate` and Checkov. There are 31 Checkov findings that the code skips on purpose. Each has its reason in a `#checkov:skip` comment next to the resource.
