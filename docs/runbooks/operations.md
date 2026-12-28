# Runbook: operating the API in production

## Topology
- Run two or more API servers behind a load balancer. Every server can run the scheduled jobs, and each job slot runs once across the fleet (ADR-030).
- To keep job load off web servers, set `JOBS_ENABLED=false` on them and run one or two extra servers with `JOBS_ENABLED=true` and no public traffic.
- **Probes:**
  - Liveness: `GET /health/live`. Restart only when this fails.
  - Readiness: `GET /health/ready`. This takes the server out of rotation when the database is down, the schema is older than the code, or the server is draining.
- **Deploys:**
  1. Run `npm run db:migrate` first.
  2. Roll the servers.
  3. Readiness stays 503 on a server whose schema doesn't match.
- **Shutdown:** on SIGTERM, readiness turns 503 at once. The server keeps serving for `SHUTDOWN_GRACE_MS` (default 10 s), then finishes in-flight requests and closes the database pool. Set the orchestrator's termination grace above this, for example 30 s.

## Web app
- The image contains the web app and the API serves it from the same address (ADR-096): pages and assets at `/`, the API at `/v1`. There is no separate web hosting or CDN, so traffic stays in the region behind the load balancer and WAF.
- `/config.json` is built from the environment: `AUTH_MODE`, `OIDC_ISSUER`, `OIDC_AUDIENCE`, `WEB_OIDC_CLIENT_ID` (default `erm-web`), `WEB_OIDC_SCOPE`, `WEB_PRODUCT_NAME`. It holds no secret.
- The page carries a strict content security policy (`src/web-hosting.ts`). The identity provider's origin is added to it from `OIDC_ISSUER`. Hashed files under `/assets` are cached for a year; the page and `config.json` are never cached, so a deploy shows up on the next load.
- Going live: `docs/go-live-runbook.md`.

## Secrets

Every key and password reaches the API only as an environment variable. The repository holds none.

| Setting | Holds | Rotate by |
|---|---|---|
| `DATABASE_URL` / `APP_DB_PASSWORD` | runtime database login (`erm_app`) | set a new `APP_DB_PASSWORD`, run `npm run db:migrate`, then redeploy with the new `DATABASE_URL` |
| `DATABASE_OWNER_URL` | schema owner, migrations only; never given to the API | the database provider |
| `PLATFORM_API_KEY` | platform operations (tenant creation, purge) | redeploy with a new value; callers update at the same time |
| `INTEGRATION_SECRET_KEY` | encrypts webhook and connector secrets stored in the database | not a simple swap: stored secrets must be re-entered after a change |
| `DOWNLOAD_SIGNING_SECRET` | signs download links | redeploy; links already issued stop working |
| `METRICS_TOKEN` | Prometheus scrape | update the scraper and redeploy |
| `SMTP_URL` | mail relay login | the mail provider |
| `AUTH_DEV_SECRET` | development tokens only; refused in production | `npm run env:init -- --force` |

- **Local:** `npm run env:init` creates `.env` with random values. Never copy a developer `.env` to a server.
- **Shared and production:** store them in the secrets manager (for example AWS Secrets Manager or Azure Key Vault) and inject them as environment variables. FND-05 adds this to the infrastructure code.
- **Leaked key:** rotate it as above, then follow `breach-response.md`.

## Capacity settings

| Setting | Default | Guidance |
|---|---|---|
| `DB_POOL_MAX` | 10 | Servers × pool must stay under the database's `max_connections`, minus 10 for admin. With PgBouncer in transaction mode, allow the timeout startup parameters (`ignore_startup_parameters` must not drop them) or set the same timeouts on the role with `ALTER ROLE erm_app SET ...` |
| `DB_STATEMENT_TIMEOUT_MS` | 15 000 | A single statement longer than this returns 503 `timeout`. Raise it only for a measured need |
| `DB_LOCK_TIMEOUT_MS` | 5 000 | Waiting this long for a row lock returns 409 `busy` |
| `DB_IDLE_TX_TIMEOUT_MS` | 30 000 | Kills sessions that leave a transaction open |
| `DB_CONNECT_TIMEOUT_MS` | 5 000 | Waiting this long for a pool connection returns 503 `overloaded` |
| `RATE_LIMIT_USER_PER_MIN` / `RATE_LIMIT_TENANT_PER_MIN` | 600 / 6 000 | Shared across servers. Per-tenant overrides go in `tenant.limits` (`requestsPerMinute`, `userRequestsPerMinute`) |
| `STORAGE_QUOTA_BYTES` | 50 GiB | Per-tenant override in `tenant.limits.storageBytes` |
| `HTTP_REQUEST_TIMEOUT_MS` | 60 000 | Upper bound for a whole request, including uploads |

## Email and team channels
- Set `MAIL_TRANSPORT=smtp`, `SMTP_URL` and `MAIL_FROM`. Use a sender domain with SPF, DKIM and DMARC.
  - Example `SMTP_URL`: `smtps://user:pass@email-smtp.ap-south-1.amazonaws.com:465`.
- Set `APP_BASE_URL` so messages link into the web app.
- **Delivery timing:** urgent notifications go within a minute; the rest are sent once a day at `DIGEST_LOCAL_HOUR`, each tenant's local time.
- **Failures:** failed sends retry over about 2.5 hours, then show as `failed` in `notification_delivery`.
- **Team channels:** tenant admins add Teams or Slack incoming-webhook URLs (`POST /v1/chat-channels`) and choose which notifications go there.

## Tenant operations (platform key)
- **Suspend or reactivate:** `POST /v1/platform/tenants/{id}/status`. Takes effect within a minute on every server.
- **Limits:** `PATCH /v1/platform/tenants/{id}/limits` sets requests per minute and storage.
- **Offboarding:**
  1. The tenant admin exports their data (`POST /v1/tenant/exports`).
  2. Close the tenant (`status: closed`).
  3. After 30 days, purge it (`POST /v1/platform/tenants/{id}/purge` with the tenant code). Purge is irreversible; backups age out under their own retention.

## Storage, scanning and previews

| Setting | Development | Production |
|---|---|---|
| `STORAGE_DRIVER` | `file` | `s3` (required) |
| `EVIDENCE_BUCKET` | — | versioned bucket, SSE-KMS, public access blocked |
| `ANCHOR_BUCKET` | — | bucket created with **Object Lock**; anchors written in compliance mode for `ANCHOR_RETENTION_DAYS` (default 7 years) |
| `SCANNER` | `eicar` | `clamav` (required), with `CLAMAV_HOST` pointing at a clamd service |
| `PREVIEW_DRIVER` | `off` or `soffice` | `gotenberg`, with `GOTENBERG_URL`. LibreOffice runs in its own container. |

- **S3 credentials** come from the task's IAM role. No key goes in configuration.
- **Per-tenant keys:** a tenant can have its own KMS key. Set it with `PUT /v1/tenant/security {"kmsKeyArn": ...}` (TENANT / SECURITY). New files then use that key, and deleting the key makes the tenant's files unreadable.
- **Scanner down:** uploads fail closed with `503 scanner_unavailable`; nothing is stored unscanned. Alert on a rising rate of 503s on `/v1/documents`.
- **Anchors:**
  - The nightly job writes the anchor, then re-checks the last 7 against the write-once copies.
  - `POST /v1/audit/anchors/verify` runs the check on demand.
  - A mismatch raises `audit.chain_broken`, with an `AUDIT ANCHOR MISMATCH` log line for alerting. Treat it as a security incident (`breach-response.md`).

## Sign-in: SAML and MFA

- **OIDC** stays the default. For an identity provider that only speaks SAML 2.0:
  1. `PUT /v1/tenant/saml` with the IdP's entity ID, SSO URL and signing certificate(s). Up to 3 are accepted, for rollover.
  2. Give the IdP the SP metadata from `GET /v1/auth/saml/<tenant-code>/metadata`.
  3. The web app sends users to `/v1/auth/saml/<tenant-code>/login?returnTo=<app URL>`.
  4. After sign-in, the API redirects back to `returnTo` with a session token in the URL fragment. Only `APP_BASE_URL` and `CORS_ORIGINS` origins are accepted.
- **Checks on every assertion:** it must be signed, answer a request we issued, be for our audience, and be fresh. An assertion is accepted once (replay protection is shared by all servers).
- **Server settings:** `SESSION_SIGNING_SECRET` must be set, and `PUBLIC_API_URL` when behind a proxy.
- **Requiring MFA:** `PUT /v1/tenant/security {"requireMfa": true}`.
  - Every token must then show a second factor: OIDC `amr` (`mfa`, `otp`, `hwk` and others) or an `acr` listed in `mfaAcrValues`; for SAML, a multi-factor authentication context, or Entra's `multipleauthn`.
  - The administrator turning it on must be signed in with MFA, so nobody is locked out.
  - Changes apply within a minute on every server.
- **Microsoft Entra ID with OIDC:** add the `amr` optional claim to the access token, or use an authentication context (for example `c1`) and list it in `mfaAcrValues`.

## Config transport (sandbox to production)

1. Build and test the configuration in the sandbox tenant: custom fields, number ranges, taxonomy, risk templates, regulator rules and the scoring profile.
2. Export it from the sandbox: `POST /v1/config/transport/exports` (CONFIG / TRANSPORT). Optionally pass `{"parts": [...]}` to export only some parts. The answer is a signed bundle; keep it with the change ticket.
3. Dry run it in production: `POST /v1/config/transport/imports` with `{"bundle": ...}`. The answer lists each item as create, update, unchanged or skipped, with a reason for each skip (for example, a custom field whose data type differs).
4. Apply it: the same call with `"dryRun": false`.

**Rules**
- Matching is by code.
- Nothing is deleted.
- Number ranges keep their local next number.
- A scoring profile arrives as a draft and is activated through its normal approval.
- The same bundle applies once per tenant.

The bundle is signed with `CONFIG_TRANSPORT_KEY`. Deployments that exchange bundles must share that key. A bundle edited by hand fails with `invalid_signature`.

## Enterprise tier (B10)
- **Move a tenant to its own database:** add the database in Terraform (`dedicated_databases`), apply, run the migrate task, then run the migrate task with the command `node dist/scripts/tenant-move.js move <tenant-id> <database> --by "<name>"`.
  - The tenant gets 503 with Retry-After for the copy (about a minute for a mid-size tenant, after a 35-second wait so every server sees the block).
  - The tool prints each table copied and fails without switching if any table does not match. Re-running is safe.
  - `GET /v1/platform/tenants/:id/moves` shows the history.
  - After a day in use, run `... evict <tenant-id> shared --by "<name>"`.
- **A customer key stops working:** `tenant.key_unavailable` in the tenant's security events, and an email to its administrators. Files answer 503 until the customer enables the key again or restores our access; the hourly check then restores the tenant by itself. Nothing on our side needs changing.
- **Failover to Hyderabad (real event):**
  1. Promote `erm-<env>-dr`.
  2. Point the `DATABASE_URL` and `DATABASE_OWNER_URL` secrets (replicated in Hyderabad) at its address.
  3. Start the API in `ap-south-2` from the same image (replicate the ECR repository there), with the replicated secrets and `EVIDENCE_BUCKET` / `ANCHOR_BUCKET` set to the DR buckets. The data, files and secrets are already in Hyderabad; the compute there is not built by this Terraform (infra/README.md, "Not in this code").
  4. Move DNS.
  5. Afterwards, rebuild a replica in the other direction.
- **Failover drill (every six months):** `ops/dr-failover-drill.sh` (see infra/README.md). A failed drill is recorded as failed; fix the cause and run it again.
- **Push:** `GET /v1/platform/jobs?name=notification-dispatch` shows delivery runs. A device whose token FCM or APNs rejects is marked `token_invalid` and gets nothing until the app registers again.

## Observability
- **Metrics:** `GET /metrics` in Prometheus format, with `Authorization: Bearer $METRICS_TOKEN` (required in production). Labels never carry tenant or user ids.
- **Tracing:** set `OTEL_EXPORTER_OTLP_ENDPOINT`, plus `OTEL_SERVICE_NAME` if wanted. Every request, Express route and SQL statement becomes a span. SQL spans carry the statement text but not parameter values. Responses carry a `trace-id` header.
- **Logs:** JSON lines in production. There is one `request` line per call, with route template, status, latency, `requestId`, `traceId` and `tenantId`. Problem responses carry the same `requestId`, so a user's error report leads straight to the log line and the trace.
- **Jobs:** `GET /v1/platform/jobs?name=<job>` (platform key) lists runs with their status, server, timing, result and error.

## SLOs (proposed)

| SLO | Target | Measured by |
|---|---|---|
| Availability | 99.9% of requests in 30 days not 5xx | `erm_http_request_duration_seconds_count{status="5xx"}` / all |
| Latency | 95% of reads under 500 ms | `histogram_quantile(0.95, sum by (le) (rate(erm_http_request_duration_seconds_bucket{method="GET"}[5m])))` |
| Event delivery | Webhooks start within 2 minutes of the change | `erm_outbox_backlog{measure="oldest_seconds"}` |
| Regulator clocks | The sweep runs at least every 15 minutes | `time() - erm_job_last_success_timestamp_seconds{job="regulatory-clocks"}` |

## Alerts (Prometheus rules)

| Alert | Expression | Why it matters |
|---|---|---|
| HighErrorRate | `sum(rate(erm_http_request_duration_seconds_count{status="5xx"}[5m])) / sum(rate(erm_http_request_duration_seconds_count[5m])) > 0.02` for 10 m | Users see failures |
| SlowReads | p95 GET latency `> 1` for 15 m | Burns the latency SLO |
| PoolSaturated | `max(erm_db_pool_connections{state="waiting"}) > 0` for 5 m | Requests queue for connections; next comes 503 `overloaded` |
| RegulatorySweepStale | `time() - max(erm_job_last_success_timestamp_seconds{job="regulatory-clocks"}) > 1800` | Deadline warnings may not go out (CERT-In 6 h) |
| AuditAnchorStale | `time() - max(erm_job_last_success_timestamp_seconds{job="audit-anchor"}) > 93600` | The tamper-evidence anchor was missed |
| OutboxBacklog | `erm_outbox_backlog{measure="oldest_seconds"} > 600` | The integration dispatcher is stuck |
| WebhooksDead | `increase(erm_webhook_deliveries{status="dead"}[1h]) > 0` | A customer receiver is failing; contact the tenant admin |
| RateLimitSpike | `sum(rate(erm_rate_limited_total[5m])) > 5` | Abuse or a misbehaving integration |
| DbRetries | `rate(erm_db_retries_total[10m]) > 1` | Contention; look at the slowest traces |

**Notes:**
- `erm_job_last_success_timestamp_seconds` is per server. Use `max` across servers, as above, because only one server runs each slot.
- Suggested dashboard: request rate and errors by route, p50/p95 latency, pool connections, job outcomes over time, outbox and webhook backlog, rate-limited requests.

## When something is wrong

| Symptom | Check | Fix |
|---|---|---|
| 503 `overloaded` | Pool waiting gauge; slow-query traces | Find the slow statement in traces; add servers only if the database has headroom |
| 503 `timeout` | Trace of the request | Narrow the query or add an index; don't raise the timeout first |
| 409 `busy` spikes | Traces with lock waits | Look for a long transaction or batch job holding row locks |
| A job didn't run | `/v1/platform/jobs?name=...` | `skipped_running` with an old heartbeat clears itself after the lease; `failed` shows the error |
| Webhook backlog grows | Dispatcher job history; receiver status codes in deliveries | Receivers returning 410 are disabled automatically; redeliver after the customer fixes theirs |
