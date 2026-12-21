# B4 Incidents, issues and reporting: status against the backend blueprint

Task IDs match the tracker in the [ERM backend blueprint](https://claude.ai/artifact/Kj1EJn1m2ZE49QieYEGvCR).
Updated 21 Dec 2026.

| Task | Status | What exists / what is left |
|---|---|---|
| INC-01 Incident record with occurred, detected and aware times and severity | Done | INC-numbering; timeline checks (no future times, detected before aware); severity, cyber and personal-data flags |
| INC-02 Loss line items | Done | Append-only ledger per currency (ADR-019); net loss and open provisions by view |
| INC-03 Regulator clocks, configurable per regulator | Done | Seeded CERT-In, RBI, DPDP, GDPR rules per tenant (ADR-018); warning an hour before; overdue flagged with a security event; late submissions recorded. Hours await legal review (CMP-06) |
| INC-04 Root cause with links to failed controls and risks | Done | Root cause and category; links as realised risk or failed control notify the owner; issues raised from incidents |
| INC-05 Intake API with a restricted endpoint for any employee | Done | `POST /v1/incidents/intake`, `GET /v1/incidents/mine`; reporters never see the case file |
| ISS-01 Issue model with source | Done in B3 | Incident added as a source |
| ISS-02 Remediation plans with validation before closure | Done | Independent validator (ADR-020); reopen sends it back to the owner |
| ISS-03 Ageing, overdue flags and extension approvals | Done | Age buckets 0-30/31-90/91-180/180+; extensions decided by someone other than owner or requester |
| ISS-04 Issue query APIs | Done | List, detail with actions and extensions, ageing |
| RPT-01 Reporting views: basic, composite, consumption | Done | `v_basic_*`, `v_comp_*` (ADR-021); dashboards and exports are the consumption layer |
| RPT-02 Heatmap and drill-down | Done | Grid sized from the active scoring profile; filters by org unit and category; cell drill-down |
| RPT-03 Role dashboards | Done | CRO, risk owner, control owner, auditor |
| RPT-04 Scheduled PDF and XLSX exports | In progress | Done: on-demand XLSX and PDF, weekly or monthly scheduled XLSX per recipient, in-app notice and download. Left: scheduled PDF, email delivery (B5 integration) |
| BRD-01 Quarterly snapshots frozen for reporting | Done | Frozen jsonb with SHA-256 and DB-enforced immutability (ADR-022) |
| BRD-02 Board pack with server-side PDF | Done | Deterministic PDF from frozen data, hash printed on the cover line. Layout is plain; the branded template comes with the frontend work |
| BRD-03 Commentary and approval before release | Done | Commentary per section; CRO approval workflow; release by approver only |
| BRD-04 Read-only board API scope | Done | BOARD_MEMBER role: released packs and their PDF only |

## Roles added

- **CRO:** everything a risk manager has, plus board pack approval and release.
- **BOARD_MEMBER:** reads released board packs only.
- **EMPLOYEE** can now report incidents.

## Known limits

- Reporting periods are calendar based; a fiscal-year offset is a B5 customizing item.
- Incident and deadline notices are in-app; email and chat delivery arrive with B5 integration.
