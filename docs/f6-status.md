# F6 Vendors, continuity and cyber: status (27 Dec 2026)

Code: `web/src/features/vendors`, `web/src/features/vendor-portal`, `web/src/features/continuity`, `web/src/features/cyber`; queries in `web/src/api/resilience-queries.ts`. Decisions: ADR-099..103 in `decisions-frontend.md`.

| Task | What | Status |
|---|---|---|
| UTP-01 | Questionnaire builder: sections, question types, weights, "only ask if", required; save a draft, publish, start a new version | Done |
| UTP-02 | External vendor portal: invitation link (spent once), sign-in link or code, answer with saved drafts, submit, per-question problems | Done |
| UTP-03 | Vendor assessments: start, invite a vendor contact, send, reviewer queue (to review, with vendors, not sent, completed, overdue), review with residual rating and findings, return to the vendor | Done |
| UTP-04 | Business processes, dependencies (vendor services, assets, other processes) and impact analysis with the impact grid; approval by someone other than the preparer | Done |
| UTP-05 | Continuity plans: write, submit, approve, new version; exercises: schedule, record results against the recovery target, raise an issue for gaps | Done |
| UTP-06 | Security findings: queue by severity and due date, decide (fix, accept the risk under a named risk for at most 180 days, false positive); assets with links to risks, controls and processes | Done |
| UTP-07 | Vendors: list, profile, tier with the reasons behind it and overrides with a reason, services, contracts with clause gaps and subcontractors, monitoring signals, outsourcing register with spreadsheet download | Done |
| UTP-08 | Resilience overview: key processes with a plan, missed recovery targets in the last exercise | Done |
| UTP-09 | CISO view: open findings by severity, known-exploited, overdue, deadlines per severity; exposure by risk | Done |

**Backend changes:** `GET /v1/vendor-assessments` (the reviewer's queue across vendors, with status and overdue filters) and `PUT /v1/questionnaires/:id` (changes a draft; a published version answers 409). The sandbox gains a third-party risk manager, two continuity managers and a security analyst, with two vendors, a sent assessment, an approved impact analysis and plan, a missed exercise, a CMDB sync and three findings. All e2e-tested.

**Found and fixed by the new checks:**
- The questionnaire builder let a choice question be saved with an unlabelled option; it now refuses before saving.
- Opening a new plan crashed: an empty id fetched the whole list. Every detail query now waits for an id, and a crash shows a page with a way back instead of a blank screen.
- The vendor invitation was exchanged twice in development, spending it; it is now exchanged once and removed from the address.
- The impact grid repeated its labels in every cell and cut off "Moderate"; overdue dates lost their colour; a button in narrow side columns fell onto its own line.

**Checks:**
- 140 web tests; 94 backend unit tests; backend e2e for the two new endpoints, the sandbox, the permission matrix and third-party risk.
- UI suite: 25 workflows (10 new for vendors, the portal, continuity and cyber) plus 128 accessibility checks, both themes, all pass.
- Preview updated with three new people (third-party risk, continuity, security) and every new screen; the vendor portal and downloads are switched off there.
