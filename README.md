# ERM application: backend

Backend for a multi-tenant enterprise risk management (ERM) platform, built **backend-first** to the
[ERM backend blueprint](https://claude.ai/artifact/Kj1EJn1m2ZE49QieYEGvCR). This repository currently
delivers milestone **B1: Foundation**. [docs/b1-status.md](docs/b1-status.md) shows the status of each
blueprint task.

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
| API conventions | `/v1`; RFC 9457 problem+json errors; ETag/If-Match optimistic locking; Idempotency-Key on POST; cursor paging; OpenAPI at `/docs` |

## Run it locally

You need Node 22+ and PostgreSQL 16+ (or Docker).

```bash
npm install
cp .env.example .env          # then edit the secrets

# with Docker: database, migrations and API
docker compose up --build

# or with your own PostgreSQL
createdb erm
npm run db:migrate            # uses DATABASE_OWNER_URL and sets the erm_app password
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
test/               end-to-end suites
docs/               decisions and B1 status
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
