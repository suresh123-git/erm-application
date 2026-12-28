# F11 operator sign-in and console: status (28 Dec 2026)

Code: `src/tenancy/operators.ts`, `src/tenancy/operator.controller.ts`, `src/tenancy/platform.guard.ts`, migration `0024_f11_operators.sql`; `web/src/features/operator`. Decisions: ADR-128..131. Guide: `docs/operator-console.md`.

Suresh chose to add per-person operator sign-in before building the console (28 Dec 2026). The mobile app (UMO-01..04) and device administration (UEN-03) stay skipped for now.

| Task | What | Status |
|---|---|---|
| Operator sign-in (backend) | Operator accounts with viewer, operator and admin roles; tokens with their own audience and a second factor on every request; every platform route checks the role; a hash-chained, append-only audit trail of every change and refused attempt with the person's name; the shared key kept for automation, recorded as the key, and switchable off | Done |
| UPL-01 Tenants | List with status, kind, database and size; create (admin) with the first administrator; suspend and reactivate with a reason (operator); limits, reseed, sandboxes (operator); close and purge with the code typed (admin); the tenant's own trail | Done |
| UPL-02 Databases and moves | Each database with health and tenant count, tenants moving in, each tenant's move history; the move command to copy (moves run from an operations host) | Done |
| UPL-03 DR status and drills | Recovery targets, replica and file copies, drills due by kind, drill history with checks, RPO and RTO against targets; a drill recorded by a signed-in operator carries their name | Done |
| UPL-04 Jobs and health | Databases answering, server version and uptime, latest run of each job, run history with failures only | Done |
| Operators and audit | Operator accounts (admins add, change role, turn off; never their own); the audit trail with plain-language actions and a chain check | Done |

**Backend changes:**
- New: `GET /v1/platform/me`, `GET|POST /v1/platform/operators`, `PATCH /v1/platform/operators/:id`, `GET /v1/platform/audit`, `GET /v1/platform/audit/verify`, `GET /v1/platform/health`.
- Platform routes take an operator bearer token or the shared key. Reads need viewer; reseed, status (except closing), limits, sandboxes and drills need operator; creating, closing and purging tenants and managing operators need admin.
- New settings: `OPERATOR_OIDC_ISSUER`, `OPERATOR_OIDC_AUDIENCE`, `OPERATOR_OIDC_JWKS_URI`, `OPERATOR_MFA_ACR_VALUES`, `WEB_OPERATOR_CLIENT_ID`, `PLATFORM_KEY_ENABLED`, with matching Terraform variables; `/config.json` carries the console's sign-in settings.
- `npm run operator:token` mints development operator tokens.

**Found and fixed along the way:**
- F10a: a newly registered customer key showed no Verify button, because the screen expected the status `registered` where the API says `pending`.
- The console's dates called the staff settings route (refused without a staff session); the console now formats in India Standard Time without it.
- Refused attempts read as if they happened ("Closed the tenant"); they now say "Tried to close the tenant (needs the admin role)".
- The job history listed 200 runs at once; it shows 25 at a time.
- The audit chain hashed missing fields as `null` while the database dropped them, so an entry with such a field would break the chain check; details are now hashed exactly as stored, with a test.
- The preview's sample data needed a staff user for every call, which stopped the console from starting there.

**Checks:**
- Backend: 410 tests pass, 8 of them new for operators (no second factor, tenant tokens, unknown and disabled operators, roles, refusals recorded, the key recorded as the key, secrets kept out of the trail, append-only, own-account and last-admin rules, health, the key switched off).
- Web: 198 tests (8 new for the console and one for the key fix), with axe.
- UI suite: 343 checks pass, including 3 new console workflows (create, suspend, reactivate, close by role; a viewer changes nothing; operators and the chain), the console never calling a staff route, and the accessibility audit over 7 console screens in both themes.
- Preview updated with a platform operator persona; platform changes are switched off there.

**CI:** 9 of 10 checks pass. CodeQL reports one "user-controlled bypass" in `OperatorService.fromAuthorization`: a bearer token is checked as an operator sign-in, and without one the shared key is checked. Neither branch skips authentication, so this reads as a false positive to dismiss on GitHub. The other two CodeQL findings (hashing the key before comparing; test setup sending a key read from a file) were fixed.
