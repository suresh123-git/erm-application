# Data protection and privacy policy

> **Draft for adoption.** Prepared from how the platform and its infrastructure actually work, so each statement can be evidenced. Your security and compliance owners adapt the roles and frequencies, then the Board or its delegate approves it. The policy only takes effect once approved.

| | |
|---|---|
| Owner | Data Protection Officer |
| Approved by | _(Board / ITSC, date)_ |
| Review | At least yearly, and after a major incident or change |
| Maps to | DPDP Act 2023 and Rules 2025; GDPR where applicable; ISO 27001 A.5.34; SOC 2 P1-P8 |
## Policy
1. **Roles.** For customer data we are a **data processor**; each customer tenant is the data fiduciary. For our own staff and prospects, we are the fiduciary.
2. **What we collect.** We process only what the service needs: names, work email, role, org unit, and the records customers enter.
3. **Requests from people.**
   - Requests to access, correct or erase data are answered within 90 days.
   - Erasing a former user's personal data (`/v1/users/:id/erase`) keeps the audit trail but removes identifying fields.
4. **Location.** Data stays in India (`ap-south-1`, with replicas in `ap-south-2`). Any transfer abroad needs DPO approval and must meet the central government's conditions (DPDP Rule 15).
5. **Breaches** follow the incident response policy, including the 72-hour report.
6. **Contact.** The DPO's contact details are published, and appear in every reply to a data request.

## Evidence
Erasure and handover tests, `docs/compliance/legal-review.md`, tenant export and purge.
