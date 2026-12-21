# Performance (QAP-02)

**Scenario:** one tenant with 10,000 risks over 20 org units, 1,000,000 score-ledger rows, 20,000 approved assessments, 3,000 issues, 1,000 KRIs with 12 monthly values, and 300 incidents with losses. The database also held a second tenant of the same size, which tests isolation under load.

**Method:**
- `ops/perf/seed.sql` loads the data and `ops/perf/run.ts` times requests through the API.
- Each request runs 20 times after 2 warm-up runs. The export runs 3 times and the board pack once.
- Environment: a 2-core cloud workspace with PostgreSQL 16 and the API on the same machine.
- These numbers are a lower bound for production hardware, not a sizing.

**Target:** p95 under 500 ms for reads, and under 10 s for a full export.

## Result (21 Dec 2026, after ADR-028)

| Request | Runs | p50 ms | p95 ms | max ms | Size KB |
|---|---|---|---|---|---|
| Risk list, first page (tenant-wide) | 20 | 8 | 11 | 11 | 27 |
| Risk list, first page (one unit) | 20 | 8 | 12 | 12 | 27 |
| Heatmap, residual (tenant-wide) | 20 | 135 | 173 | 173 | 2 |
| Heatmap, residual (one unit) | 20 | 106 | 143 | 143 | 2 |
| Heatmap cell drill-down | 20 | 99 | 132 | 132 | 116 |
| CRO dashboard | 20 | 168 | 230 | 230 | 3 |
| Risk-owner dashboard | 20 | 5 | 7 | 7 | 0 |
| Issue ageing | 20 | 5 | 7 | 7 | 0 |
| Risk register export, XLSX (10k rows) | 3 | 594 | 659 | 659 | 687 |
| Board pack assembly (freeze) | 1 | 92 | 92 | 92 | 3 |

Every target is met.

## What changed to get there

| Request | Before (p50) | After (p50) |
|---|---|---|
| Risk list, first page | 1,460 ms | 8 ms |
| Heatmap, tenant-wide | 1,137 ms | 135 ms |
| CRO dashboard | 2,139 ms | 168 ms |
| Board pack freeze | 1,818 ms | 92 ms |

Three causes, all fixed:
1. **Current scores.** The current-score view ran `DISTINCT ON` over the whole ledger. It is now a table maintained by trigger (ADR-028).
2. **Scope check.** The org-scope predicate ran once per row. It is now computed once per query.
3. **Heatmap.** The heatmap sent one row per risk to the API. It now aggregates per cell in the database.

## Re-run
```bash
BASE_URL=http://localhost:3000 PLATFORM_API_KEY=... AUTH_DEV_SECRET=... DATABASE_OWNER_URL=... \
  node --experimental-strip-types ops/perf/run.ts
```
