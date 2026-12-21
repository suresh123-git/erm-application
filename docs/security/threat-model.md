# Threat model: ERM backend API

Method: STRIDE over the trust boundaries below. Reviewed 21 Dec 2026 for B5. An **external penetration test is still required** (SEC-01) and should use this document as its scope.

## System and trust boundaries

| Boundary | Crosses it | Main controls |
|---|---|---|
| Internet → API | Browser and integration clients with OIDC bearer tokens | TLS at the edge; helmet headers; CORS allow-list; rate limiting; zod validation on every body and parameter; problem+json errors without stack traces |
| API → PostgreSQL | Runtime role `erm_app` (NOBYPASSRLS) | Forced RLS on every tenant table (tested); tenant bound per transaction; append-only ledgers enforced by grants and triggers |
| API → identity provider | JWKS fetch, token verification | Issuer, audience and expiry checked; tenant from a configured claim; inactive users refused |
| API → outbound (webhooks, Jira) | Tenant-configured URLs | https only, public addresses only, no redirects, timeouts, encrypted secrets (ADR-024) |
| Platform operator → API | `x-platform-key` for tenant creation | Separate key, minimum 32 characters, separate route set |
| Files | Evidence uploads, CSV imports | Type allowlist, size limits, malware-scanning port, SHA-256 checked on download, signed short-lived links |

## STRIDE findings

| Threat | Example | Mitigation in place | Residual risk / action |
|---|---|---|---|
| **Spoofing** | Forged token; token for another tenant | OIDC verification; `AUTH_MODE=dev` is rejected in production by config; the tenant comes only from the token | Use short token lifetimes at the IdP and enforce MFA there (customer IdP setting) |
| **Spoofing** | Fake webhook to a customer | Standard Webhooks HMAC signature with a per-subscription secret | Customers must verify signatures and timestamps; documented in docs/handover.md |
| **Tampering** | Editing audit history or scores | Hash-chained change log with daily external anchors; append-only ledgers; frozen board packs with a trigger | Anchors should go to S3 Object Lock in production (adapter pending) |
| **Tampering** | Formula injection through exports | XLSX cells starting with `= + - @` are prefixed | None known |
| **Repudiation** | "I didn't approve that" | Every write is audited with actor and request id; approvals record the approver; segregation-of-duties checks | Ship logs to a write-once store (SEC-05) |
| **Information disclosure** | Cross-tenant read | Forced RLS, tested in CI by attempting cross-tenant reads and writes through SQL and the API | Periodic re-test in the pen test |
| **Information disclosure** | Within-tenant over-reach | Org-scoped visibility (404 outside scope); board members see released packs only; scheduled exports built per recipient | Field-level restrictions (e.g. loss amounts) not yet modelled |
| **Information disclosure** | Webhook payload leaks data | Thin events: ids and field names only (ADR-023) | None known |
| **Information disclosure** | Secrets in the database | Webhook and connector secrets encrypted with a key held outside the database | Move the key to KMS with rotation |
| **Denial of service** | Large uploads or imports, expensive queries | Size limits (uploads, 10 MB CSV, 20k rows); throttling; per-query org scoping indexed; performance tested at 10k risks / 1M scores | Per-tenant quotas and statement timeouts to be set in production config |
| **Elevation of privilege** | Self-approval, editing system roles | SoD checks on approvals, validation, extensions and tests; system roles not editable; HRIS feed cannot change roles | None known |
| **Elevation of privilege** | SSRF from webhook or Jira URLs | URL policy refuses private, loopback and link-local addresses and http | DNS rebinding: pin resolved addresses or use an egress proxy (ADR-024) |

## Out of scope here
Frontend (covered with F-milestones), customer IdP configuration, physical and hosting controls (cloud provider's SOC 2).
