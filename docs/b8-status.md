# B8 Quantification, interdependency and analytics: status against the backend blueprint

Task IDs match the tracker in the [ERM backend blueprint](https://claude.ai/artifact/Kj1EJn1m2ZE49QieYEGvCR).
Updated 22 Dec 2026. Migration `0021_b8_quant_graph_analytics.sql`.

## Risk quantification (QNT)

| Task | Status | What exists |
|---|---|---|
| QNT-01 Scenario inputs: frequency and magnitude ranges | Done | Scenarios per risk with PERT frequency, lognormal (90% interval) or PERT magnitude, an optional cap, rationale and data sources; approval by someone else after a run (ADR-062) |
| QNT-02 Monte Carlo engine and loss exceedance curves | Done | Seeded engine; percentiles, tail mean, exceedance curve; stored runs replayable exactly |
| QNT-03 Aggregation with stated correlation assumptions | Done | Portfolios with per-pair correlations and reasons, consistency check, Gaussian copula, diversification benefit (ADR-063) |
| QNT-04 Model documentation and back-testing | Done | `GET /v1/quant/model`; back-test against booked losses with Kupiec's test and a frequency check |

## Interdependency and correlation (COR)

| Task | Status | What exists |
|---|---|---|
| COR-01 Risk relationship graph | Done | Causes, amplifies and correlates edges with strength; causal loops refused; neighbourhood and full-graph views (ADR-064) |
| COR-02 Bow-tie graph API | Done | Causes and consequences with control barriers, last test results, upstream and downstream risks, indicators, gaps |
| COR-03 Concentration analysis | Done | Shared controls, vendors and assets ranked by share and HHI, with single-point-of-failure flags |

## Analytics store and report engine (DWH)

| Task | Status | What exists |
|---|---|---|
| DWH-01 Analytics store fed by change data capture | Done | Change-log cursor, incremental refresh of six datasets, nightly full refresh, status and lag (ADR-065) |
| DWH-02 Report definition and query engine API | Done | Columns, filters, group-by, measures, sorting and limits; whitelisted fields only; saved and shared reports scoped to each viewer |
| DWH-03 Cross-period trend analytics | Done | Month-end and on-demand snapshots; trends per period and group, with change from the previous period |

## Permissions added
QUANT (CHANGE, APPROVE, RUN, DISPLAY) and REPORT/DESIGN. Risk managers write and run scenarios. The CRO approves them. Auditors can display them.

## Tests
`src/quant/engine.spec.ts`, `test/b8-quant-graph.e2e.test.ts`, `test/b8-analytics.e2e.test.ts`.
