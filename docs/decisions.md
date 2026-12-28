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

## ADR-018 Regulator clocks are tenant data, timed from awareness
**Decision:**
- Reporting deadlines live in `regulator_rule` per tenant. They are seeded with CERT-In 6 h, RBI cyber 6 h, DPDP 72 h and GDPR 72 h, and tenants can change hours, scope and activation.
- A rule fires on an incident when its flags match (cyber, personal data, minimum severity) and the incident's org unit or an ancestor carries one of its entity types (the same entity types as ADR-014).
- The clock starts at `aware_at`, which defaults to the moment of intake. Triage can add clocks when new facts appear; clocks never disappear.
- An incident cannot close while a clock is pending. A clock is resolved by a submission reference or a reasoned "not required".

**Why:** Deadlines change and differ by entity, and regulators count from when the organisation knew. The seeded hours come from secondary summaries and need legal review (CMP-06).

## ADR-019 Losses are a ledger
**Decision:** Loss line items (gross loss, recovery, insurance recovery, provision, provision release) are append-only rows with currency and booking date, like the score ledger (ADR-009 pattern, SAP ACDOCA). Corrections are new lines. Totals come from the `v_comp_incident_loss` view per currency; amounts are never converted.

## ADR-020 Issues close only after independent validation
**Decision:**
- Remediation is an action plan under the issue (`parent_type = 'issue'`), so actions behave the same for risks and issues.
- Asking for validation needs every remediation action closed and at least one done.
- The validator needs `ISSUE VALIDATE` and must be neither the owner nor whoever asked for validation. Due-date extensions follow the same rule.

## ADR-021 Reporting views are layered; scheduled exports run per recipient
**Decision:**
- Basic views (`v_basic_*`) give one stable shape per entity; composite views (`v_comp_*`) add business meaning (current scores, ageing, net loss). All use `security_invoker`, so RLS applies. Dashboards and exports are the consumption layer.
- Every query applies the user's org scope through `coversOrg`.
- A scheduled export is built separately for each recipient with that recipient's own visibility, and only that recipient can download it. A recipient without the read permission gets nothing.
- Text cells that start with `=`, `+`, `-`, `@`, tab or carriage return are prefixed with an apostrophe in XLSX output.
- Every on-demand export writes a `report.exported` security event.

## ADR-022 Board packs are frozen, hashed snapshots
**Decision:**
- A board pack stores its figures as jsonb at creation, with a SHA-256 of the canonical JSON. A database trigger refuses any change to the data or hash, and to commentary once the pack leaves draft. Deletes are revoked.
- Figures are enterprise-wide because the pack is for the board; preparing needs `BOARD_PACK PREPARE`.
- Submission needs commentary in every section and starts the `BOARD_PACK` workflow, approved by the CRO role. Only a holder of `BOARD_PACK APPROVE` can release, and only an approved pack.
- Board members hold only `BOARD_PACK DISPLAY` and see released packs, nothing else.
- The PDF is rendered on demand from the frozen data with a fixed creation date, so the same pack gives the same file.
- Periods are calendar quarters, halves and years for now; a fiscal-year offset is a customizing item for B5.

**Why:** What the board approved must be exactly what it later reads, and anyone can check that with the hash.

## ADR-023 Business events through a transactional outbox, thin by design
**Decision:**
- Every audited change to a public object type (risks, assessments, treatments, actions, indicators, controls, tests, issues, incidents, board packs, documents) also writes one row to `event_outbox`, in the same transaction. An event exists exactly when its change committed.
- Event types are `<object>.created`, `.updated`, `.status_changed` and `.deleted`.
- Payloads carry ids, the action, changed field names and, for status changes, the old and new status. They never carry field values, so a receiver learns nothing it could not read through the API with its own rights.
- The outbox is the integration bus: webhooks fan out from it, connectors read it from their own cursors, and `GET /v1/events?after=<seq>` lets a client pull it.

**Why:** It avoids dual writes (a commit without its event, or an event for a rolled-back change), with no broker to run. A broker (Kafka, SQS) can be fed from the outbox later without changing producers.

## ADR-024 Signed webhooks with retries and an SSRF guard
**Decision:**
- Deliveries follow the Standard Webhooks scheme: `webhook-id`, `webhook-timestamp` and `webhook-signature` (`v1,` + base64 HMAC-SHA256 over `id.timestamp.body`).
- The signing secret is shown once, at creation or rotation. It is stored AES-256-GCM-encrypted with a key held outside the database (`INTEGRATION_SECRET_KEY`), bound to tenant and subscription.
- Delivery is at least once. The dispatcher claims due deliveries in a short transaction (lease plus `SKIP LOCKED`), calls receivers outside any transaction, and then records the outcome.
- Retries back off at 1 min, 5 min, 30 min, 2 h, 6 h and 24 h, after which the delivery is dead. Five dead deliveries in a row, or a single 410 Gone, disable the subscription and notify its creator. Redelivery is manual.
- Outbound URLs must be https, carry no credentials, and resolve only to public addresses. Redirects are not followed, and calls time out after 10 s.
- **Known gap:** DNS is checked just before each call but the address is not pinned, so DNS rebinding is still possible. Close it with an egress proxy in production.

## ADR-025 Connectors read the outbox on their own cursor; Jira first; HRIS as a feed
**Decision:**
- Each connector keeps a cursor (`last_seq`) and stops at the first failure, so order is kept and a failing connector blocks nothing else.
- External links (`external_link`) make every step idempotent.
- **Jira:** issues at or above a set severity become Jira work items, and closure in the platform adds a comment. The Jira API token is encrypted like webhook secrets.
- **HRIS:** an HR system posts the workforce, matched on IdP subject.
  - Joiners are created, movers updated, and leavers deactivated (never deleted).
  - A full sync deactivates anyone missing from the feed. Dry run is the default.
  - Role assignments are never changed by HR data.
  - The caller and the last active tenant administrator are never deactivated.

## ADR-026 Spreadsheet import: validate everything first, then load through the normal path
**Decision:**
- An import is a dry run that stores a report and writes no business data. The report covers required fields, references (org unit, category and owner, by code and email), per-unit create rights, custom fields, and duplicates within the file and against the register (exact or trigram similarity above 0.7).
- Loading calls the same create services as single records, so numbering, audit, events and permissions are identical. Imported risks arrive as drafts and still need approval.
- Loading happens once per job, and an Idempotency-Key makes retries safe.
- Reconciliation compares source rows, loaded rows, skipped rows and records that are actually present.
- The server parses CSV (`,` or `;`, quotes, BOM). Clients send `.xlsx` content as JSON rows, which keeps a spreadsheet parser, with its own attack surface, off the server.

## ADR-027 The API contract is a released file; breaking changes fail the build
**Decision:** `contracts/openapi.v1.json` is the released contract. CI rebuilds the spec and fails on any breaking change against it: a removed operation or parameter, a newly required field or parameter, a changed type, a removed enum value, or a tightened limit. Additive changes pass, and `npm run contract:update` records them. A breaking change ships as `/v2` next to `/v1` (docs/api-versioning.md).

## ADR-028 Current scores are a maintained table (amends ADR-010)
**Decision:**
- `risk_score_current` holds the latest score per risk and score type. A trigger on the ledger maintains it in the same transaction, and `app_rebuild_current_scores()` rebuilds it.
- The ledger stays the source of truth, and `v_risk_current_score` keeps its columns.
- The org-scope predicate (`coversOrg`) is now an uncorrelated `IN (…)` subquery, computed once per query instead of once per row.

**Why:** At 10,000 risks and 1,000,000 ledger rows, `DISTINCT ON` over the ledger plus a per-row scope check made the risk list about 1.5 s and the CRO dashboard about 2.1 s. With the change they are about 8 ms and 170 ms (docs/performance.md).

## ADR-029 Security events kept at least 180 days
**Decision:**
- Security events are append-only, like the change log.
- A daily job purges those older than `SECURITY_EVENT_RETENTION_DAYS` (default 730). It works only through `app_purge_security_events`, which refuses fewer than 180 days, matching the CERT-In log-retention direction.
- The change log and anchors are never purged.

## ADR-030 Scheduled jobs run once per slot across servers
**Decision:**
- Every server fires every cron. The `JobRunner` claims the job by inserting `(job, slot)` into `job_run`. The slot is the database clock rounded to the minute, so servers with skewed clocks agree.
- If the insert succeeds, that server runs the job; a conflict means another server took it.
- A job whose previous run still sends heartbeats within its lease is skipped, so runs never overlap. A run whose heartbeat goes stale is marked abandoned and taken over.
- Run history (server, timing, result, error) is kept for 30 days and exposed to platform operators.
- `JOBS_ENABLED=false` keeps a server out of jobs entirely.

**Why not advisory session locks:** they need a connection held for the whole run and break behind transaction-pooling proxies. A row with a heartbeat survives both and gives history for free.

## ADR-031 Fail fast and say why: timeouts, retries and overload answers
**Decision:**
- Every connection gets statement, lock and idle-in-transaction timeouts.
- Deadlocks and serialization failures retry the whole transaction twice, with jitter. This is safe because nothing outside the database happens inside a transaction.
- Errors map to answers a client can act on:
  - A cancelled statement → 503 `timeout`.
  - A lock wait or contention → 409 `busy`.
  - Pool exhaustion or too many connections → 503 `overloaded`, with `Retry-After`.
- HTTP server timeouts stop slow clients holding sockets.
- On SIGTERM the server drains: readiness turns 503, and in-flight requests finish before the pool closes.

## ADR-032 Rate limits shared through PostgreSQL; quotas on tenants
**Decision:**
- Per-user and per-tenant fixed one-minute windows, counted with one upsert per request into an UNLOGGED table, so every server sees the same counts without new infrastructure.
- IETF `RateLimit-*` headers are sent, and refusals are 429 with `Retry-After`.
- Tenants can carry their own limits (`tenant.limits`), and evidence storage has a per-tenant quota checked under a tenant lock.
- The per-IP throttle stays for unauthenticated routes.

**Trade-off:** about 1 ms and one write per request. If request volume outgrows this, the same interface can move to Redis.

## ADR-033 Observability: Prometheus metrics, OpenTelemetry traces, joined-up logs
**Decision:**
- `/metrics` (bearer token, required in production) exposes request latency by route template, in-flight requests, pool connections, job outcomes and last success, outbox and webhook backlog, rate-limit refusals, database retries, and Node runtime metrics. Labels never contain tenant or user ids.
- Tracing loads before the app (`node --import ./dist/tracing.js`) and stays off unless an OTLP endpoint is configured. It covers HTTP, Express and pg; SQL spans carry no parameter values.
- Each response carries `trace-id`. The access log line carries `requestId`, `traceId` and `tenantId`.

## ADR-034 Notification delivery: queued in the transaction, sent by a dispatcher
**Decision:**
- `notify()` writes the in-app notification and queues email and team-channel deliveries in the same transaction, so nothing is sent for a change that rolled back.
- Urgent templates (approvals, incidents, regulator deadlines, appetite breaches, failed controls) are emailed at once. The rest go into one daily digest at `DIGEST_LOCAL_HOUR` in the tenant's time zone, listing only items still unread.
- Users choose `immediate`, `digest` or `off` per template or prefix.
- The dispatcher claims deliveries with leases, sends outside transactions, and retries at 1 min, 5 min, 30 min and 2 h. Inactive and erased users are skipped.
- **Channels:**
  - Email goes over SMTP, which covers SES, SendGrid, Microsoft 365 and Gmail.
  - Teams gets an Adaptive Card, Slack gets text. Both go through the outbound URL guard, and webhook URLs are encrypted like other integration secrets.
- Message texts live in one template catalog, with HTML escaped and payload values stripped of control characters.

## ADR-035 Approval delegation without loopholes
**Decision:**
- A person (or an admin with `DELEGATION CHANGE`) lets a delegate decide their approvals for up to 180 days, for all their approver roles or one. Delegations for the same scope cannot overlap.
- The delegate sees the steps in their inbox, gets copied on new requests, and decides with `on_behalf_of` recorded on the step and in the audit log.
- Delegation never chains.
- A delegate can never approve a request started by themselves or by the person they cover, so a manager cannot route their own request to a friend.
- Handing over a leaver's work also revokes delegations where the leaver is the delegate.

## ADR-036 Leavers: hand over work, then erase personal data
**Decision:**
- Ten kinds of open work are tracked per person: risks, controls, actions, issues, KRIs, objectives, incidents, control tests, draft assessments and evidence requests.
- A handover moves them to one recipient. It is a dry run by default. Items the recipient could not see or work on are skipped with a reason, as is a control test the recipient would be testing their own control in.
- A daily job tells administrators about people deactivated in the last day who still hold work. `GET /v1/admin/orphaned-work` lists all of them.
- **DPDP erasure** works only on an inactive user who holds no open work:
  - The account row stays, so records keep a valid owner, but is pseudonymised.
  - Personal notifications, preferences and sessions are deleted.
  - The tamper-evident audit history is kept under the legal-retention exception. The erasure entry itself records no personal values.

## ADR-037 Tenant time zone and fiscal year
**Decision:**
- Each transaction for a tenant runs with the PostgreSQL `TimeZone` set to the tenant's zone. As a result, `current_date`, "overdue", ageing, digests, schedules and period bounds all mean the tenant's local day, with no per-query handling.
- Periods (`YYYY-Qn`, `YYYY-Hn`, `YYYY-FY`) count from the tenant's fiscal start month. `2026-FY` is the fiscal year that starts in 2026 (FY 2026-27 for an April start).
- New Indian tenants default to Asia/Kolkata and April; other regions to UTC and January.
- Existing tenants were set to January, so their frozen board packs and attestation periods keep their meaning.

## ADR-038 Tenant lifecycle: suspend, export, close, purge
**Decision:**
- **Suspend and reactivate:** platform operators can suspend a tenant (sign-ins refused within a minute, jobs skip it) and reactivate it.
- **Close:** closing is final. A closed tenant cannot be reopened through the API.
- **Export:** tenant administrators (`TENANT EXPORT`) can export everything as gzipped NDJSON, read with a cursor. Encrypted credentials are redacted, and the export is hashed and audited.
- **Purge:** 30 days after closure, a purge deletes every row of the tenant in foreign-key-safe passes, and only when the tenant code is repeated. Append-only guards allow deletes only for the tenant being purged, via a session flag that only the purge function sets.

## ADR-039 Sign-in events and KRI appetite limits
**Decision:**
- **Sign-ins (AUD-04):** the first use of each token is recorded once as `auth.sign_in` (token hash only), even across servers, and updates `last_sign_in_at`. Refused sign-ins of inactive users are recorded too. Session records follow security-event retention.
- **KRI appetite limits (APP-02):** appetite statements can carry limits for KRIs.
  - The newest approved limit judges each indicator's newest value.
  - Breaches open and resolve on capture, and approving a statement checks current values at once.
  - Correcting an old period never reopens a breach.
  - KRI breaches appear on the CRO dashboard and in board packs.

## ADR-040 A permission matrix over every route
**Decision:** `test/permission-matrix.e2e.test.ts` calls every route in the OpenAPI document as three people who must not see tenant A's Finance records: another tenant's administrator, an employee, and an HR-scoped risk owner. Path ids are filled with real records. It fails on any 5xx, on any protected id in a 2xx body, and on any 2xx change to a protected record. On its first run it found that appetite statements were listed tenant-wide. They are now scoped: a user sees statements for their units and for the group units above them.

## ADR-041 No secrets in the repository
**Decision:** no key or password is committed, not even for tests or CI.
- Local development reads a git-ignored `.env` that `npm run env:init` generates with random values; `.env.example` lists the settings with blank secrets.
- Tests generate fresh secrets per run; CI generates one-off secrets and uses a password-less throwaway database.
- The API and the migration runner refuse template values such as `change-me`.
- gitleaks runs with no allowlist.

**Why:** fixed test keys taught people that keys in code are normal and needed a scanner allowlist; a copied placeholder could reach a real environment.
**Note:** earlier commits held placeholder test values only. None was ever a live key, so the history is left as is.

## ADR-042 SCIM 2.0 for provisioning, with deactivate-only deletes
**Decision:** identity providers provision through SCIM 2.0 at `/v1/scim/v2`.
- Each connection has its own bearer token, stored as a hash and expiring by default after a year.
- `DELETE` deactivates. Erasure stays a separate step.
- Users that already exist are linked, not duplicated.
- Groups map to roles, and may change role assignments only when the token allows it.
- SCIM routes are left out of the OpenAPI contract, because the RFCs are their contract.

**Why:** Entra ID and Okta speak SCIM natively, so leavers lose access the moment HR or IT disables them. Making role changes opt-in keeps access decisions in the ERM unless the customer chooses otherwise.

## ADR-043 Config transport as signed bundles, dry run first
**Decision:** customizing moves between tenants as an HMAC-signed JSON bundle.
- An import is planned first, then applied in one transaction.
- Records match by code, and nothing is deleted.
- Scoring profiles arrive as drafts.
- Each bundle applies once per tenant.

**Why:** this follows the SAP transport model: build in a sandbox, then move a reviewed change to production. Signing stops hand-edited bundles. Drafts keep a re-rating of every risk behind approval.

## ADR-044 ServiceNow alongside Jira on the same connector framework
**Decision:** ServiceNow is a second `connector.kind`.
- Serious issues become records in a configurable table (incident by default), with impact and urgency set from severity and `correlation_id` set to the ERM issue.
- Closure adds a work note.
- It reuses the per-connector outbox cursor, the SSRF policy and SecretBox.

## ADR-045 No durable workflow engine (WFL-01 closed)
**Decision:** keep the database state-machine workflow. Temporal or Camunda are not added.

**Why:** every Phase 1 flow is a short approval chain inside the ERM. The engine already has timers (SLA escalation), delegation, segregation-of-duties checks, crash-safe jobs and audit. A durable engine pays off only for long flows that span several systems. If one appears (Phase 2 TPRM onboarding, for example), it can be added behind the existing `WorkflowRegistry` interface without changing callers.

## ADR-046 S3 adapters: versioned evidence with per-tenant KMS keys, anchors under Object Lock
**Decision:** evidence goes to a versioned S3 bucket with SHA-256 checksums.
- Writes are conditional (`If-None-Match: *`), so nothing is overwritten.
- Each file uses the tenant's KMS key when one is set, with the tenant in the encryption context.
- Anchors go to a separate Object Lock bucket in compliance mode.
- A nightly re-check compares database anchors and the chain against the locked copies.
- Production refuses `STORAGE_DRIVER=file`.

**Why:** compliance-mode Object Lock is the one place an insider with full database and cloud rights still cannot rewrite, so the audit chain is provable to a regulator. Per-tenant keys allow crypto-shredding at off-boarding.

## ADR-047 ClamAV over clamd INSTREAM, failing closed
**Decision:** the scanner streams each upload to clamd.
- If clamd is down, slow or errors, the upload is refused with 503 rather than stored as unscanned.
- Production requires `SCANNER=clamav`.
- CI tests against a real ClamAV container and the EICAR signature.

## ADR-048 Previews through Gotenberg, cached next to the original
**Decision:** Office files are converted to PDF by Gotenberg, a LibreOffice service in its own container.
- Each version is converted once, and the PDF is kept next to the original and purged with it.
- PDFs, images and text are shown as stored.
- Every preview is served inline with a sandbox CSP, `nosniff` and `no-store`.
- Local LibreOffice is allowed in development only.

**Why:** parsing untrusted Office files is a classic exploit path, so it stays out of the API process.

## ADR-049 SAML through node-saml, exchanged for the API's own session; MFA as a tenant policy
**Decision:** SAML 2.0 for identity providers without OIDC.
- Assertions must be signed and answer a request we issued (IDs in the database). Each is accepted once, and audience and time are checked.
- A valid assertion is exchanged for a short HS256 session token from issuer `erm-session`, which the API accepts like an OIDC token.
- A tenant can require MFA for every token, judged from `amr` or `acr` claims or the SAML authentication context.
- Turning MFA on requires proving MFA first.

**Why:** the rest of the API keeps one bearer-token model. A well-maintained library handles XML signature checks, and tests cover forged signatures, replays, unknown requests, wrong audiences and open redirects.

## ADR-050 Catalog refreshed from primary sources; licensed wording stays with the tenant
**Decision:** the compliance catalog was checked against primary sources on 22 Dec 2026.
- **Primary sources used:** CERT-In, MeitY's DPDP Rules, RBI's 2026 cyber directions and 2025 outsourcing directions, the SEBI CSCRF and its 24 Aug 2026 circular, the IRDAI 2026 circular, and SEBI LODR.
- **How obligations are written:** in our own words, with the clause (`citation`), the source (`source_url`), and a `verify_note` wherever the primary text could not confirm a detail.
- **Repealed texts:**
  - RBI IT Governance 2023 is replaced by the 2026 cyber directions.
  - RBI IT Outsourcing 2023 is replaced by the 2025 outsourcing directions.
  - IRDAI 2023 is replaced by the IRDAI 2026 guidelines.
  - Each repealed text is marked `superseded`, so existing mappings stay readable, but it no longer applies by entity type.
- **Licensed standards:**
  - ISO 27001 Annex A, NIST CSF 2.0 categories, COSO's 20 principles and the SOC 2 criteria groups are loaded as structure with our summaries.
  - A tenant loads the licensed wording from its own copy (`PUT /v1/frameworks/:id/texts`). That text stays in the tenant's rows and is never shared.

**Why:** the regulations are public, so the obligations can be complete now. ISO, COSO and AICPA texts are licensed per organisation. The legal review (CMP-06) becomes a tick-list against linked clauses (`docs/compliance/legal-review.md`) rather than research.

## ADR-051 Vendor tier from what the vendor does, scored line by line
**Decision:** a vendor's inherent tier is computed from its active services, not chosen.
- Points come from material outsourcing, the most sensitive data it touches, data held outside India, cloud IT, customer-facing work, how hard it is to replace, whether a critical business process depends on it, and spend. The basis is stored with the tier.
- Material outsourcing that touches personal data is never below high.
- People may override the tier, with a written reason, and the computed tier stays visible beside it.
- The tier sets the review cycle (12, 12, 24, 36 months) and the inherent rating of each assessment.

**Why:** tiering drives how much assurance a vendor gets, so it has to be explainable to an auditor and consistent across assessors. RBI's 2025 outsourcing directions put the weight on materiality, data and substitutability; the points follow that.

## ADR-052 A separate, narrow session for vendor portal users
**Decision:** vendor staff never get an internal account.
- They sign in with a one-time invite or a 30-minute emailed link; only the link's hash is stored.
- The link is exchanged for an 8-hour HS256 token from issuer `erm-vendor` with audience `erm-vendor-portal`, holding the tenant and one vendor. Internal routes refuse it, and portal routes refuse internal tokens.
- The portal shows only that vendor's sent assessments, without scores, ratings or internal notes.
- Asking for a sign-in link always answers 202, whether or not the email is known.

**Why:** a vendor portal is the most exposed surface of a TPRM product. A separate issuer and audience make a mix-up between the two kinds of token impossible rather than unlikely.

## ADR-053 Questionnaires are versioned data; scoring is a weighted mean
**Decision:** questionnaires are JSON definitions validated on save.
- Publishing freezes a version and retires the previous one; open assessments keep theirs.
- Questions can be shown conditionally, but only on an earlier answer.
- The score is the weighted mean of scored questions within weighted sections, from 0 to 100. Residual rating moves the inherent tier down by up to two levels for a strong score and up by one for a weak one. A reviewer may override it, with the reason in the review note.
- The person who owns the vendor relationship cannot review its assessment. Findings become issues, linked to the assessment through their own table.

## ADR-054 BIA approval sets recovery targets; exercises are judged against them
**Decision:** recovery targets on a process change only when a BIA is approved, by someone other than its preparer.
- A BIA's impact ratings may not fall as an outage gets longer, the RTO may not exceed the MTPD, and the MTPD may not be later than the first point rated severe (4 or more).
- Criticality comes from the impact at 24 hours, or is critical when the MTPD is 4 hours or less. Vendors whose services a critical process depends on are retiered.
- Process dependencies may not form a loop, and a dependency that recovers later than the process it serves is shown as a gap.
- Plans are versioned, with one approved version in force; a new version is written while the old one stays approved.
- An exercise compares each achieved RTO and RPO with the target. A miss gives "passed with gaps". Missing a target by more than double, or missing targets on more than half of two or more processes, is "failed". Either raises one issue for the exercise and tells the process owner.

**Why:** an RTO nobody approved is just a wish, and a drill without a target cannot fail. ISO 22301 structure, written in our own words.

## ADR-055 Security findings are ingested, not managed here
**Decision:** scanners, cloud posture tools and the SIEM stay the system of record for findings. We keep what risk management needs.
- Assets sync from a CMDB or cloud inventory on (source, external id). A full snapshot retires missing assets. Fields people curate here (criticality, owner) are not overwritten unless the batch asks.
- Findings arrive in a normalized format or as AWS Security Hub (ASFF). A full scan closes what it no longer reports; a finding seen again after it was fixed reopens.
- Severity is the stated one or the CVSS band. A known-exploited vulnerability goes up one level, or to critical on an internet-facing asset.
- Deadlines come from the tenant's policy (default 72 h, 15, 45 and 90 days). A worse severity can tighten a deadline; a better one never extends it.
- Accepting a finding's risk lapses within 180 days. For critical and high findings it must name a risk in the register.
- An hourly sweep reopens lapsed acceptances and turns overdue critical and high findings into one issue each for the asset owner.
- Exposure is reported per risk through the assets linked to it, which can feed a KRI.

**Why:** duplicating a vulnerability manager would be large and always behind. The ERM question is which risks the findings make worse, and whether the fix deadlines are kept.

## ADR-056 Vendor monitoring signals bring reviews forward
**Decision:** signals from rating services, breach and adverse-media feeds, sanctions screening and credit alerts are posted in one format, matched to vendors by vendor number or website domain, and stored once per (source, external id).
- A sanctions match is critical by default and a breach high. A security rating at or below the batch's threshold counts as high.
- A critical or high signal on an active vendor brings its next review forward to today and tells the owner, so the reassessment reminder picks it up.

**Why:** providers differ, so a small adapter or scheduled export feeds one endpoint. No provider is required.

## ADR-057 The audit universe is ranked by explained factors
**Decision:** each auditable entity gets a 0–100 priority from stated factors, and the basis is shown beside the score.
- **Factors:** the auditor's inherent-risk rating, the control environment, regulatory obligation, time since the last audit against the entity's cycle (never audited counts most), the last opinion, open high and critical issues on linked objects, and the highest linked residual risk.
- **Linked risks:** measured as a percentile within the tenant, so the score doesn't depend on the scoring profile's scale.
- **Proposed plan:** includes entities that are due or score 60 or more, in score order, until auditor capacity is used. People then adjust it.
- **Approval:** recorded by someone other than the preparer, and stands for the audit committee's.

**Why:** IIA Standards ask for a risk-based plan. A ranking the chief audit executive can explain line by line holds up in front of the committee better than a single opaque number.

## ADR-058 Engagements follow the working-paper discipline
**Decision:**
- An engagement has a lead and a separate reviewer.
- Workpapers move from draft to prepared (signed by the preparer, with results and a conclusion) to reviewed (signed by someone else).
- A review note sends the workpaper back. The preparer answers it, and sign-off clears it.
- Every finding rests on at least one workpaper of the engagement. It is answered by the named responder, usually the auditee, who needs no audit rights.
- An agreed or partly agreed response needs an action plan, an owner and a future date.
- The report is issued only by the reviewer, and only when nothing is unsigned, unanswered or in draft.
- Issuing freezes the engagement, stores a SHA-256 of the report, updates the entity's last audit and opinion, and turns agreed actions into issues owned by the action owner and due on the agreed date. A disagreement stays on the report and raises no issue.

## ADR-059 Auditor access is a role assignment with an end date, and their reads are logged
**Decision:**
- Holders of AUDIT/GRANT can give AUDITOR or INTERNAL_AUDITOR for at most 180 days, scoped to an org unit, with a reason. Underneath, this is an ordinary role assignment with `valid_to`, so the existing checks apply.
- While a grant is active, an interceptor logs every request the grantee makes (method, path, status).
- Access ends on the end date (a nightly job removes the assignment) or when the linked engagement closes.

**Why:** external auditors and inspectors need broad read access for a short time. The organisation must be able to show exactly what they looked at.

## ADR-060 Policies are versioned texts; attestations bind to the text's hash
**Decision:**
- Each policy version stores its full text and a SHA-256 of it.
- **Versions:**
  - A version identical to the one in force is refused; the policy owner records a review with no change instead.
  - Only one version can be in progress at a time.
  - The author can't approve their own version.
  - Approval publishes at once or on a future effective date (a daily job publishes it then).
- **Visibility:** published policies are readable by every employee. Drafts and history are visible only to people who manage or approve policies.
- **Reviews:** a periodic review either confirms the policy unchanged, restarting the cycle, or records that a revision has started. Owners are reminded 30 days ahead.
- **Attestation campaigns:**
  - The audience (org units, optionally narrowed by role) is resolved to named people at launch. Refreshing adds joiners.
  - A person confirms by sending the hashes of the texts they were shown, which must match the campaign's versions.
  - Declining needs a reason. People can be excused with a reason, but nobody can excuse themselves.
  - Closing marks the unanswered as overdue.

**Why:** an attestation is evidence that a person read particular wording. Binding it to the hash means a later edit can never be passed off as attested.

## ADR-061 Policy coverage builds on compliance coverage
**Decision:** policies map to requirements, controls and risks. Policy coverage takes the framework's applicability and controls from the compliance service, then marks each applicable requirement as:
- **covered:** a policy in force maps to the requirement directly, or through a mapped control
- **control_only:** controls but no policy
- **gap:** neither

**Why:** regulators ask both "where is this in your policies" and "how is it controlled". One view answers both without a second applicability model.

## ADR-062 A small, seeded Monte Carlo engine of our own
**Decision:** quantification runs in-process, using a seeded engine written in TypeScript (`src/quant/engine.ts`).
- **Frequency:** a PERT over a min, most likely and max events per year, then a Poisson count.
- **Magnitude:** a lognormal fitted to a 90% interval, or a PERT, with an optional cap.
- **Results:** percentiles, the mean of the worst 1% of years, and a loss exceedance curve.
- **Reproducible runs:** every run stores its inputs, their SHA-256, the seed and the engine version, and `reproduce` replays a run exactly.
- **Bounded work:** iterations × scenarios is capped at 2 million per request.
- **Approval:** a scenario is approved by someone other than its author, and only after it has been run. Changing its numbers sends it back to draft.

**Why:** the maths is small and well understood. Owning it keeps runs reproducible and auditable, with no extra service. The unit tests check it against analytic results.

## ADR-063 Portfolios use a Gaussian copula with stated correlations
**Decision:**
- **How scenarios combine:** each scenario is simulated on its own, and the results are joined through a Gaussian copula on the ranks of annual losses.
- **Correlations:** stated per pair, each with a reason. Unlisted pairs are independent, and a set of correlations that can't all hold at once is refused.
- **Output:** the aggregate, each scenario's standalone figures, and the diversification benefit at the 99th and 99.5th percentiles. The assumptions are returned with every result.
- **Back-testing:** each year's net loss on incidents linked to the risk (in the scenario's currency) is placed in the simulated distribution. Exceedances are tested with Kupiec's proportion-of-failures test, and the observed event rate is compared with the frequency range. A run with fewer than ten years carries a warning that the test has little power.
- **Model card:** `GET /v1/quant/model` serves the methodology, assumptions and limitations from the code itself.

## ADR-064 The risk graph has typed edges and no causal loops
**Decision:**
- **Edge types:** relations are causes, amplifies or correlates, each weak, moderate or strong.
- **Rules:** "causes" may not form a loop. "Amplifies" may be mutual. "Correlates" has no direction and is stored once.
- **Graph views:** a risk's neighbourhood within a chosen number of steps, the whole visible graph, and the correlated pairs for use as quantification assumptions. Risks the caller can't see are left out with their edges, and only counted.
- **Bow-tie:** causes and consequences with barriers, where a barrier must be a control already linked to the risk. Each barrier shows its last signed-off test and its design rating. Upstream and downstream risks come from the graph, alongside the risk's indicators. Gaps are flagged: no barrier, or every barrier failing.
- **Concentration:** controls, vendors and assets ranked by their share of dependency links, with an HHI score for each kind. A control behind three or more risks that has failed its last test, or protects two or more high-scoring risks, is flagged as a single point of failure.

## ADR-065 The analytics store reads the change log; the report engine compiles only whitelisted fields
**Decision:**
- **Change data capture:** the audit change log is written in the same transaction as every change, so it serves as the domain's change data capture stream. A five-minute job reads it past a cursor and refreshes only the affected rows of six flattened datasets (risks, issues, controls, incidents, security findings, vendors) in `an_object`. A nightly full refresh catches values that change without a write.
- **Snapshots:** taken at each month end, and on demand, into `an_snapshot`. Trends compare snapshot periods; periods without a snapshot are left out rather than guessed.
- **Query engine:** a report definition is compiled to SQL in which only whitelisted field expressions appear. Values are always bound parameters.
- **Visibility:** rows are limited to the org units where the viewer holds the dataset's permission. A shared report therefore shows each viewer only their own slice.
- **Saved reports:** a definition is run once when saved, so a broken report is refused at save time. Output keys come back in camelCase like the rest of the API.

**Why:** a separate warehouse would add infrastructure and a second security model. At this scale, Postgres with a GIN index on the flattened rows is enough. Moving to a columnar store later only means replacing `an_object`, not the API.

## ADR-066 One AI gateway, Amazon Bedrock in India, off by default
**Decision:** every model call goes through `AiGateway`.
- **Provider:** Amazon Bedrock in ap-south-1 (Mumbai), chosen by Suresh on 22 Dec 2026. For development and tests there is a deterministic local stub.
- **Data residency, India only:**
  - The call's region must be in `AI_ALLOWED_REGIONS`, which defaults to ap-south-1 and ap-south-2.
  - Model ids must be India inference profiles (`in.`, which route only between Mumbai and Hyderabad) or in-region model ids. Global and other cross-region profiles are refused at startup, by the Terraform variable validation, and by an IAM deny on any other region.
- **Switches:**
  - AI is off for the platform until `AI_PROVIDER` is set, and off for each tenant until an administrator turns it on.
  - A tenant can switch off single tasks and set a monthly token budget.
  - Turning AI on registers the platform's own assistant in the tenant's AI inventory.
- **Personal data:** removed before sending (email addresses, phone numbers, PAN, Aadhaar, Luhn-checked card numbers, IFSC codes, account numbers after an account keyword, IP addresses, and the tenant's user names). Each value becomes a numbered placeholder, and the values are put back in the answer.
- **Logging:** every call is logged in its own transaction, so failures leave a record too. The log holds the redacted prompt as sent, the response, token counts, latency and status, and is kept for `AI_LOG_RETENTION_DAYS`.

**Why:** regulated Indian customers need to show where their data went. One gateway gives one place to enforce and prove it.

## ADR-067 AI chooses among real candidates; code checks every answer; people decide
**Decision:**
- **Closed candidate sets:** every task gives the model candidates taken from the tenant's own data, such as the taxonomy, the most similar requirements (by pg_trgm), the most similar risks or the emerging risks being watched.
- **Checks in code:**
  - Chosen ids must be among the candidates.
  - Quotes must appear in the source text word for word (ignoring whitespace) and are stored with character offsets.
  - Numbers in a narrative must come from facts computed by the database.
  - An answer that fails a check, or doesn't parse, is retried once with the reason. After that the request fails and nothing is suggested.
- **Suggestions:** results are stored as suggestions, which expire after 30 days and are superseded by newer ones on the same target. Accepting one applies it through the target's normal permission checks, as the person who accepts it.
  - A category change is audited.
  - Control mappings go through the compliance service.
  - Document facts are tied to the exact document version and hash, and are refused if the file has changed since.
  - An edited narrative keeps the person's text and lists any numbers in it that aren't among the facts.
- **Scoring:** deterministic scoring is never touched.

## ADR-068 Evaluation runs and drift signals
**Decision:**
- **Evaluation runs:** fixed synthetic cases per task (no tenant data) run through the same gateway. They report accuracy per task and grounding violations, and pass at 66% accuracy with no violations.
- **Monitoring:** compares the acceptance rate per suggestion kind over the last four weeks with the eight weeks before. It flags a drop of 15 points or more (with at least 20 decisions in each window), more than 10% of answers rejected in a week, a doubling of p95 latency, or a failing latest evaluation.

## ADR-069 Regulatory change: feeds in, reviewer decides, control owners act
**Decision:**
- **Starter feeds:** every tenant gets the RBI notifications and press releases RSS feeds and the SEBI RSS feed. No RSS feed could be found for IRDAI, CERT-In or MeitY, so IRDAI starts as a disabled listing-page reader (check the page and link pattern first). CERT-In and MeitY start as manual feeds, filled through the intake API from email alerts.
- **Polling:** hourly, through the outbound SSRF policy, with each redirect re-checked and a size cap. An item is added once per feed.
- **AI support:** a summary whose obligations are quoted from the text, and suggested impacted requirements.
- **Decision:** the assigned reviewer decides. "Impact" needs at least one impacted requirement, and raises one issue per active control mapped to those requirements, owned by the control's owner. The change closes once those issues are closed.

## ADR-070 Emerging risks and AI systems are governed like the rest of the register
**Decision:**
- **Emerging risks:** watched outside the register, with a horizon, velocity, impact, owner and review date. Promotion creates a draft risk through the normal register rules. Dismissal needs a reason.
- **Signals:** ingested once per source item, then tagged by a person or through an AI suggestion. A trend counts signals per month: rising when the last three months hold at least half as many again as the three before (and at least three signals).
- **AI systems inventory:** a tier is computed from the facts and can be overridden with a reason. High applies to decisions about people, sensitive personal data, or purposes like credit, employment, insurance, fraud or health.
- **AI system assessments:** 19 items, one per NIST AI RMF 1.0 category (NIST's ids, our own wording), each mapped to the ISO/IEC 42001 Annex A objective it corresponds to (clause numbers only, since the text is licensed).
  - Scoring is by NIST function and by ISO objective.
  - Approval is by someone other than the assessor.
  - A high-tier system in pilot or production needs an approved assessment no older than a year.

## ADR-071 Dedicated databases with the shared database as the directory
**Decision:**
- **Directory:** the shared database's `tenant` table says where each tenant lives (`db_cluster`). Every server reads it (cached 15 seconds) and opens the tenant's transactions in that database. Dedicated databases are named in `DB_CLUSTERS`, each with its own address. A tenant whose database this server cannot reach gets 503, never the shared database by mistake.
- **Same schema everywhere:** migrations run on every database in one deploy step. Each database records its own name (`cluster_identity`) so it knows which tenants are its own.
- **Moves:** an operator tool, `npm run tenant:move`, not an API, because it needs the schema owner's credentials.
  1. The directory marks the tenant moving: 503 with Retry-After everywhere, and jobs skip it.
  2. Every row is copied in one target transaction from one consistent snapshot, parents first, self-referencing tables in rounds.
  3. Every table's row count and row hash must match; rows rewritten by triggers on the target are corrected first.
  4. Only then does the directory point at the new database. The old copy is removed later with `evict`, which the database itself refuses while the tenant still lives there.
- **Tenant filter in the copy:** the copy filters by tenant explicitly. It does not rely on row-level security alone, because an owner connection that is a superuser bypasses RLS (found by the test suite).
- **Lookups by token:** SCIM tokens and vendor invites are looked up in every database, and only the answer from the tenant's home counts. A stale copy may still hold a revoked token.
- **Platform changes to the tenant row:** status and limits are written to the directory and to the tenant's own database.

**Why:** some customers need their data in a database of their own (isolation, their own key, their own maintenance window) without a second deployment of the application.

## ADR-072 Customer-managed keys, verified by the platform and activated by a second administrator
**Decision:**
- **The key:** a customer key is a symmetric, single-Region KMS key in Mumbai or Hyderabad, in the customer's own account. Multi-Region keys are refused because they can be replicated outside India.
- **Policy:** the customer's key policy grants the API's role use only with that tenant's encryption context. The API's own IAM policy allows customer keys only with a tenant context.
- **Lifecycle:**
  - Registered: pending.
  - Verified: a describe check plus a data-key round trip, with a warning if the key does not enforce the context.
  - Activated: by a different administrator, within a day of verification.
  - The previous key is retired, kept until every file has been re-encrypted under the new key in the background, then released.
- **Hourly check:** a key that stops working is marked unavailable and administrators are told, and again when it recovers. File reads and writes answer 503 `tenant_key_unavailable`, not 500.
- **Databases:** for a dedicated database, the instance itself can be encrypted with the customer's key (Terraform).

## ADR-073 Disaster recovery: a replica in Hyderabad, a canary for RPO, recorded drills
**Decision:**
- **What is replicated:** the main database has a cross-region read replica in Hyderabad. Automated backups of the main and dedicated databases are copied there, and secrets are replicated there. Evidence was already replicated (Phase 1).
- **Canary:** every database writes a canary row each minute. On a promoted copy, the newest canary shows the data lost, so RPO is measured rather than estimated.
- **Status:** `GET /v1/platform/dr/status` reports the replica (reachable, still a replica, replay lag, canary age, schema version), file replication and when a drill is due (every 182 days).
- **Drills:** `ops/dr-failover-drill.sh` promotes a temporary replica, never the standing one. It runs `dr:verify` (promoted, schema, audit chain, forced RLS, tenants, canary) and records RPO and RTO against the targets (15 minutes and 4 hours by default). Drill records are append-only.

## ADR-074 Sandboxes promote configuration by request into production
**Decision:**
- **Creating a sandbox:** a sandbox is a tenant tied to one production tenant. It is created from the platform API with production's administrators and a copy of its configuration.
- **Requesting a promotion:** the sandbox sends a signed config bundle (the existing transport, ADR-043). The request is stored in production with the dry-run preview.
- **Deciding:** a production administrator who is not the requester applies or rejects it. Requester and decider are compared by identity-provider subject, because the same person has a user in both tenants.
  - If production changed since the request, the decider must acknowledge the new preview.
  - Rejection needs a reason.
  - Requests expire after 14 days, and one request per sandbox can wait at a time.

## ADR-075 Project risk registers escalate into the enterprise register
**Decision:**
- **Registers:** projects (optionally in programs) keep their own risk registers on a 5 x 5 scale. The project manager and members maintain them without an enterprise role.
- **Escalation:**
  - A risk at or above the escalation score (tenant default 15, overridable per project) is escalated automatically, once.
  - Anyone working on a project can escalate manually, including one escalation for the same exposure across several projects. The program view flags a category as systemic when three or more projects carry an open risk in it scoring 10 or more.
- **Decision on an escalation:** the enterprise risk team (PROJECT/ESCALATE) links it to an existing enterprise risk, creates one from it, or rejects it with a reason.
  - A new enterprise risk goes through the normal register rules (RISK/CREATE).
  - After a rejection, the threshold fires again only if the score rises above the rejected one.
  - Linked project risks show as the project exposure behind the enterprise risk.

## ADR-076 ESG data is collected, reviewed and restated like financial data
**Decision:**
- **Metrics:** seeded metrics follow the nine BRSR Core attributes (SEBI circular of 12 July 2023, our wording). Derived metrics (intensities, shares, LTIFR) are computed only from approved inputs.
- **Collection:** values are requested from named people per org unit and period, submitted with method and evidence, and approved by someone else.
  - Changing an approved value is a restatement: it needs a reason, goes through review again, and is kept in an append-only history.
  - A locked period cannot change.
- **Reports:**
  - Totals are rolled up the org tree and compared with the prior period and with targets.
  - A metric with values still outstanding has no total, rather than a misleading partial one.
  - The BRSR Core view says per attribute what is missing and what lacks evidence.
- **Climate risk:** climate attributes on register risks (physical or transition type, horizon, scenario, impact) give the climate risk view.

## ADR-077 Mobile: minimal push, server-side sync state, signed offline answers
**Decision:**
- **Push:** push tokens are stored encrypted. By default a push message says only that something is waiting ("ERM: You have a new update"), because lock screens are not private; tenants may choose to show the subject. Urgent notifications are pushed unless the person opts out; others only if they opt in. Dead tokens reported by FCM or APNs retire the device.
- **Sync:** the server keeps what each device holds (key and hash), so a sync returns changes and removals. A device whose `since` is not the last generation (it missed a response) gets a full reset instead of a wrong diff.
- **Offline answers:** each attestation synced to a device carries an HMAC token (tenant, person, device, campaign, issue time).
  - The device's clock is corrected by the time it reports at upload, and an answer may not predate its token.
  - Uploads are idempotent per client id, one transaction per answer.
  - An answer made before its campaign closed still counts within a grace period (7 days) and is marked as synced late.
  - Answered elsewhere, excused, no longer in the audience, or changed text are reported as conflicts and never overwrite.
