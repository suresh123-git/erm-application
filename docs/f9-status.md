# F9 AI and regulatory screens: status (28 Dec 2026)

Code: `web/src/features/ai`, `web/src/features/regulatory`, `web/src/features/emerging`, `web/src/features/aigov`; queries in `web/src/api/ai-queries.ts`. Decisions: ADR-115..120 in `decisions-frontend.md`.

| Task | What | Status |
|---|---|---|
| Suggestion panels with citations, accept and reject | One suggestion card for every kind, marked as AI, with quotes, figures, rationale and confidence; accept (whole or the ticked items) and reject with a reason, only for people who could make the change by hand. Panels on the risk overview (category, duplicates), the control's requirements tab (requirements per framework) and documents; a My work tab of suggestions waiting; drafted summaries under Reports | Done |
| Regulatory change review | Queue by state and regulator; each change with excerpt, accepted summary, AI summary and affected-requirement suggestions, affected requirements added by hand, reviewer assignment, the decision (changes needed or not, with reasons and a due date), and the issues raised for control owners | Done |
| Emerging risk and AI inventory screens | Emerging risks with horizon, speed, impact and review date; signals per month with a table view; change, promote into the register, dismiss with a reason. Signals with tags set by hand or by accepted AI suggestion. AI systems with computed tier and reasons, tier set by hand with a reason, linked risks | Done |
| AI settings, call log, evaluations and drift alerts | Switch with a confirmation that states the safeguards, monthly limit and per-task switches, use this month, alerts, acceptance rates, evaluations (run and history), the call log with each prompt as sent | Done |
| Evidence extraction review with highlighted quotes | Ask for named facts in a document; each found value comes with its quote, marked in the document text where it really is; accept all or some; accepted facts listed with their version | Done |
| Regulatory feed management | Feeds by regulator and kind, check now, turn on or off, add a feed, add items by hand to feeds without RSS | Done |
| AI system assessments (NIST AI RMF, ISO/IEC 42001) | 19 items in four functions with evidence, live scores by function and by ISO/IEC 42001 objective, save and submit, approve or return by someone other than the assessor | Done |

**Navigation:** Regulatory change and AI systems join More areas; Emerging risks and Signals join the Risks area; Drafted summaries joins Reports; AI assistant joins Administration (for those who configure AI or read its logs); My work gains an AI suggestions tab.

**Backend changes:** none to the API. The sandbox turns AI on (when a model is configured), maps the call-back control to a requirement, takes in three sample regulatory items (labelled as samples), decides one with an issue for the control owner and leaves one in review with AI suggestions, watches three emerging risks with four signals (two tagged by accepted AI suggestions), adds two AI systems with a credit model assessment waiting for the CRO, uploads a call-back log with a fact-extraction suggestion, and runs an evaluation. The UI suite's API now runs on the local stub model (`AI_PROVIDER=stub`).

**Found and fixed by the new checks:**
- Every suggestion card loaded the emerging-risk list, a refused request for anyone without emerging-risk rights; only signal-tag suggestions load it now.
- Promoting an emerging risk with no category failed at the API; the dialog now asks for one.
- An accepted, edited summary showed the original draft (lists don't carry what was applied); the card now loads it.
- Suggested items were laid out in columns; the facts block ran into the next heading; read-only assessment answers were hard to read as disabled radio buttons; counts on the signals chart had fractional gridlines.
- “Check now” buttons' spoken names didn't start with their visible words; quiet buttons on the suggestion cards were just under 4.5:1 contrast.

**Checks:**
- 180 web tests (11 new: highlight and field-name rules, list selection, rights, edited drafts, the regulatory decision rule, assessor separation, the AI switch; all with axe where they render screens).
- UI suite: 51 workflows (8 new for F9) plus the accessibility audit, now covering the F9 screens, a regulatory change, an emerging risk, an AI system, an assessment and a call in both themes.
- Backend sandbox test covers the F9 samples; B9 tests unchanged and passing.
- Preview updated: every F9 screen with the sample suggestions; accepting, asking and changes are switched off there because the preview has no model.
