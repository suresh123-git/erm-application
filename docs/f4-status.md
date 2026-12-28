# F4 Controls and compliance: status (23 Dec 2026)

Code: `web/src/features/controls`, `web/src/features/compliance`, `web/src/features/evidence`; queries in `web/src/api/control-queries.ts`. Decisions: ADR-091..094 in `decisions-frontend.md`.

| Task | What | Status |
|---|---|---|
| UCT-01 | Control library (search, unit, status, mine, key controls; operating status per control), create and edit, control page with linked risks (design rating), linked requirements, attestations (period check, reason needed when it didn't operate), tests and evidence; risk and control matrix grouped by risk | Done |
| UCT-02 | Testing: tests list (status, period, overdue), plan a whole period for a tester, test page with method, population, sample size, samples with exceptions, steps, conclusion, save and submit (blocked until every sample and a conclusion are in), sign off or send back by someone else with the consequences spelled out | Done |
| UCM-01 | Frameworks (in force, upcoming, repealed; source and check date), requirement outline with our licensed wording where loaded, coverage for a unit (bar and list: gap, partly covered, covered but untested, covered, doesn't apply) with the controls behind each, applicability decisions with a reason | Done |
| UCM-02 | Evidence requests: asked of me and asked by me, upload and submit in one step, view the evidence, accept or send back with a reason | Done |
| UCM-03 | Evidence on controls and tests: upload with malware-scan result, new versions, download through a signed link, in-browser preview (PDF, images, text; Office files as converted PDF) in a sandboxed frame | Done |

**Backend changes:** `GET /v1/controls/:id/links` (risks, requirements and attestations of a control); `GET /v1/evidence-requests` rows now carry the description, document, response and decision time. Both e2e-tested.

**Fix found during checks:** the API client now bypasses the browser's HTTP cache. ETags follow a record's version, but derived values (a control's operating status, a risk's scores) change without a new version, so a 304 could show stale data.

**Checks:**
- 119 web tests (9 new for F4), axe on every screen tested.
- Screens checked against the sandbox API in light and dark; seven browser flows pass: create a control and link a risk, attest "did not operate" (issue raised, control shown as failing), work and submit a test with an exception, sign it off as someone else, record an applicability decision, upload and submit requested evidence, view and accept it.
- Preview refreshed, now with a compliance officer and a control tester.
