# Logging and monitoring policy

> **Draft for adoption.** Prepared from how the platform and its infrastructure actually work, so each statement can be evidenced. Your security and compliance owners adapt the roles and frequencies, then the Board or its delegate approves it. The policy only takes effect once approved.

| | |
|---|---|
| Owner | Engineering lead |
| Approved by | _(Board / ITSC, date)_ |
| Review | At least yearly, and after a major incident or change |
| Maps to | ISO 27001 A.8.15-8.17; SOC 2 CC7.2; CERT-In (i), (iv); RBI 2026 Ch V-J, VI; DPDP Rule 6 |
## Policy
1. **What is logged:**
   - the access log for every request;
   - application errors;
   - security events (sign-ins, refusals, permission changes, SCIM and SAML activity);
   - VPC flow logs, WAF logs and database logs.
2. **Retention and location:**
   - Logs are kept at least 400 days, which meets the CERT-In 180-day and DPDP one-year rules.
   - They are stored in India and encrypted.
3. **Clocks** synchronise to NIC or NPL time, or to Amazon Time Sync traceable to them.
4. **The audit trail:**
   - Every change to customer data writes a hash-chained change log entry.
   - A daily anchor is written to S3 Object Lock in compliance mode.
   - The chain is re-checked nightly; a mismatch pages the on-call engineer.
5. **Alerts** go to the on-call engineer for:
   - audit-chain breaks;
   - uploads refused because scanning is down;
   - 5xx rate;
   - database CPU and storage;
   - SLO burn (`docs/runbooks/operations.md`).
6. **No sensitive data in logs.** Logs never hold passwords, tokens, keys or customer field values. Events and webhooks carry field names only.

## Evidence
`infra/terraform/monitoring.tf`, `src/audit/`, ADR-046.
