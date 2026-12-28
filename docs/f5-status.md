# F5 Events, reporting, import and go-live: status (23 Dec 2026)

Code: `web/src/features/events`, `web/src/features/reports`, `web/src/features/imports`, `web/e2e`, `src/web-hosting.ts`; queries in `web/src/api/event-queries.ts`. Decisions: ADR-095..098 in `decisions-frontend.md`. Go-live: `docs/go-live-runbook.md`.

| Task | What | Status |
|---|---|---|
| UEV-01 | Report an incident (anyone, in plain words), with the regulator deadlines it starts; my reports | Done |
| UEV-02 | Incidents: list, triage (severity, root cause), regulator clocks with countdown, record a report or mark it not required with a reason, links, raise an issue, close | Done |
| UEV-03 | Issues: list with ageing, remediation actions, ask for validation, independent validation and close, due-date extensions | Done |
| UEV-04 | Loss register (gross, recovered, net per incident) and regulator rules | Done |
| URP-01 | Dashboards for the CRO, control owners and auditors | Done |
| URP-02 | Heat map with drill-down to the risks in a cell | Done |
| URP-03 | Board packs: assemble a frozen pack, commentary per section, send for approval, release, PDF, integrity check | Done |
| URP-04 | Board portal: released packs only, read-only | Done |
| URP-05 | Exports on demand and scheduled exports | Done |
| UMG-01 | Import from a spreadsheet: CSV upload, guessed column matching, dry run with problems per row, load, reconciliation | Done |
| ULV-01 | UI end-to-end suite: the 15 core workflows through the real screens, in CI | Done |
| ULV-02 | Accessibility audit in a real browser: 41 screens and record pages, both themes, WCAG 2.2 AA with colour contrast; every finding fixed | Done |
| ULV-03 | Design-partner pilot | People step: ready to run on staging |
| ULV-04 | Go-live runbook; production image serves the web app with a strict content security policy | Done |

**Backend changes:** `GET /v1/loss-register`; inbox approvals carry the record's title and its risk; the API serves the web build and `/config.json` when `WEB_DIST_DIR` is set (ADR-096). All e2e-tested.

**Found and fixed by the new checks:**
- Approvals in My work said only "Risk", not which one.
- The account menu's spoken name left out the organisation shown on screen; the notification bell's spoken name didn't match its badge; "Add unit" and "Capture value" buttons had spoken names that didn't start with their visible words.
- The avatar initials were just under the contrast minimum in the light theme.
- The board pack PDF failed silently when it couldn't be made; it now says so.
- Board pack and import texts said "1 risks", "1 rows"; an unscored band showed a raw label key.
- Vite inlined small fonts as `data:` addresses, which the strict policy blocks; fonts are now separate files.

**Checks:**
- 128 web tests; 95 backend unit tests; backend e2e for the inbox, loss register and web hosting.
- UI suite: 15 workflows plus 82 accessibility checks pass, both against the dev server and against the production build served by the API with its policy on.
- CI gains `web-e2e` (the UI suite) and `image` (builds the production image and checks it serves the page, its policy, `config.json` and the API).
- Preview refreshed with incidents, issues, losses, dashboards, heat map drill-down, board packs, exports and the import wizard (uploads, imports and downloads are switched off there).
