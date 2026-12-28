# F1 Frontend foundation: status (23 Dec 2026)

Code: `web/`. Decisions: ADR-078..082 in `decisions-frontend.md`. Plan and tracker: the ERM frontend blueprint, module UFN.

| Task | What | Status |
|---|---|---|
| UFN-01 | Project setup: React, TypeScript, routing, CI job `web`, Storybook | Done |
| UFN-02 | Design tokens and component library: buttons, fields, table, dialog, tabs, severity chip, stats, meter, sparkline, banner, menu, toasts, risk terrain | Done |
| UFN-03 | App shell: navigation rail filtered by permissions, global search (risks and controls), tenant and user in the account menu, mobile drawer | Done |
| UFN-04 | Sign-in with OIDC (PKCE), silent renewal, sign-out; development sign-in; session-ended dialog | Done in code; live check against the tenant IdP is pending (no IdP in this environment) |
| UFN-05 | Typed API client generated from the contract, with the handover conventions | Done (response shapes declared in the app, see ADR-079) |
| UFN-06 | Permission-aware rendering from `/me/permissions` | Done |
| UFN-07 | Metadata-driven custom fields | Done |
| UFN-08 | Accessibility baseline and i18n | Done: axe checks in tests, contrast tests for both themes, skip link, landmarks, keyboard tabs and search, 44 px targets, reduced motion; English catalogue |
| UFN-09 | Error, empty and loading patterns | Done |
| UFN-10 | Design direction approved | Done (Suresh, 23 Dec 2026) |
| UFN-11 | Banners for service states | Done: busy, workspace moving, key unavailable, maintenance, offline |
| UFN-12 | Light and dark themes | Done: light default, System and Dark in the account menu, saved per user |

**First screen:** Home ("Good morning, …") reads `/me`, `/dashboards/risk-owner`, `/inbox` and `/reports/heatmap`, and was checked against a sandbox tenant on a local API in both themes and at phone width. Other areas show a "comes next" page naming their milestone.

**Tests:** 84 in `web/` (unit, component, page and app tests, with axe; 42 of them contrast checks).

## Run it
```bash
# API with a sandbox tenant (see docs/handover.md), then:
cd web && npm install
npm run dev                       # http://localhost:5173, /v1 proxied to http://localhost:3000 (ERM_API_URL to change)
(cd .. && npm run token:dev -- <tenantId> cro@<code>)   # paste the token on the sign-in page
npm run storybook                 # component library, light and dark from the toolbar
```
`public/config.json` sets `authMode` (`dev` locally, `oidc` everywhere else) and the identity provider.

## Follow-ups (not in F1)
- **Backend contract:** add response schemas and query parameters to the OpenAPI spec (ADR-079).
- ~~Backend: let any signed-in user read custom field definitions~~: not needed; forms use `/v1/metadata/{objectType}`, which any signed-in user may read (ADR-086).
- **Backend:** a cross-object search endpoint; search uses the risk and control lists for now.
- **Hosting:** serve `web/dist` and `/v1` from one origin with security headers (CSP `default-src 'self'`, no inline scripts needed); part of the F5 go-live work.
- ~~Bundle~~: route-level splitting added in F2 (main bundle 363 kB).
- **i18n:** Hindi catalogue once the screens' wording settles.
