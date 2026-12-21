# Backend acceptance: the 15 core workflows (QAP-01)

`test/acceptance.e2e.test.ts` runs all 15 workflows in order through the public API, as one tenant would live them. Each workflow also has a deeper suite with edge cases and refusals.

| # | Workflow | Acceptance step proves | Deeper suite |
|---|---|---|---|
| W01 | Onboard a tenant | Bootstrap, seeded roles, regulator rules | tenant-isolation, config |
| W02 | Org structure, users, scoped roles | Unit tree, entity types, scoped permissions | iam |
| W03 | Identify a risk and approve it | Draft → review → active; requester can't approve | risk, workflow |
| W04 | Assess inherent and residual risk | Approved scores land on the heatmap | assessment |
| W05 | Risk appetite and breaches | Second-person approval; breach detected for already-scored risks | assessment |
| W06 | Treatment decision | Second-line approval sets treatment | actions-kri |
| W07 | Action plan with evidence | Cannot close without an uploaded document | actions-kri, compliance-evidence |
| W08 | KRI monitoring | Three red periods raise an issue | actions-kri |
| W09 | Control mapping and attestation | Design × operating effectiveness | controls |
| W10 | Independent control testing | Tester ≠ reviewer; failure raises an issue | controls |
| W11 | Compliance coverage | Applicability from entity types; failed control leaves a gap | compliance-evidence |
| W12 | Incident and regulator deadlines | Employee intake, CERT-In clock, submission, closure | incidents |
| W13 | Issue remediation and validation | Owner can't self-validate; independent close | issues-reporting, integration (Jira) |
| W14 | Board pack | Frozen, commentary, CRO approval, board read-only | issues-reporting |
| W15 | Audit trail and evidence | Chain verifies; history; events; export | audit, integration |

**Still open:**
- **QAP-04:** a design-partner dry run with their own spreadsheets. It uses the import API (docs/handover.md).
- **QAP-05:** backend sign-off by the business.
