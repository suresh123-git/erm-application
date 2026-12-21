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

## Also changed by B5
- **Appetite:** approving a statement now checks risks that already have scores, not only the next assessment.
- **Performance:**
  - The current-score table replaces the ledger scan.
  - The org-scope predicate is computed once per query.
  - The heatmap aggregates in the database.
- **Bug fixed:** the outbox cursor sorted sequence numbers as text, which put 12 before 9. Caught by the Jira test.
