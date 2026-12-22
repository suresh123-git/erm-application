# Secure development and change management policy

> **Draft for adoption.** Prepared from how the platform and its infrastructure actually work, so each statement can be evidenced. Your security and compliance owners adapt the roles and frequencies, then the Board or its delegate approves it. The policy only takes effect once approved.

| | |
|---|---|
| Owner | Engineering lead |
| Approved by | _(Board / ITSC, date)_ |
| Review | At least yearly, and after a major incident or change |
| Maps to | ISO 27001 A.8.25-8.32; SOC 2 CC8.1; RBI 2026 Ch V-I, V-K |
## Policy
1. **Reviewed changes only.** Every change goes through a pull request that someone other than the author reviews. Nobody pushes to `main` directly.
2. **CI gates must pass before merge:**
   - type checks and unit and end-to-end tests, including cross-tenant leak tests and the route × role permission matrix;
   - the API contract check, which fails on breaking changes;
   - CodeQL;
   - dependency review and `npm audit`;
   - gitleaks secret scanning;
   - the OWASP ZAP API scan;
   - Terraform validate and Checkov.
3. **Threat modelling.** New features that handle authentication, files, outbound calls or cross-tenant data are threat-modelled first (`docs/security/threat-model.md`).
4. **Dependencies:**
   - versions are pinned;
   - a release must be at least two weeks old before adoption;
   - Dependabot proposes updates.
5. **Database migrations:**
   - they only add, so the previous version keeps working during a rollout;
   - an applied migration is never edited (checksums enforce this).
6. **Deployment:**
   - deploys are rolling, with automatic rollback (ECS circuit breaker);
   - the migration task runs before the new version.
7. **Emergency changes** follow the same gates. Only approval may be given after the fact, within one working day.

## Evidence
`.github/workflows/ci.yml`, `contracts/openapi.v1.json`, `docs/decisions.md`.
