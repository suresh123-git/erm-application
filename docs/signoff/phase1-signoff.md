# Phase 1 backend: sign-off pack (QAP-05)

This pack is for the business owner and the CRO to accept the Phase 1 backend (milestones B1–B5) before frontend work builds on it. Engineering has finished its part. What is left needs your people, your AWS account or outside parties; each item names its owner.

## What was built

| Milestone | Scope | Code | Evidence |
|---|---|---|---|
| B1 Foundation | Tenancy with forced row-level security; IAM with org-scoped roles; hash-chained audit with daily anchors; configuration; workflow | Done | `docs/b1-status.md`, tenant isolation tests |
| B2 Risk core | Taxonomy, objectives, register, configurable scoring, assessments, appetite, treatment, action plans, KRIs | Done | `docs/b2-status.md` |
| B3 Controls and compliance | Control library and testing, India and global framework catalog, applicability, coverage, evidence with retention and legal hold | Done | `docs/b3-status.md`, `docs/compliance/legal-review.md` |
| B4 Incidents and reporting | Incidents with regulator clocks, loss ledger, issues with independent validation, dashboards, exports, board packs | Done | `docs/b4-status.md` |
| B5 Integration and hardening | Outbox, signed webhooks, Jira and ServiceNow, HRIS feed and SCIM, import, sandbox, contract, security scanning, production safety, notifications, delegation, tenant lifecycle | Done | `docs/b5-status.md`, `docs/acceptance.md` |
| Phase 1 close-out | SAML and MFA, S3 with Object Lock, ClamAV, previews, config transport, AWS infrastructure code, catalog from primary sources | Done | PR #9, ADR-041 to ADR-050 |

## Quality at sign-off

| Check | Result |
|---|---|
| Automated tests | 252 passing across 37 suites, including cross-tenant leaks, a route × role permission matrix, failure injection and an internal pen test |
| CI gates | Types, tests, contract, CodeQL, dependency review, gitleaks (no allowlist), ZAP API scan, real ClamAV and Gotenberg, Terraform validate and Checkov |
| Performance | p95 under 250 ms at 10k risks and 1M score rows (`docs/performance.md`) |
| Backup | Local restore drill passed; RDS drill script ready (`ops/rds-restore-drill.sh`) |
| Security | Internal pen test with no open findings (`docs/security/pentest-internal-2026-12.md`) |
| Secrets | None in the repository |

## Workflows to accept

Run them in the sandbox tenant (`npm run sandbox`) or read the scripted runs in `test/acceptance.e2e.test.ts`. The walkthrough is in `docs/acceptance.md`.

| # | Workflow | Accepted (initials, date) |
|---|---|---|
| W01 | Onboard a tenant with its defaults | |
| W02–W05 | Create, assess, approve and treat a risk; appetite breach | |
| W06–W08 | Control library, test cycle with independent review, compliance coverage | |
| W09–W11 | Evidence request, upload, retention and legal hold | |
| W12 | Incident within regulator deadlines (CERT-In, RBI, SEBI, IRDAI, DPDP) | |
| W13–W14 | Issue raised, remediated and independently validated | |
| W15 | Board pack prepared, approved and released | |
| W16 | Legacy register imported and reconciled (`docs/acceptance/dry-run-synthetic.md`) | |

## Open items before go-live

| Task | What is needed | Owner | Prepared |
|---|---|---|---|
| FND-05 apply | Run Terraform in your AWS account (state bucket, ACM certificate, ECR image) | DevOps | `infra/README.md` |
| IAM-01 live check | Connect your real IdP (OIDC or SAML) and turn on MFA | IT security | `docs/runbooks/operations.md` |
| CMP-06 | Legal review: tick each obligation and answer each **verify** row | Legal counsel | `docs/compliance/legal-review.md` |
| CMP-03 text | Load ISO, COSO and AICPA wording from your licensed copies | Compliance | `PUT /v1/frameworks/:id/texts` |
| SEC-01 | External test by a CERT-In empanelled auditor | CISO | Scope in the internal report |
| SEC-03 | Run the RDS drill in staging, then in production | DevOps | `ops/rds-restore-drill.sh` |
| SEC-04 | Adapt and approve the twelve policies; train staff | CISO and DPO, Board | `docs/policies/` |
| QAP-04 | Dry run with a design partner's real files | Product | Synthetic run passed |

## Decision

| Role | Name | Decision | Date |
|---|---|---|---|
| Business owner | | Accept / accept with conditions / reject | |
| CRO | | | |
| CISO | | | |
| Engineering lead | | | |

**Conditions, if any:**
