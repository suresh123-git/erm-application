# Access control policy

> **Draft for adoption.** Prepared from how the platform and its infrastructure actually work, so each statement can be evidenced. Your security and compliance owners adapt the roles and frequencies, then the Board or its delegate approves it. The policy only takes effect once approved.

| | |
|---|---|
| Owner | CISO |
| Approved by | _(Board / ITSC, date)_ |
| Review | At least yearly, and after a major incident or change |
| Maps to | ISO 27001 A.5.15-5.18, A.8.2-8.5; SOC 2 CC6.1-6.3; RBI 2026 Ch V-L |
## Policy
1. **Least privilege.** Access is granted by role, scoped to an org unit, and only as far as the job needs. Roles are defined as object plus activity (for example `RISK / CHANGE`).
2. **Single sign-on.** People sign in through the organisation's identity provider (OIDC or SAML). The platform holds no passwords.
3. **Multi-factor authentication** is required:
   - for every administrator and every user with privileged roles;
   - for all users of tenants that set `requireMfa`;
   - for all cloud console and CI access.
4. **Joiners, movers and leavers** are driven by the identity provider through SCIM or the HRIS feed.
   - A leaver loses access the moment their account is disabled.
   - Their work is handed over (`/v1/users/:id/handover`) within 5 working days.
5. **Segregation of duties.** The platform enforces:
   - requester ≠ approver;
   - tester ≠ reviewer;
   - the person remediating an issue ≠ the person validating it.
6. **Reviews.** Access is reviewed quarterly for privileged roles and half-yearly for everyone else.
7. **Production.**
   - Nobody has standing access to production data.
   - Break-glass access needs CISO approval, is time-limited and is logged.
   - The API runs as a database role that cannot bypass row-level security.
8. **Service credentials** (SCIM tokens, integration secrets) are issued per integration, expire, and are revoked when no longer needed.

## Evidence
Permission matrix test, SoD tests, SCIM and SAML tests (`test/phase1.e2e.test.ts`, `test/adapters.e2e.test.ts`), the `auth.sign_in` and `iam.*` security events.
