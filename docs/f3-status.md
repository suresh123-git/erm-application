# F3 Risk area: status (23 Dec 2026)

Code: `web/src/features/risks`, queries in `web/src/api/risk-queries.ts`. Decisions: ADR-087..090 in `decisions-frontend.md`.

| Task | What | Status |
|---|---|---|
| URK-01 | Register: filters kept in the URL (search, unit, category, residual band, status, sort), quick views (all, mine, critical, drafts), saved views (own or shared, delete), server-side sort with "Show more" paging, select rows and change owner or category in bulk (skipped rows reported) | Done |
| URK-02 | Risk page: score track (inherent, residual, target on one scale with the appetite tolerance marked), above-appetite banner, exposure in ₹, edit, submit for review, retire with reason, new assessment, treatment proposal (hidden while one waits for approval), tabs for overview, assessments, controls, indicators (trend lines), actions (add, overdue shown) and history | Done |
| URK-03 | Create and edit: template pick, similar-risk warning while typing the title, causes and effects with kinds, linked objectives, custom fields; saves a draft | Done |
| UAS-01 | Assessment form: a card per scored dimension with each level's description, rationale per dimension, live score from the API's own engine, band override with a reason, exposure in ₹, save progress and submit (If-Match) | Done |
| UAS-02 | My assessments and campaigns: create (scope, kind, due date), launch with confirmation, progress and overdue counts. New endpoint `GET /v1/assessment-campaigns` | Done |
| UAS-03 | Appetite: each approved statement metered against the worst residual in scope, draft statements with approve (segregation of duties enforced by the API), open breaches | Done |
| UAS-04 | Scoring profile editor | Done in F2 (Administration › Scoring) |
| UAC-01 | Actions board (to do, under way, done), mine or everyone's, update status and percent, completion note, evidence rule explained | Done |
| UAC-02 | Indicator cards with RAG, limits, 12-period trend line; capture a value; create an indicator | Done |

**Backend change:** `GET /v1/assessment-campaigns` (campaigns with total, done and overdue counts), with an e2e test.

**Checks:**
- 110 web tests (10 new for the risk area), axe on every screen tested; appetite rule unit-tested against the API's order (nearest unit, then nearest category, then all categories).
- Screens checked against a local API with the sandbox tenant in light and dark; seven browser flows pass: create and submit a risk, launch a campaign, complete an assessment (score preview, override check, save, submit), bulk change owner and save a view, capture an indicator value, update an action, add an action on a risk page.
- Preview artifact refreshed with risk-area sample data for all four people.
