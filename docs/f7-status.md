# F7 Audit and policy screens: status (27 Dec 2026)

Code: `web/src/features/audit`, `web/src/features/policies`, `web/src/forms/ObjectPicker.tsx`; queries in `web/src/api/governance-queries.ts`. Decisions: ADR-104..108 in `decisions-frontend.md`.

| Task | What | Status |
|---|---|---|
| UAU-01 | Engagements: list by stage, plan an engagement (from the approved plan or on its own), lead and separate reviewer, stage changes by the lead, what still blocks the report, issue (reviewer only) with opinion and summary, close, cancel; the report as it reads, printable, with its fingerprint once issued | Done |
| UAU-02 | Workpapers: procedure, results, sample and exceptions, conclusion, evidence, sign as prepared, review notes that send it back, answers, sign-off by the reviewer. Findings: what was found, against what, why, so what and what should change, based on workpapers; management’s response by the named responder, with an action, owner and date when agreed; reopen, withdraw; agreed actions become issues on issue | Done |
| UAU-03 | Policy library (everyone sees what is in force; managers see drafts and retired), new policy, versions with a paragraph-by-paragraph comparison for the approver, approval by someone other than the author, publication on a date, retire. Attestation campaigns: create, launch, add joiners, results by unit and person, excuse, close. Policies to confirm for every person, against the exact texts shown | Done |
| UAU-04 | Audit universe ranked 0–100 with the reasons behind each score, entities with links to risks, controls, processes, vendors and assets; annual plans proposed within capacity, changed by quarter and days, sent for approval, approved by someone who didn’t prepare them, new versions | Done |
| UAU-05 | Auditor access: time-limited (at most 180 days), scoped to units, optionally tied to an engagement; the log of every request; end access | Done |
| UAU-06 | Periodic policy reviews (no change, or start a revision); links from a policy to requirements, controls and risks; framework coverage by policy for a unit (covered, controls only, no policy or control) | Done |

**My work:** a new “Policies and audits” tab lists policies to confirm and audit findings waiting for the person’s response. Notifications about audit plans, policies, engagements and findings open the right page.

**Backend changes:** none to the API. The sandbox gains a chief audit executive, an internal auditor, a policy manager, an audit committee chair (custom role that can approve plans) and an external auditor, with a ranked universe of five entities, an approved plan, an engagement in fieldwork (one workpaper signed off, one sent back with a note, a finding waiting for Finance), a second engagement in planning, logged auditor access, four policies (three in force, one with a new version in review, one draft) mapped to controls, risks and DPDP requirements, and an open attestation campaign.

**Found and fixed by the new checks:**
- The plan banner showed a raw message key for “over capacity”: a plural message was given its number under the wrong name.
- Inline forms (results, review-note answers, management response, policy text) let the browser’s own validation block submission, so our messages never showed; they now behave like every other form.
- A finding’s responder loaded the engagement they may not see, getting a refusal behind the scenes; only auditors load it now.
- The “View log” button’s spoken name didn’t include its visible words.
- Grouped choices showed the browser’s default box; headings inside panels picked up the display face at a small size.

**Checks:**
- 154 web tests (14 new); backend sandbox test covers the audit and policy samples; permission matrix and B7 tests unchanged and passing.
- UI suite: 35 workflows (10 new for audit and policy) plus the accessibility audit, which now covers the audit and policy screens, workpapers and policy versions in both themes.
- Preview updated with three new people (chief audit executive, policy manager, employee) and every new screen.
