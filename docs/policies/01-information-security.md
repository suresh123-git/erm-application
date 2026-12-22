# Information security policy

> **Draft for adoption.** Prepared from how the platform and its infrastructure actually work, so each statement can be evidenced. Your security and compliance owners adapt the roles and frequencies, then the Board or its delegate approves it. The policy only takes effect once approved.

| | |
|---|---|
| Owner | CISO |
| Approved by | _(Board / ITSC, date)_ |
| Review | At least yearly, and after a major incident or change |
| Maps to | ISO 27001 cl. 5.2, A.5.1; SOC 2 CC1, CC2; RBI 2026 Ch III-B; IRDAI 2026 governance |
## Purpose
Protect the confidentiality, integrity and availability of the ERM platform and the customer data it holds, and meet the regulators' rules that apply to us and to our customers.

## Scope
The platform, its infrastructure (AWS, `ap-south-1` and `ap-south-2`), the source code, CI/CD pipeline, people with access, and suppliers who process customer data.

## Policy
1. Security is owned. The CISO is accountable, the engineering lead runs the controls day to day, and every employee is responsible for following these policies.
2. Every policy in this set is reviewed at least once a year and approved by the Board or the IT Strategy Committee.
3. Risks to information are recorded in the risk register (our own ERM tenant) and treated within the risk appetite the Board sets.
4. Customer data is isolated per tenant. Isolation is enforced by the database (forced row-level security), not only by application code, and is tested in CI on every change.
5. Exceptions to any policy are time-limited, risk-accepted by the CISO in writing, and recorded as a risk with an owner.
6. Breaches of these policies are handled under the disciplinary process.

## Evidence
`docs/security/threat-model.md`, `docs/security/readiness.md`, tenant isolation tests (`test/tenant-isolation.e2e.test.ts`).
