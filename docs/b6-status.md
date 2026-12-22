# B6 Third-party risk, continuity and cyber: status against the backend blueprint

Task IDs match the tracker in the [ERM backend blueprint](https://claude.ai/artifact/Kj1EJn1m2ZE49QieYEGvCR).
Updated 22 Dec 2026. Migration `0019_b6_third_party_resilience_cyber.sql`.

## Third-party risk (TPR)

| Task | Status | What exists |
|---|---|---|
| TPR-01 Vendor master, services and criticality tiering | Done | Vendors, services, computed tier with its basis, override with reason, duplicate check, review cycle by tier (ADR-051) |
| TPR-02 Vendor portal backend | Done | Invites and emailed sign-in links, separate `erm-vendor` session, own assessments only, draft save with If-Match, submit (ADR-052) |
| TPR-03 Questionnaire engine | Done | Versioned JSON definitions, conditional questions, validation, weighted scoring, starter baseline questionnaire (ADR-053) |
| TPR-04 Vendor assessments with inherent and residual ratings | Done | Send, submit, review by someone other than the owner, return or complete, residual rating, findings become issues |
| TPR-05 Contracts | Done | SLAs, audit and regulator access, data localisation, breach notice, exit plan and test date, missing-clause list, subcontractor approval with segregation of duties, renewal alerts |
| TPR-06 Outsourcing register export | Done | `GET /v1/vendors/outsourcing-register` and `.xlsx`: material outsourcing in force, with contract terms and approved subcontractors |
| TPR-07 Continuous monitoring feed | Done | `POST /v1/vendors/monitoring-signals`, matched by vendor number or domain; serious signals bring the review forward (ADR-056). Connecting a specific provider is configuration |

## Business continuity (BCM)

| Task | Status | What exists |
|---|---|---|
| BCM-01 Process catalog with RTO, RPO and MTPD | Done | Processes, dependencies on processes, vendor services and assets, loop check, dependency gaps |
| BCM-02 Business impact analysis workflow | Done | Impact over time, consistency checks, submit and approve by someone else; approval sets targets and criticality and retiers vendors (ADR-054) |
| BCM-03 Continuity and DR plans with versions | Done | BCP, DRP, crisis and pandemic plans; one approved version in force; 12-month review date |
| BCM-04 Exercises and DR drills with findings | Done | Results judged against targets, outcome, one issue per exercise, owner told about missed targets |
| BCM-05 Resilience metrics API | Done | `GET /v1/bcm/metrics` and `GET /v1/processes/resilience-summary` |

## Cyber and IT risk (CYB)

| Task | Status | What exists |
|---|---|---|
| CYB-01 Asset inventory sync from CMDB and cloud | Done | `POST /v1/assets/sync`: snapshot or delta, keeps curated fields, owners matched by email, retires missing assets |
| CYB-02 Vulnerability scanner and SIEM ingestion | Done | Normalized format and AWS Security Hub (ASFF); severity with known-exploited escalation; deadlines from policy; reopen and auto-close; risk acceptance with expiry; hourly overdue sweep (ADR-055) |
| CYB-03 Map findings to risks and controls | Done | Assets linked to risks and controls; findings by risk; `GET /v1/cyber/exposure-by-risk` |
| CYB-04 Cyber risk aggregation API for the CISO view | Done | `GET /v1/cyber/summary`: by severity, overdue, median days to fix, deadline compliance, exposure, inventory hygiene, acceptances |

## Roles added
`TPRM_MANAGER`, `BCM_MANAGER`, `SECURITY_ANALYST`. Auditors and risk managers can display all four new objects.

## Tests
`src/tprm/rules.spec.ts`, `src/cyber/cyber.spec.ts`, `test/b6-tprm.e2e.test.ts`, `test/b6-bcm.e2e.test.ts`, `test/b6-cyber.e2e.test.ts`.
