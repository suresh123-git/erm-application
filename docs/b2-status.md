# B2 Risk core: status against the backend blueprint

Task IDs match the tracker in the [ERM backend blueprint](https://claude.ai/artifact/Kj1EJn1m2ZE49QieYEGvCR).
Updated 21 Dec 2026.

| Task | Status | What exists / what is left |
|---|---|---|
| ORG-01 Org hierarchy with validity dates | Done | Built in B1 (materialized path, valid_from/valid_to) |
| ORG-02 Objectives linked to org units | Done | Hierarchy, owner and period; risks link to objectives |
| ORG-03 Risk taxonomy, seeded and editable | Done | 7 enterprise categories plus the 7 Basel II operational event types (ADR-011); tree API with depth and code path |
| ORG-04 Driver and impact categories with units | Done | Seeded and maintainable; impact units: currency, count, days, rating |
| ORG-05 Org and taxonomy APIs with tree queries | Done | |
| RSK-01 Risk entity, numbering, lifecycle | Done | R-000001 numbering; draft → in review → active (approved by a risk manager) → retired |
| RSK-02 Templates distributed to org units | Done | Central templates create draft risks per target unit, with the caller's permissions checked per target |
| RSK-03 Drivers, impacts, objectives, owners | Done | |
| RSK-04 Register query, saved views, bulk update | Done | Filters by status, taxonomy branch, org subtree, owner, residual band and text; sorting; saved views (private or shared); bulk update with per-record results |
| RSK-05 Risk aggregate API | Done | One call returns the risk, children, current scores, assessments, actions, indicators, open breaches, treatment, workflow and history |
| RSK-06 Duplicate detection | Done | Trigram title similarity, limited to risks the user may see |
| ASM-01 Versioned scoring profiles | Done | Matrix, product or weighted; validated definition; immutable once active (ADR-009) |
| ASM-02 Inherent, residual, target pinned to a version | Done | |
| ASM-03 Score ledger | Done | Append-only, with a current-score view (ADR-010) |
| ASM-04 Campaigns and RCSA | Done | Launching creates a draft assessment per active risk in scope, assigned to the owner; tracks progress and overdue items |
| ASM-05 Assessment APIs with rationale, override, approval | Done | An override needs a reason and keeps the computed band; approval goes through a risk manager |
| ASM-06 Golden-dataset scoring tests | Done | `src/risk/scoring.spec.ts` |
| APP-01 Appetite per org unit and category | Done | Most specific statement wins: nearest unit, then nearest category |
| APP-02 Tolerance bound to scores and KRIs | In progress | Bound to residual scores. Left: tolerance on KRI values |
| APP-03 Breach detection and escalation | Done | Breach opened and resolved automatically; risk managers and owner notified; approval needs a second person |
| APP-04 Appetite-versus-actual API | Done | `GET /v1/appetite/status` |
| TRT-01 Treatment decision with approval | Done | |
| TRT-02 Action plans with evidence rules | Done | Evidence is a completion note until document management arrives (B3 EVD) |
| TRT-03 Overdue reminders | Done | Daily, once per action per day |
| TRT-04 Action plan APIs for board views | Done | `groupBy=status` |
| KRI-01 KRIs and KCIs with thresholds | Done | |
| KRI-02 Manual, API and CSV capture | Done | Row-level results; corrections audited |
| KRI-03 Breach alerts, issues, escalation | In progress | Amber and red alerts, plus persistent-breach escalation after 3 periods. Left: raise an issue automatically (needs B4 ISS) |
| KRI-04 Indicator time-series API | Done | |
