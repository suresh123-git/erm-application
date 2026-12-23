# Frontend handover (API-05, QAP-05)

Everything the frontend team needs to build against the API before the backend is deployed.

## 1. Contract
- **Spec:** `contracts/openapi.v1.json` (OpenAPI 3.0, version 1.0.0-rc.1). It has 150+ operations under `/v1`.
- **Interactive docs:** `GET /docs`; the JSON is at `/docs-json`. Neither is served in production.
- **Compatibility:** CI fails any breaking change against the contract (docs/api-versioning.md). Generate your client from the file; `openapi-typescript` works well with it.

## 2. Two ways to run something
**Mock server.** No database is needed:
```bash
npm run mock            # Prism on http://localhost:4010, answers from the spec
```

**Real API with a sandbox tenant.** Use this for anything stateful:
```bash
docker compose up -d db && npm run db:migrate && npm run build && npm start     # AUTH_MODE=dev
BASE_URL=http://localhost:3000 PLATFORM_API_KEY=... AUTH_DEV_SECRET=... npm run sandbox
npm run token:dev -- <tenantId> cro@<code>                                     # bearer token per user
```

The sandbox includes:
- **Users and roles:** one user for each role (CRO, risk manager, compliance officer, auditor, board member, two risk owners, control tester, employee).
- **Risk data:** six risks with approved inherent and residual scores, a mapped and attested control, and a KRI.
- **Events and reporting:** an incident with a running CERT-In clock, an open issue, and a released board pack.

## 3. Conventions the UI must follow

| Topic | Rule |
|---|---|
| Auth | `Authorization: Bearer <OIDC token>`; the tenant comes from the token. `GET /v1/me` returns the user, `GET /v1/me/permissions` returns object, activity and org scope, for hiding or disabling actions |
| Errors | `application/problem+json` with `code`, `detail` and, on validation, `errors[]`. Show `detail` and map `code` for special flows (`evidence_required`, `clocks_pending`, `commentary_missing`) |
| Concurrency | Every editable record returns an `ETag`. Send it back as `If-Match` on PATCH: 428 if missing, 412 if stale, so reload and merge |
| Retries | Send an `Idempotency-Key` on POSTs that create things or run imports and loads; retries replay the first result |
| Visibility | Records outside the user's scope return 404, not 403. Don't show "no access" pages for them |
| Paging | Lists take `limit` and `cursor` and return `{ items, nextCursor }` where paged |
| Approvals | `GET /v1/inbox` lists the user's open approval steps, including ones they cover as a delegate (`onBehalfOf`); decide with `POST /v1/approvals/{stepId}/decision`. Out-of-office: `POST /v1/delegations` |
| Settings and dates | `GET /v1/tenant/settings` gives the tenant's time zone, fiscal year and current periods (`calendar.quarter`, …). Show dates in that zone and build period pickers from it |
| People | `GET /v1/people?q=` (2+ characters, 20 results) or `?ids=a,b` for names: any signed-in user, for pickers and showing who did what |
| My work | `GET /v1/me/work` lists everything the user holds; admins use `/v1/users/{id}/work`, `/handover` and `/v1/admin/orphaned-work` |
| Notification settings | `GET/PUT /v1/me/notification-preferences`; template list at `/v1/notification-templates` |
| Notifications | `GET /v1/notifications`; each item has a `templateCode` and `payload` for building the message and link |
| Files | Upload with multipart (`POST /v1/documents`); download through `GET /v1/documents/{id}/download-url`, a link valid for 5 minutes |
| Exports | `GET /v1/reports/exports/{type}/{xlsx or pdf}` returns the file; schedules are under `/v1/reports/export-schedules` |
| Imports | Parse .xlsx in the browser, send rows to `POST /v1/imports/json` (dry run), show the report, then `POST /v1/imports/{id}/load` |
| User text | The API returns what users typed, verbatim. Always render it as text; never use `innerHTML` or `dangerouslySetInnerHTML`, or put it into a URL or script. The ZAP scan stores script payloads on purpose to check this |
| Events | Webhook receivers verify `webhook-signature` (Standard Webhooks) and dedupe on `webhook-id` |

## 4. Screens and their main endpoints

| Area | Endpoints |
|---|---|
| Risk register and detail | `/v1/risks`, `/v1/risks/{id}`, `/aggregate`, `/assessments`, `/controls`, `/action-plans` |
| Heatmap | `/v1/reports/heatmap`, `/v1/reports/heatmap/cell` |
| Dashboards | `/v1/dashboards/{cro, risk-owner, control-owner, auditor}` |
| Controls and testing | `/v1/controls`, `/v1/control-matrix`, `/v1/control-tests` |
| Compliance | `/v1/frameworks`, `/v1/compliance/coverage` |
| Incidents | `/v1/incidents/intake`, `/v1/incidents/mine`, `/v1/incidents/{id}`, `/v1/regulatory-clocks/{id}/...` |
| Issues | `/v1/issues`, `/v1/issues/{id}`, `/remediation`, `/validation-request`, `/validation`, `/extensions`, `/v1/issues/ageing` |
| Board | `/v1/board-packs`, `/{id}/commentary`, `/{id}/submit`, `/{id}/release`, `/{id}/pdf` |
| Admin | `/v1/users`, `/v1/roles`, `/v1/role-assignments`, `/v1/org-units`, `/v1/config/*`, `/v1/webhooks`, `/v1/connectors`, `/v1/imports` |

## 5. Sign-off checklist (QAP-05)
- [x] Frontend leads have generated a client from the contract and built one screen against the sandbox (F1, 23 Dec 2026: web/ Home screen; docs/f1-status.md)
- [ ] Design partner has loaded their register through the import API (QAP-04)
- [ ] Legal has reviewed the regulator rules and framework labels (CMP-06)
- [ ] The external penetration test is booked (SEC-01)
- [ ] The business has signed off the backend
