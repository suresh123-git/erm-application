# Cryptography and key management policy

> **Draft for adoption.** Prepared from how the platform and its infrastructure actually work, so each statement can be evidenced. Your security and compliance owners adapt the roles and frequencies, then the Board or its delegate approves it. The policy only takes effect once approved.

| | |
|---|---|
| Owner | CISO |
| Approved by | _(Board / ITSC, date)_ |
| Review | At least yearly, and after a major incident or change |
| Maps to | ISO 27001 A.8.24; SOC 2 CC6.1, CC6.7; RBI 2026 Ch V-R; DPDP Rule 6 |
## Policy
1. **In transit:** TLS 1.2 or later everywhere (the load balancer uses `ELBSecurityPolicy-TLS13-1-2-2021-06`; the database forces TLS).
2. **At rest:**
   - The database, evidence, anchors, logs and secrets are encrypted with AWS KMS keys that rotate yearly.
   - A tenant can have its own key. Deleting that key makes its files unreadable (crypto-shredding).
3. **Application secrets:**
   - Integration secrets stored in the database are sealed with AES-256-GCM under `INTEGRATION_SECRET_KEY`.
   - Signing uses HMAC-SHA256 (download links, config bundles, sessions) or the identity provider's keys.
4. **No secrets in code.**
   - Keys live in Secrets Manager (production) or a git-ignored `.env` (development).
   - The secret scanner runs on every change with no allowlist.
5. Deprecated algorithms (MD5, SHA-1 for signatures, DES, RC4, TLS 1.0/1.1) are not used.
6. Key compromise is treated as an incident: rotate (`docs/runbooks/operations.md#secrets`), then investigate.

## Evidence
`infra/terraform/kms.tf`, `src/integration/secret-box.ts`, ADR-041 and ADR-046, gitleaks in CI.
