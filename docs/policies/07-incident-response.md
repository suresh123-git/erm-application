# Incident response policy

> **Draft for adoption.** Prepared from how the platform and its infrastructure actually work, so each statement can be evidenced. Your security and compliance owners adapt the roles and frequencies, then the Board or its delegate approves it. The policy only takes effect once approved.

| | |
|---|---|
| Owner | CISO |
| Approved by | _(Board / ITSC, date)_ |
| Review | At least yearly, and after a major incident or change |
| Maps to | ISO 27001 A.5.24-5.28; SOC 2 CC7.3-7.5; CERT-In (ii); DPDP Rule 7; RBI 2026 Ch V-Z |
## Policy
1. **Report fast.** Anyone who suspects an incident reports it at once to the on-call engineer and the CISO.
2. **Classify.** Classify against CERT-In Annexure I.
   - A reportable incident goes to CERT-In within **6 hours** of noticing it.
   - A personal data breach goes to affected people and the Data Protection Board without delay, with a full report within **72 hours** (DPDP Rule 7, from 13 May 2027).
3. **Help customers report.** We notify affected customer tenants within 24 hours, so they can meet their own clocks: RBI 6 hours, SEBI 6 hours, IRDAI 6 hours.
4. **Preserve evidence.** Keep logs, snapshots and the audit chain, and do not rotate keys that are evidence until the CISO agrees.
5. **Close properly.** Every incident ends with a root-cause analysis and corrective actions, tracked to closure in our ERM tenant.
6. **Test the plan.** The Cyber Crisis Management Plan is tested at least yearly in a tabletop exercise.

## Procedure
`docs/runbooks/breach-response.md`.
