# Decisions log

Short architecture decision records. Newest last.

## ADR-001 Modular monolith on NestJS 12 and PostgreSQL
**Decision:** One deployable NestJS application with strict module boundaries, on PostgreSQL.

**Why:**
- It delivers Phase 1 faster than microservices.
- Modules talk through services and, later, an event outbox, so heavy parts (analytics, AI, integrations) can split out without rewrites.
- The blueprint left NestJS or Spring Boot open; NestJS was chosen on 21 Dec 2026.

## ADR-002 Isolation by forced row-level security
**Decision:**
- Pooled tenancy.
- `tenant_id` leads every key.
- `FORCE ROW LEVEL SECURITY` with one `tenant_isolation` policy per table.
- A non-owner runtime role (`erm_app`, NOBYPASSRLS).
- Every transaction runs `set_config('app.tenant_id', …, true)`.

**Why:**
- A missing WHERE clause cannot leak data.
- The pattern mirrors SAP's client field (MANDT).
- A CI test fails if any tenant table lacks the policy.

**Later:** a dedicated-database tier (blueprint ENT-01) for regulated tenants.

## ADR-003 Plain SQL migrations and the pg driver, no ORM
**Decision:** Hand-written SQL migrations, applied in order with checksums; queries through `pg` with parameters.

**Why:**
- RLS policies, triggers, privileges and partial indexes are first-class in SQL and awkward in ORMs.
- Rows are camel-cased on read.

**Revisit:** if query-building volume grows, a typed builder such as Kysely can sit on the same `Db` layer.

## ADR-004 Change documents with a hash chain
**Decision:**
- A header (`change_log`) and field items (`change_log_item`), the SAP CDHDR/CDPOS pattern, written in the business transaction.
- Each entry's hash = sha256(previous hash + canonical entry). A per-tenant advisory lock orders the chain.
- The tables are append-only twice over: privileges revoked from `erm_app`, and a trigger for every role.
- A nightly job verifies the chain, then anchors the head to storage. The local adapter is file-based; production should use S3 Object Lock in compliance mode.

**Why:** Audit evidence must be complete and tamper-evident.

## ADR-005 Authorization: object + activity, scoped by org unit
**Decision:**
- A permission is an object code plus an activity (SAP authorization-object style).
- Roles bundle permissions. Assignments carry an org-unit scope with optional children, matched by materialized path.
- Route-level checks use `@RequirePermission` with a scope requirement (`tenant` or `any`). Record-level checks pass an `orgUnitId`.

**Why:** It matches how enterprises delegate risk administration by entity and business unit.

**Later:** if relationship rules grow (record sharing, delegation), consider OpenFGA.

## ADR-006 Workflow engine: database state machine first
**Decision:**
- Definitions are versioned code. Instances, steps and SLA timers live in PostgreSQL; a scheduled sweep escalates overdue steps.
- B1 delivers this in place of a Temporal integration (blueprint WFL-01 remains in progress).

**Why:**
- Approval flows are short, human-paced and transactional with the business record.
- A durable engine is worth adding when long-running integrations and retries arrive (B5, B6).

## ADR-007 Validation with zod, contract with OpenAPI
**Decision:**
- Request bodies are validated with zod schemas.
- The same schemas are emitted as OpenAPI via `z.toJSONSchema`.
- CI uploads `openapi.json` on every build, which is the contract the frontend will generate its client from.

## ADR-008 Authentication: OIDC; SAML and SCIM through the identity provider
**Decision:**
- The API accepts only OIDC bearer tokens (RS256, PS256 or ES256 via JWKS discovery). HS256 is allowed only when `AUTH_MODE=dev`, which production configuration refuses.
- SAML customers connect through an IdP broker that issues OIDC tokens.
- MFA is enforced at the IdP.
- SCIM provisioning is a separate endpoint set (blueprint IAM-02, not started).
