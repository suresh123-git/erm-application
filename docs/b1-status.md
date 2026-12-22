# B1 Foundation: status against the backend blueprint

Task IDs match the tracker in the [ERM backend blueprint](https://claude.ai/artifact/Kj1EJn1m2ZE49QieYEGvCR).
Updated 21 Dec 2026.

| Task | Status | What exists / what is left |
|---|---|---|
| FND-01 Repo, modular-monolith skeleton, CI | Done | NestJS 12 app, module per domain, GitHub Actions (typecheck, unit, e2e, build, OpenAPI, npm audit) |
| FND-02 Tenant registry and resolution | Done | `tenant` table, platform API, tenant from the token claim, cached active check |
| FND-03 Schema conventions, migrations, RLS | Done | Checksummed migration runner, `app_enable_tenant_rls`, forced RLS everywhere |
| FND-04 Cross-tenant leak tests in CI | Done | `test/tenant-isolation.e2e.test.ts`, including a catalog check that fails on any unprotected table |
| FND-05 Environments as code, secrets, per-tenant KMS keys | In progress | Dockerfile and compose done. Left: cloud IaC, secret manager, per-tenant KMS keys |
| FND-06 Observability baseline | In progress | Request ids, JSON logs in production, health endpoint. Left: metrics and traces (OpenTelemetry) |
| IAM-01 SSO (OIDC, SAML), MFA | In progress | OIDC verification with JWKS discovery. Left: SAML through an IdP broker, MFA policy at the IdP, tested against a real IdP |
| IAM-02 SCIM 2.0 provisioning | Not started | |
| IAM-03 Permission catalog | Done | Object + activity catalog, seeded by migration |
| IAM-04 Org-scoped roles with inheritance | Done | Materialized-path scope checks |
| IAM-05 Segregation-of-duties checks | Done | Self-assignment and self-approval blocked |
| IAM-06 Admin APIs | Done | Users, roles, assignments, org units |
| IAM-07 /me/permissions | Done | |
| AUD-01 change_log writer | Done | Same transaction as the change; field-level items |
| AUD-02 Hash chain and WORM anchor | In progress | Chain and anchors done with a file adapter. Left: S3 Object Lock adapter |
| AUD-03 Record history API | Done | `GET /v1/audit/history/{type}/{id}` |
| AUD-04 Security event log | In progress | Permission denials, role and status changes, chain results. Left: sign-in events, exports (no exports exist yet) |
| AUD-05 Chain verification job with alerting | Done | Nightly verify-then-anchor; a broken chain logs `alert=audit_chain_broken` and raises a security event |
| CFG-01 Versioned, effective-dated customizing | In progress | Versions and change history on custom fields; effective dates on org units and assignments. Left: generic effective-dated config, used first by scoring profiles in B2 |
| CFG-02 Number ranges | Done | Gap-free, concurrency-tested |
| CFG-03 Custom fields with schema registry | Done | Definitions plus `validateExt` |
| CFG-04 Config transport sandbox to production | Not started | |
| CFG-05 Config admin APIs | Done | |
| CFG-06 UI metadata endpoint | Done | |
| WFL-01 Durable workflow engine | In progress | Database state machine (ADR-006). Left: durable engine for long-running integration flows |
| WFL-02 State machines per object | Done | Definition validation included |
| WFL-03 Approvals with SLA and escalation | Done | |
| WFL-04 Delegation and out-of-office | Not started | |
| WFL-05 Notifications: email, in-app, Teams/Slack, digests | In progress | In-app done; email behind a port with a log adapter. Left: real email, Teams/Slack, digests |
| WFL-06 Work inbox API | Done | |
