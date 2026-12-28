# F10a projects, ESG and enterprise screens: status (28 Dec 2026)

Code: `web/src/features/projects`, `web/src/features/esg`, `web/src/features/admin/Enterprise.tsx`; queries in `web/src/api/f10-queries.ts`. Decisions: ADR-121..127 in `decisions-frontend.md`.

F10 was split in two. This PR (F10a) is projects, ESG, customer keys and sandbox promotions. The mobile app (UMO-01..04) and device administration (UEN-03, which only manages phones) wait for F10b. The platform operator console (UPL-01..04) is left out for now: see ADR-126.

| Task | What | Status |
|---|---|---|
| UPJ-01 Programs and projects with members | Project list with open risks and highest score; programs; project page with facts, budget in ₹, escalation threshold, members (changed by the manager), edit and close (with a note, closing open risks on request) | Done |
| UPJ-02 Project risk register on a 5 × 5 matrix | Open risks on the risk terrain with contours at 5, 10 and the threshold; register with owner, score and link to the enterprise risk; add and edit with a live score preview that says when the risk will go to the risk team; risk page with cause, consequence, response, escalation history | Done |
| UPJ-03 Escalation inbox | Waiting, accepted and rejected escalations; each with the reason and the risks (score then and now); the risk team links to a register risk, creates one (title, category, owner) or rejects with a reason; project managers see the outcome but no decision button | Done |
| UPJ-04 Program view of systemic risks | Categories across a program's projects with projects, risks and highest score; systemic ones flagged, with "Escalate the pattern" sending every risk in one escalation | Done |
| UES-01 Metric catalog, periods and targets | BRSR Core metrics by pillar with how each is worked out (collected or calculated) and its BRSR reference; custom metrics (collected or calculated from others); turn metrics off; reporting years; targets per year | Done |
| UES-02 Data requests and my ESG data with evidence | Requests to a named person for chosen metrics and units; My work tab of figures asked for, by year, with enter, send again and restate; evidence uploaded on the figure itself | Done |
| UES-03 Review queue with restatements and history | Figures by status per year; approve or send back with what to fix, never by the sender; restating an approved figure needs a reason; full history; lock a year | Done |
| UES-04 ESG summary and BRSR Core readiness | Totals, intensities and shares against last year and targets, by unit, with how many units are approved, CSV download; BRSR Core table of the nine attributes with what each still needs before assurance | Done |
| UES-05 Climate risk view | Register risks by climate type and time horizon with estimated impact; tag a risk with type, horizon, scenario and impact | Done |
| UEN-01 Encryption keys | Key in use, keys with status, register (ARN checked), verify, activate only by another administrator, release a replaced key, re-encryption progress, the key policy to copy | Done |
| UEN-02 Sandbox promotions | In a sandbox: request a promotion (parts and a note), see the outcome, withdraw. In production: waiting requests, preview of what would change, a warning and confirmation when production changed since the request, apply or reject with a reason, never by the requester. A "Sandbox" marker in the top bar | Done |
| UEN-03 Device administration | Moves to F10b with the mobile app | Not started |
| UPL-01..04 Operator console | Left out until operators sign in as themselves (ADR-126) | Not started |

**Navigation:** Projects and ESG replace their "comes next" pages under More areas; Encryption keys and Sandbox promotions join Administration; My work gains My projects and ESG data tabs; notifications for escalations, ESG requests and reviews, keys and promotions open the right screen.

**Backend changes:**
- Evidence can attach to an ESG figure (`ESG_VALUE`); the person asked for the figure uploads it under the normal evidence permission.
- `GET /v1/esg/values/:id` returns the metric, unit, organisation unit, year, due date and whether the year is locked, so owners without ESG display rights see them.
- `GET /v1/me` returns the tenant's kind (production or sandbox).
- The sandbox adds a project manager, an ESG manager and a second administrator; a program of three projects with a waiting threshold escalation, a linked one and a systemic vendor pattern; two ESG years (one locked, one in review with a restatement and a rejected figure, Scope 1 evidence attached); two climate risks; a verified customer key waiting for the second administrator (where KMS is available); and a sandbox copy with a promotion waiting. The UI suite's API runs with the KMS test stand-in (`KMS_DRIVER=stub`, refused in production).

**Found and fixed by the new checks:**
- Creating an enterprise risk from an escalated project risk with no category failed at the API; the decision dialog now asks for a category.
- A data owner had no way to attach evidence to their own figure (backend change above).
- A single ESG figure came back without its name, unit or year; owners saw "Value".
- Owners without ESG rights saw ESG links that would refuse them.
- The BRSR page ran to nine full sections; it is one readiness table with the figures behind each attribute on request.
- A collection progress bar used the usage-against-limit gauge and showed no label; it is a sentence now.
- A link inside a banner was just under 4.5:1 contrast.
- Spacing between facts, stats, text and the next section.

**Checks:**
- 190 web tests (10 new: threshold levels and the escalation warning, decisions only for the risk team with reasons, restatement reasons, no self-review, locked years, second-administrator key activation, promotion confirmation and no self-approval; axe on each rendered screen).
- UI suite: 7 new workflows (threshold escalation to a new enterprise risk, a program pattern rejected, a figure sent back and approved, a data request, a climate tag, key activation, a promotion applied) plus the accessibility audit over 14 new screens and 6 detail pages in both themes.
- Backend: 402 tests, including a new ESG evidence test and the sandbox test's F10a samples.
- Preview updated with a project manager and an ESG manager; changes to projects, ESG, keys and promotions are switched off there.
