# B7 Audit management and policy: status against the backend blueprint

Task IDs match the tracker in the [ERM backend blueprint](https://claude.ai/artifact/Kj1EJn1m2ZE49QieYEGvCR).
Updated 22 Dec 2026. Migration `0020_b7_audit_policy.sql`.

## Audit management (AUM)

| Task | Status | What exists |
|---|---|---|
| AUM-01 Audit universe and risk-based annual plan | Done | Entities linked to risks, controls, processes, vendors and assets; explained 0–100 priority; plan proposed within capacity, adjusted, approved by someone else (ADR-057) |
| AUM-02 Engagements, workpapers and sign-offs | Done | Lead and separate reviewer; preparer and reviewer sign-offs; review notes; evidence attaches to workpapers; readiness check; report with stored hash (ADR-058) |
| AUM-03 Findings become issues with management responses | Done | Condition, criteria, cause, effect, recommendation; response by the named auditee; agreed actions become issues on issue of the report; disagreements stay on the report |
| AUM-04 Time-boxed, scoped access for auditors | Done | Grants of at most 180 days on top of role assignments; every request logged; ends on date or when the engagement closes (ADR-059) |

## Policy and governance (POL)

| Task | Status | What exists |
|---|---|---|
| POL-01 Policy library with versions and owners | Done | Policies, full-text versions with hashes, one in progress at a time, drafts private, published readable by all employees (ADR-060) |
| POL-02 Review cycles and approvals | Done | Approval by someone other than the author, future-dated publication, periodic review with no-change or revision, owner reminders |
| POL-03 Employee attestation campaigns | Done | Audience by org unit and role, joiner refresh, attest against the text hash, decline with reason, excuse, close as overdue, results by org unit |
| POL-04 Policy mapping to requirements and controls | Done | Mappings to requirements, controls and risks; coverage per framework: covered, control only, gap (ADR-061) |

## Roles added
`CHIEF_AUDIT_EXECUTIVE`, `INTERNAL_AUDITOR`, `POLICY_MANAGER`. Compliance officers approve policies. Employees read published policies. The read-only auditor role can display audit and policy records.

## Tests
`src/internal-audit/rules.spec.ts`, `test/b7-audit.e2e.test.ts`, `test/b7-policy.e2e.test.ts`.
