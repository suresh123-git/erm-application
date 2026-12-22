# B5 Integration, hardening and handover: status against the backend blueprint

Task IDs match the tracker in the [ERM backend blueprint](https://claude.ai/artifact/Kj1EJn1m2ZE49QieYEGvCR).
Updated 21 Dec 2026.

| Task | Status | What exists / what is left |
|---|---|---|
| MIG-01 Import service with column-mapping templates | Done | Named templates per target (risks, controls); `ext.<key>` maps custom fields |
| MIG-02 Validation, de-duplication and dry-run report | Done | References, per-unit rights, custom fields, duplicates in file and against the register (ADR-026) |
| MIG-03 Bulk load with idempotency keys | Done | Loads once through the normal create path; Idempotency-Key replay |
| MIG-04 Reconciliation | Done | Source, loaded, skipped and present-in-register counts with a balance flag |
| API-01 Public REST API with versioned OpenAPI spec | Done | `contracts/openapi.v1.json`, 1.0.0-rc.1; versioning policy |
| API-02 Signed webhooks with retries | Done | Standard Webhooks signatures, encrypted secrets, backoff, auto-disable, redelivery, test ping (ADR-024) |
| API-03 Event outbox and integration bus | Done | Transactional outbox, thin events, pull feed (ADR-023) |
| API-04 First connectors: Jira or ServiceNow, HRIS feed | Done | Jira (issues out, closure comments); HRIS joiners, movers and leavers with safety rails (ADR-025). ServiceNow not built |
| API-05 Mock server, seed data, sandbox tenant | Done | `npm run mock`, `npm run sandbox`, docs/handover.md |
| SEC-01 Threat model and external pen test | In progress | Threat model done (docs/security/threat-model.md). Left: external penetration test |
| SEC-02 SAST, DAST and dependency scanning in CI | Done | CodeQL, gitleaks, npm audit, OWASP ZAP API scan (authenticated; it found two 500s from NUL bytes, now fixed and tested; three reviewed ignores in `.zap/rules.tsv`), Dependabot. Dependency review needs "Dependency graph" switched on in the repository settings |
| SEC-03 Backup and restore drill | In progress | Drill script with integrity and RLS checks, run on 2.2M rows. Left: drill against the production provider with point-in-time recovery |
| SEC-04 SOC 2 and ISO 27001 readiness and policies | In progress | Technical control mapping (docs/security/readiness.md). Left: policies and organisational controls |
| SEC-05 DPDP and CERT-In readiness | Done | Security events ≥ 180 days (ADR-029), breach runbook, regulator clocks. Hours still under CMP-06 legal review |
| QAP-01 End-to-end tests for the 15 core workflows | Done | `test/acceptance.e2e.test.ts`, docs/acceptance.md |
| QAP-02 Performance test: 10k risks and 1M scores | Done | All reads p95 < 250 ms, export < 1 s (docs/performance.md); three fixes (ADR-028) |
| QAP-03 Contract tests that fail on breaking changes | Done | `npm run contract:check` in CI (ADR-027) |
| QAP-04 Design-partner dry run | Not started | Needs the partner's spreadsheets |
| QAP-05 Backend sign-off and frontend handover | In progress | Handover pack ready (docs/handover.md). Left: business sign-off |

## Production safety (PRD), added 21 Dec 2026 before frontend work

| Task | Status | What exists / what is left |
|---|---|---|
| PRD-01 Scheduled jobs run once across servers, with run history | Done | `JobRunner` with slot claims, heartbeats and takeover; all 8 jobs use it (ADR-030) |
| PRD-02 Query, lock and idle-transaction timeouts; retry on deadlocks | Done | Pool-level timeouts; 2 retries with jitter; 409 `busy`, 503 `timeout` (ADR-031) |
| PRD-03 Rate limits per tenant and user shared across servers; storage quotas | Done | PostgreSQL-backed windows, tenant overrides, `RateLimit-*` headers; evidence quota (ADR-032) |
| PRD-04 Metrics endpoint for Prometheus | Done | `/metrics` behind a token (ADR-033) |
| PRD-05 Distributed tracing with OpenTelemetry; trace ids in logs | Done | HTTP, Express and pg spans checked against a local OTLP receiver; `trace-id` header; access log |
| PRD-06 Liveness and readiness, graceful shutdown, overload answers 503 | Done | `/health/live`, `/health/ready` (database, schema version, draining); SIGTERM drain checked by hand |
| PRD-07 Operations runbook: SLOs, alerts, dashboards | Done | docs/runbooks/operations.md. Left: load into your Prometheus and alerting stack once it is chosen |
| PRD-08 Multi-server and failure tests | Done | `test/production-safety.e2e.test.ts`: two servers on one database, lock contention, runaway query, deadlock retry, pool exhaustion, limits, quota, metrics |

## Backend completion, 21 Dec 2026 (open Phase 1 items that needed nothing external)

| Task | Status | What exists / what is left |
|---|---|---|
| WFL-04 Delegation and out-of-office | Done | ADR-035 |
| WFL-05 Notifications: email, in-app, Teams/Slack, digests | Done | SMTP adapter tested against a live SMTP conversation; Teams and Slack channels; daily digest; preferences (ADR-034) |
| APP-02 Tolerance bound to scores and KRIs | Done | KRI limits inside appetite statements (ADR-039) |
| CFG-01 Versioned, effective-dated customizing | Done | Scoring profiles can be scheduled for a future date; switch at local midnight. Custom fields were already versioned |
| AUD-04 Security event log | Done | Sign-ins and refused sign-ins added; exports were already logged |
| RPT-04 Scheduled PDF and XLSX exports | Done | PDF schedules; ready notices go out by email or digest |
| Leaver handover (gap audit) | Done | ADR-036 |
| Tenant time zone and fiscal year (gap audit) | Done | ADR-037 |
| Tenant suspension, offboarding export, purge, DPDP erasure (gap audit) | Done | ADR-036, ADR-038 |
| Route × role permission matrix (gap audit) | Done | ADR-040; found and fixed one over-broad list |

## Also changed by B5
- **Appetite:** approving a statement now checks risks that already have scores, not only the next assessment.
- **Performance:**
  - The current-score table replaces the ledger scan.
  - The org-scope predicate is computed once per query.
  - The heatmap aggregates in the database.
- **Bug fixed:** the outbox cursor sorted sequence numbers as text, which put 12 before 9. Caught by the Jira test.

## Phase 1 close-out (22 Dec 2026)

| Task | Status | Where |
|---|---|---|
| IAM-01 SAML and MFA | Done in code; live check with your IdP pending | `src/iam/saml.ts`, ADR-049 |
| IAM-02 SCIM | Done | `src/scim/`, `docs/scim.md`, ADR-042 |
| CFG-04 Config transport | Done | `src/transport/`, ADR-043 |
| WFL-01 Durable engine | Closed by decision | ADR-045 |
| ServiceNow | Done | ADR-044 |
| FND-05 Infrastructure, secrets, per-tenant keys | Done in code; apply pending | `infra/`, ADR-041, ADR-046 |
| AUD-02 Object Lock anchors | Done | `src/storage/s3.ts`, ADR-046 |
| EVD-01 S3 and ClamAV | Done | ADR-046, ADR-047 |
| EVD-04 Previews | Done | ADR-048 |
| CMP-02 / CMP-03 Catalog | Done from primary sources; licensed wording per tenant | migration 0018, ADR-050 |
| CMP-06 Legal review | Prepared | `docs/compliance/legal-review.md` |
| SEC-01 Pen test | Internal done; external pending | `docs/security/pentest-internal-2026-12.md` |
| SEC-03 Production drill | Script ready | `ops/rds-restore-drill.sh` |
| SEC-04 Policies | Drafted | `docs/policies/` |
| QAP-04 Dry run | Synthetic passed; partner files pending | `docs/acceptance/dry-run-synthetic.md` |
| QAP-05 Sign-off | Pack ready | `docs/signoff/phase1-signoff.md` |

252 tests pass.
