# ERM application: backend

Backend for a multi-tenant enterprise risk management (ERM) platform, built **backend-first** to the
[ERM backend blueprint](https://claude.ai/artifact/Kj1EJn1m2ZE49QieYEGvCR). Delivered so far:

- **B1 Foundation:** [docs/b1-status.md](docs/b1-status.md)
- **B2 Risk core:** [docs/b2-status.md](docs/b2-status.md)
- **B3 Controls and compliance:** [docs/b3-status.md](docs/b3-status.md)
- **B4 Incidents, issues and reporting:** [docs/b4-status.md](docs/b4-status.md)
- **B5 Integration, hardening and handover:** [docs/b5-status.md](docs/b5-status.md). Frontend team: start with [docs/handover.md](docs/handover.md)

**Stack:** NestJS 12 (ES modules) · TypeScript 6 · PostgreSQL 16+ · Vitest · zod · jose

## What B1 gives you

| Area | What exists |
|---|---|
| Multi-tenancy | `tenant_id` leads every key; PostgreSQL row-level security is **forced** on every tenant table; the API runs as `erm_app`, which cannot bypass it |
| Identity | OIDC bearer tokens (JWKS discovery), or HS256 tokens for local development only; users provisioned per tenant |
| Authorization | Permission = object + activity (SAP-style); roles; assignments scoped to an org unit, optionally including children; `/v1/me/permissions` for the UI |
| Segregation of duties | Nobody can assign roles to themselves or approve their own request |
| Audit | Change documents (header and field-level old/new values) in the same transaction as every change; a per-tenant SHA-256 hash chain; append-only at the privilege and trigger level; verification API; nightly verification and anchoring |
| Configuration | Number ranges (gap-free, concurrency-safe), custom fields with validation, a `/v1/metadata/{objectType}` endpoint for metadata-driven forms |
| Workflow | State-machine engine with approval steps, approver scope by org unit, SLA timers with an overdue sweep, a work inbox, in-app notifications |
| Risk register (B2) | Org-scoped visibility, R-numbering, approval to go live, filters by taxonomy branch and org subtree, aggregate detail call, bulk update, duplicate warnings, saved views, central templates |
| Scoring (B2) | Configurable, versioned profiles (matrix lookup, product or weighted); inherent, residual and target assessments pinned to a profile version; overrides need a reason; approved scores posted to an append-only ledger; band escalation; campaigns |
| Appetite, treatment, actions, KRIs (B2) | Appetite per org unit and category with second-person approval and automatic breach detection; treatment decisions approved by risk managers; numbered action plans with overdue reminders; KRIs and KCIs with RAG, persistent-breach escalation, API and CSV feeds |
| Controls and testing (B3) | Control library (C-numbers), risk mapping with design rating, attestations, test plans with frequency-based samples, independent testers, reviewer sign-off, failures raise issues, effectiveness roll-up per risk, risk-control matrix |
| Compliance (B3) | Cross-tenant framework catalog with an India pack and global structures (labelled law, direction, guidance or voluntary, pending legal review); common-control mapping; applicability from org entity types with reasoned overrides; coverage-gap report |
| Evidence (B3) | Uploads with type allowlist, malware scanning port, SHA-256 hashes checked on every download, versions, short-lived signed download links, evidence requests, retention rules and legal hold |
| Issues (B3, extended in B4) | One issue model; failed tests, "not operating" attestations, persistent KRI breaches and incidents raise issues automatically, one open issue per source. Remediation actions, closure only after independent validation, extension approvals, ageing buckets |
| Incidents (B4) | Intake open to every employee; occurred, detected and aware times; triage with If-Match; links to realised risks and failed controls; append-only loss ledger (gross, recoveries, provisions); regulator clocks (CERT-In 6 h, RBI 6 h, DPDP 72 h, GDPR 72 h, tenant-editable) timed from awareness, with warnings and overdue sweeps; closure blocked until every clock is resolved |
| Reporting (B4) | Layered views (basic, composite); likelihood-by-impact heatmap with cell drill-down; CRO, risk-owner, control-owner and auditor dashboards; XLSX and PDF exports with formula-injection guard; scheduled exports built per recipient with their own visibility |
| Integration (B5) | Transactional event outbox and pull feed; signed webhooks with retries; Jira connector; HRIS user feed; encrypted integration secrets; SSRF-safe outbound calls |
| Import (B5) | CSV or JSON rows with mapping templates; dry-run report with duplicates and errors; one-time load through the normal create path; reconciliation |
| Hardening (B5) | Contract check against `contracts/openapi.v1.json`; CodeQL, gitleaks, dependency review, ZAP API scan; backup drill; performance test at 10k risks / 1M scores; security-event retention |
| Production safety (B5) | Jobs run once across servers; statement, lock and idle timeouts; deadlock retry; 503 or 409 answers clients can act on; shared per-user and per-tenant rate limits; storage quota; `/metrics`; OpenTelemetry tracing; liveness, readiness and graceful drain (docs/runbooks/operations.md) |
| People and tenants (B5) | Email (SMTP), Teams and Slack, daily digests and preferences; approval delegation; leaver handover and DPDP erasure; tenant time zone and fiscal year; tenant suspension, export, closure and purge; sign-in events; KRI limits in appetite; scheduled profiles; route × role permission matrix test |
| Board packs (B4) | Frozen, SHA-256-hashed quarterly snapshots; commentary per section; CRO approval workflow; release to a read-only board role; server-side PDF |
| API conventions | `/v1`; RFC 9457 problem+json errors; ETag/If-Match optimistic locking; Idempotency-Key on POST; cursor paging; OpenAPI at `/docs` |

## Run it locally

You need Node 22+ and PostgreSQL 16+ (or Docker).

```bash
npm install
npm run env:init              # creates .env with fresh random secrets (git-ignored)

# with Docker: database, migrations and API
docker compose up --build

# or with your own PostgreSQL
createdb erm
npm run db:migrate            # reads .env: DATABASE_OWNER_URL, and sets the erm_app password
npm run build && npm start    # http://localhost:3000/docs
```

Create a tenant and its first administrator, then mint a development token:

```bash
curl -X POST localhost:3000/v1/platform/tenants \
  -H "x-platform-key: $PLATFORM_API_KEY" -H 'content-type: application/json' \
  -d '{"code":"acme","name":"Acme Ltd","admin":{"idpSubject":"admin-1","email":"admin@acme.test","name":"Asha"}}'

npm run token:dev -- <tenantId> admin-1
curl localhost:3000/v1/me -H "authorization: Bearer <token>"
```

On Windows PowerShell, set environment variables with `$env:NAME="value"` before running the scripts.

### Secrets

No key or password is written anywhere in the repository, including tests and CI:

- **Your machine:** `npm run env:init` writes `.env` (file mode 600, git-ignored) with a new random value for every secret. The npm scripts and `docker compose` read it. `npm run env:init -- --force` rotates them all.
- **Tests:** each run generates its own keys (`vitest.config.ts`).
- **CI:** the scan job generates one-off keys and masks them in the log; its database needs no password.
- **Shared and production environments:** no `.env` file. The platform injects every secret as an environment variable from the secrets manager (`docs/runbooks/operations.md`).
- The API refuses to start if a secret still holds a template value such as `change-me`, and gitleaks runs on every pull request with no allowlist.

## Tests

```bash
npm test              # all tests
npm run test:unit     # pure logic, no database
npm run test:e2e      # needs PostgreSQL on localhost:5432 as postgres (TEST_DB_* variables override)
```

The end-to-end suite recreates the `erm_test` database, applies every migration, and checks:

- **Tenant isolation:** every table with `tenant_id` must have forced RLS and the tenant policy. The suite also tries cross-tenant reads and writes through SQL and the API.
- **Permissions:** org scoping, segregation of duties, and system-role protection.
- **Audit:** the change log is append-only, and tampering with it is detected.
- **Workflow:** routing, approval, withdrawal, and SLA escalation.
- **Configuration:** number ranges under concurrency, custom fields, metadata, and idempotency.
- **Risk, controls, compliance and evidence (B2, B3):** scoring golden cases, approvals, effectiveness roll-up, coverage, file integrity.
- **Incidents and reporting (B4):** regulator clocks and sweeps, append-only losses, issue validation rules, heatmap scope, exports and immutable board packs.
- **Integration and acceptance (B5):** the 15 core workflows end to end, webhook signatures and retries against a live receiver, Jira sync, HRIS feed rails, imports and reconciliation, the sandbox seeder, retention limits.

`npm run contract:check` fails on breaking API changes; `npm run contract:update` records additive ones.

## Layout

```
db/migrations/      ordered SQL migrations (never edit an applied one; the runner checks checksums)
scripts/            migrate.ts, dev-token.ts
src/common/         config, request context, errors, paging, ETags, idempotency
src/database/       Db: every transaction binds app.tenant_id before running
src/tenancy/        platform API: tenant bootstrap
src/iam/            auth guard, token verification, authorization, users, roles, assignments, org units
src/audit/          change documents, hash chain, anchors, security events
src/customizing/    number ranges, custom fields, metadata
src/workflow/       state machines, approvals, inbox, SLA sweep
src/notifications/  in-app notifications, mailer port
src/risk/           taxonomy, objectives, risks, scoring engine, assessments, appetite, treatment, actions, indicators
src/controls/       control library, risk mapping, attestations, control testing, effectiveness
src/compliance/     framework catalog, requirement mapping, applicability, coverage
src/evidence/       documents, versions, storage and scanner ports, signed downloads, requests, retention
src/issues/         issues: remediation, validation, extensions, ageing
src/incidents/      incident intake and investigation, loss ledger, regulator clocks
src/reporting/      heatmap, dashboards, exports and schedules, board packs, PDF and XLSX renderers
src/integration/    event outbox, webhooks, connectors (Jira), HRIS feed, secret box, outbound URL policy
src/imports/        CSV parser, import templates, validation, load, reconciliation
src/sandbox/        sandbox tenant seeder (also npm run sandbox)
src/contract/       OpenAPI breaking-change detector
contracts/          released API contract (openapi.v1.json)
src/work/           open work per person, handover, erasure
src/ops/            job runner, metrics, rate limits, health and shutdown
src/tracing.ts      OpenTelemetry bootstrap (node --import ./dist/tracing.js)
ops/                backup drill, performance test and their latest reports
test/               end-to-end suites
docs/               decisions and per-milestone status
```

## Rules for adding a module (B2 onwards)

1. **Every table**
   - Starts with `tenant_id uuid NOT NULL REFERENCES tenant(id)`.
   - Has its primary key as `(tenant_id, id)` and foreign keys that include `tenant_id`.
   - Ends its migration with `SELECT app_enable_tenant_rls('<table>');`. The isolation test fails the build otherwise.
2. **Data access** goes through `Db.tx()` (or `txAs()` for jobs), never through the pool directly.
3. **Every write**
   - Calls `AuditService.record()` in the same transaction.
   - Updates use `version` and If-Match.
4. **Permissions:**
   - New permission objects are added in a migration (`permission` table) and in `src/iam/permissions.ts`.
   - Routes declare `@RequirePermission`.
   - Org-scoped checks call `AuthzService.assert(..., { orgUnitId })`.
5. **Human numbers** such as R-000123 come from `NumberRangeService.next()`.
6. **Custom fields** live in an `ext jsonb` column, validated with `CustomFieldService.assertValid()`.
7. **Approvals:** register a `WorkflowDefinition` and call `WorkflowService.start()`.
8. **Metadata:** add the object's standard fields to `STANDARD_FIELDS` so forms stay metadata-driven.
9. **Workflow side effects** run in `WorkflowRegistry.onEnter()` hooks, inside the transition's transaction.
10. **Tenant defaults** (roles, taxonomy, profiles, number ranges) go in `TenantSeedService`, which must stay idempotent. Run `POST /v1/platform/tenants/{id}/seed` after upgrades.
