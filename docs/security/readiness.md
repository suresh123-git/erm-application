# Certification and regulatory readiness: what the platform provides

This maps controls to platform features as evidence for SOC 2, ISO 27001, DPDP and CERT-In readiness. Policies, risk assessments, HR controls and vendor management are **organisational work still to do** (SEC-04). This document gives the technical evidence only.

| Area | SOC 2 (TSC 2017) | ISO 27001:2022 Annex A | Platform evidence |
|---|---|---|---|
| Logical access | CC6.1, CC6.2, CC6.3 | 5.15, 5.18, 8.2, 8.3 | OIDC sign-in; roles as object + activity with org scope; system roles locked; inactive users refused; HRIS leaver feed |
| Segregation of duties | CC5.1 | 5.3 | Approver differs from requester; tester differs from reviewer; independent issue validation |
| Change and audit logging | CC7.2, CC4.1 | 8.15, 8.16 | Hash-chained change log, daily anchors, verification endpoint; security events |
| Data isolation | CC6.1 | 8.3, 8.11 | Forced row-level security, CI leak tests |
| Encryption | CC6.7 | 8.24 | TLS at the edge (deployment); integration secrets AES-256-GCM; database encryption at rest (cloud provider) |
| Backup and recovery | A1.2, A1.3 | 8.13, 5.30 | Restore drill script with integrity and RLS checks (docs/runbooks/backup-restore.md) |
| Vulnerability management | CC7.1 | 8.8 | CodeQL, dependency review, npm audit, gitleaks, ZAP API scan in CI; Dependabot |
| Change management | CC8.1 | 8.32 | PR-based changes, CI gates, contract check, migration checksums |
| Incident management | CC7.3, CC7.4 | 5.24–5.28 | Incident module with regulator clocks; breach runbook (docs/runbooks/breach-response.md) |
| Retention | C1.2, P4.2 | 5.33, 8.10 | Evidence retention and legal hold; security events ≥ 180 days |

## DPDP Act 2023 and Rules 2025
- **Breach handling:** personal-data incidents start a 72-hour clock to the Data Protection Board (rule `DPDP_72H`, editable per tenant). Notifying affected data principals is a manual step in the runbook.
- **Data minimisation:**
  - Events and webhooks carry no field values.
  - Exports are scoped to what each recipient can see.
- **Erasure:** platform user records are deactivated, not deleted, to keep the audit history intact. Erasure requests for personal data inside records need a documented legal basis or a redaction procedure. This is still open (SEC-04).

## CERT-In directions (28 Apr 2022)
- **Reporting:** cyber incidents start a 6-hour clock (`CERTIN_6H`).
- **Log retention:**
  - Security events in the application are kept for at least 180 days.
  - Infrastructure logs, held by the hosting team, must also be kept for 180 days within Indian jurisdiction.
- **Time:** servers must use NTP synchronised to NIC/NPL time servers or an equivalent source. This is a deployment setting.

All regulatory hours and triggers still need legal review (CMP-06) before go-live.
