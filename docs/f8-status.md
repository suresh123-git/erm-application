# F8 Quantification, risk graph and analytics screens: status (27 Dec 2026)

Code: `web/src/features/quant`, `web/src/features/graph`, `web/src/features/analytics`, `web/src/ui/Charts.tsx`, `web/src/forms/RiskSearch.tsx`; queries in `web/src/api/analytics-queries.ts`. Decisions: ADR-109..114 in `decisions-frontend.md`.

| Task | What | Status |
|---|---|---|
| UAN-01 | Loss scenarios: list, new scenario (from the Quantification area or a risk’s Loss estimates tab) with frequency and size ranges, lognormal or PERT, optional cap, reasons and sources; run with a chosen seed; expected, 1-in-20 and 1-in-100-year losses, average of the worst 1%, chance of any loss; loss exceedance curve with table view; runs with replay; approve (not by the author, only after a run), change (back to draft), retire; back-test against booked losses with the verdict, the Kupiec test and the observed frequency | Done |
| UAN-02 | Risk network: drawing and list of causes, makes-worse and tends-to-happen-with links; link and unlink risks; loops refused; most influential risks; Related risks tab on each risk | Done |
| UAN-03 | Report designer (rows or totals, filters, group-by, totals, sort, limit), run, CSV download, save and share; saved reports, run, change, copy to the designer, delete | Done |
| UAN-04 | Portfolios: choose scenarios in one currency, state correlations with reasons, check they can hold together, run; combined losses, diversification benefit, each scenario alone and together; model card | Done |
| UAN-05 | Bow-tie on each risk: causes and consequences with their barrier controls and last results, gaps marked, add and change items, controls not yet placed, linked risks and indicators. Concentration of controls, suppliers and systems with share of links, index and single points of failure | Done |
| UAN-06 | Trends across month-end snapshots (count, sum or average, split by a field), with legend, line labels and table; data status with refresh and snapshot for report designers | Done |

**Navigation:** Quantification joins More areas; Risk network and Concentration join the Risks area; Saved reports, Report designer, Trends and Data status join Reports. Risk pages gain Bow-tie, Related risks and Loss estimates tabs.

**Backend changes:** none to the API. The sandbox gains three scenarios (two approved by the CRO, one in draft), a portfolio with two stated correlations, four risk links, a bow-tie on the fraud risk with two gaps, a booked fraud loss for back-testing, three saved reports (two shared) and month-end snapshots for the last two months and today.

**Found and fixed by the new checks:**
- The bow-tie dialog’s title field was labelled “Bow-tie” (it reused the section heading’s text).
- In Totals mode with nothing chosen, the designer asked for a column instead of a total.
- Network circles had visible text missing from their spoken names; the drawing text now sits outside the link.
- Return-period labels on the loss curve overlapped; line-end labels on trends overprinted when two groups shared a value; count axes showed fractional steps.
- “Influence” was described as a number of linked risks; it is a strength-weighted count of what a risk sets off, and now says so.

**Checks:**
- 169 web tests (15 new: scenario and correlation rules, definition checks, safe CSV, layout, chart helpers; screens for approval separation, bow-tie gaps, designer, trends, network, all with axe).
- UI suite: 43 workflows (8 new for F8) plus the accessibility audit, which now covers every F8 screen, three risk tabs and the run dialog in both themes: 243 passed.
- Backend sandbox test covers the F8 samples, including a back-test.
- Preview updated: every F8 screen for the risk manager and the CRO. The report designer runs in the browser over a copy of each dataset; simulations, saving and changes are switched off there.
