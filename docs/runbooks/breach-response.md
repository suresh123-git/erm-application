# Runbook: security incident and personal data breach

Clocks start when the organisation becomes **aware**. Record the incident in the platform at once (`POST /v1/incidents/intake`, `cyber` and `personalDataInvolved` set), so the regulator clocks run and every step is audited.

## First hour
1. **Open an incident in the platform.** Check that the clocks started; `GET /v1/incidents/{id}` lists them.
2. **Assemble the team.** Name an incident lead, security, legal or DPO, engineering, and communications.
3. **Contain the incident.** Revoke tokens at the IdP; rotate `INTEGRATION_SECRET_KEY`, the platform key and database passwords if they could be exposed; disable affected webhooks and connectors (`POST /v1/connectors/{id}/active`).
4. **Preserve evidence.**
   - Export security events (`GET /v1/security-events`) and infrastructure logs.
   - Do not purge anything.
   - Put relevant documents under legal hold.

## Regulator deadlines (from the seeded rules; confirm with legal)

| Rule | Who | When | Platform clock |
|---|---|---|---|
| CERT-In | Indian Computer Emergency Response Team | 6 hours from noticing a reportable cyber incident | `CERTIN_6H` |
| RBI (regulated entities) | Reserve Bank of India | 6 hours, per current directions (verify) | `RBI_CYBER_6H` |
| DPDP | Data Protection Board of India; also affected data principals | Intimation without delay; detailed report within 72 hours | `DPDP_72H` |
| GDPR (EU personal data) | Lead supervisory authority | 72 hours where feasible | `GDPR_72H` |

Record each submission against its clock (`POST /v1/regulatory-clocks/{id}/submission`) with the acknowledgement reference, or mark it not required, with the reason (`/not-required`). The incident cannot close while any clock is pending.

## Within 72 hours
- **Scope the breach.** Establish the tenants affected, the data categories, the number of people and the time window. Use the change log (`GET /v1/audit/history/...`) and the event feed to see what changed.
- **Notify.**
  - Tell affected customers' tenant admins in writing.
  - For DPDP, prepare the notice to data principals: nature, extent, timing, likely consequences, mitigation, and a contact.
- **Fix the cause.** Record the root cause and raise issues for the fixes from the incident (`POST /v1/incidents/{id}/issues`). The issues follow independent validation.

## Afterwards
- Hold a post-incident review within 10 working days and update the threat model.
- Record losses on the incident ledger.
- Check that log retention met 180 days for the period involved.
