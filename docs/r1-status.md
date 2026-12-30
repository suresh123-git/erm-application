# R1 redesign: status (30 Dec 2026)

Design: the "Final" page of the Meridian refinement samples canvas. Decisions: ADR-132..135. Code: `web/src/theme/tokens.css`, `web/src/shell`, `web/src/ui`, `web/src/features/admin/AdminLayout.tsx`, `web/src/features/risks/Register.tsx`, `web/src/pages/Home.tsx`; backend `src/iam/admin-summary.controller.ts`, `src/audit/audit.controller.ts`, `src/analytics`.

Suresh asked to apply the review's fixes, redesign the application and then build the mobile app (30 Dec 2026). He chose React Native with Expo for mobile, to be built now and published later. This PR is the web redesign; mobile follows.

| Area | What changed | Status |
|---|---|---|
| Tokens and type | Same names, new values: glass, backdrop, edge; severity steps (Low outline to Critical solid); warning amber; info; page titles 40px and sections 24px serif, smaller headings sans; 8px buttons and fields, 14px surfaces | Done |
| Status chip | One chip: square marker for severity, round dot for state; 28 state chips across modules now use the status form; a scoped fix for a recipient-list rule that was overriding every chip | Done |
| Shell | Glass sidebar in five groups (Workspace, Risk management, Assurance, Extended, Settings), an icon on every link, neutral My work badge, collapse to icons (remembered), links scroll above a fixed profile; glass top bar with a breadcrumb | Done |
| Header pattern | Area sections are tabs under the page title (all 16 area layouts, through CSS); Administration keeps a slim section list on its inner pages | Done |
| Administration | Overview with real counts linked to their sections, a "not set up yet" note for objectives, recent configuration changes from the audit trail, "Find a setting", cards grouped by purpose with icons and one fact each | Done |
| Risk register | Saved views in ink, one View options menu (save view, row density remembered), Assess link on unscored risks that opens the Assessments tab, header row stays in view on wide screens, filters on one row | Done |
| Home | Stat cards link to the filtered view behind each number; owned-risk change since the last month-end snapshot; neutral risk map with distinct dot colours, dark edges and a colour key | Done |

**Backend (read only, no logic changes):** `GET /v1/admin/summary`, `GET /v1/audit/config-changes?limit=`, `GET /v1/analytics/my-trend`; month-end risk snapshots now record the owner's id (not exposed as a report field); migration `0025_r1_admin_overview.sql` adds an index for the change feed.

**Not in R1:** "Next review" dates in the register (the API has no review date per risk); a column chooser; a "Due this week" list on Home (Needs you already lists items due within 14 days).

**Checks:** web unit tests 206; UI workflows and accessibility audit (WCAG 2.2 AA, both themes) pass; backend tests for the new endpoints (summary visibility, field names without values, snapshot trend) and the permission matrix.

## Sign-in redesign (follow-up)
- **Screens:** sign in, finishing sign-in, sign-in failed, signed out, session ended, and four "can't open the workspace" screens (not added yet, turned off, second factor needed, workspace paused), all on one glass panel; development sign-in uses it too.
- **Says where you're going:** workspace name, "Continue with <provider>", and that the password and second factor stay with the provider. Set in `config.json`: `"workspace": { "name": "...", "provider": "Microsoft Entra ID", "help": "it-help@..." }` (all optional, public values only).
- **Backend:** the auth guard returns `user_not_provisioned`, `user_inactive`, `tenant_inactive` and `mfa_required` instead of generic codes; permission refusals still return `forbidden`.
- **Also:** the sidebar's scrollbar shows only on hover, with a fade at the end of the list.
- **Checks:** 2 new backend tests, 2 new web tests (208 pass), axe clean on every sign-in screen in both themes on desktop and phone; the CI accessibility audit now includes `/signin`, `/signin?reason=expired` and `/signed-out`.
