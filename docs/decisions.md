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

## ADR-009 Scoring profiles stored as one validated, versioned definition
**Decision:**
- A profile's scales, bands and method (matrix lookup, product or weighted) are one JSON definition, validated by zod: no gaps or overlaps between bands, and a matrix size that matches the scales.
- A profile is immutable once active. Every assessment pins the exact profile row it used.

**Why:**
- The blueprint's data dictionary listed separate `scale`, `scale_level`, `rating_band` and `matrix_cell` tables.
- One immutable document per version is simpler to validate, compare and audit, and it cannot be half-edited.
- Old assessments keep their meaning when a new version is activated.

**Revisit:** if reporting needs SQL over scale levels, add read-only views that expand the JSON.

## ADR-010 Approved scores go to an append-only ledger
**Decision:**
- `risk_score_ledger` holds one row per approved assessment.
- Current scores come from the view `v_risk_current_score`, created `security_invoker` so row-level security still applies.
- Draft and in-review scores never reach the ledger.

**Why:** This is the SAP ACDOCA pattern. History, trends and board snapshots come from one source, and there are no stored totals to drift.

## ADR-011 Starter taxonomy uses the public Basel II event types
**Decision:**
- Tenants are seeded with seven level-1 enterprise categories.
- Operational risk is split into the seven public Basel II event types.
- Seeded categories are editable, and tenants can add their own.

**Why:**
- The blueprint mentions an ORX-aligned taxonomy. ORX's own reference taxonomy is a member resource, so we do not ship it.
- The Basel event types are public, and ORX's level 1 aligns with them.

## ADR-012 Org-scoped visibility for business records
**Decision:**
- Risks, action plans and indicators are visible to their owner, and to users holding the matching DISPLAY permission through an assignment that covers the record's org unit.
- Records outside scope return 404, not 403.

**Why:** Business units should not see each other's risks unless a role grants it. A 404 also avoids confirming that a record exists.

## ADR-013 Compliance catalog is cross-tenant reference data
**Decision:**
- Frameworks and requirements live in tables without `tenant_id`, loaded by migration and read-only to the API role (like SAP cross-client tables).
- Tenant decisions (mappings, applicability) are tenant tables with RLS.

**Why:** One maintained catalog serves every tenant. Regulatory updates ship as migrations with history.

**Content rules:**
- Every framework starts `review_status = 'unreviewed'`.
- Indian items come from secondary summaries and need legal review against primary texts (CMP-06).
- Licensed standards (ISO, SOC 2, COSO) ship as structure only. Tenants load licensed text from their own copies.

## ADR-014 Applicability: entity types first, explicit decisions win
**Decision:**
- Org units carry entity types (listed_entity, rbi_regulated_entity, data_fiduciary and others). A framework applies where its entity types match a unit or an ancestor.
- An explicit, reasoned decision on the unit or its nearest ancestor overrides that.
- Voluntary frameworks apply only once adopted by decision.

**Coverage:**
- "Covered" requires an effective, full-coverage control.
- A mapped but untested control is reported as `covered_untested`, never as covered.

## ADR-015 Evidence storage, scanning and integrity
**Decision:**
- Files go through a `BlobStore` port (local files now; S3 with versioning and KMS in production) and a `Scanner` port.
- The default scanner blocks only the EICAR test file and records everything else as `not_scanned`. This is honest until a ClamAV or cloud adapter is plugged in.
- Every file's SHA-256 is stored and re-checked on download, so a tampered file is refused.
- Downloads use HMAC-signed links valid for 5 minutes.
- Purging removes file bytes only after retention ends and with no legal hold. Metadata and hashes remain.

## ADR-016 Issues introduced in B3, extended in B4
**Decision:**
- The issue record (source, severity, owner, due date, status) arrived in B3, because failed tests, attestations and KRI breaches must raise issues.
- System-raised issues are idempotent per source: one open issue per failing test, control or indicator.
- B4 adds remediation plans, validation before closure, ageing and extensions.

## ADR-017 Refusal events in their own transaction
**Decision:** Security events about refused operations (malware blocked, integrity failure) are written in a separate transaction.

**Why:** The refusal rolls back the request's transaction, which would otherwise erase the evidence of the attempt.
