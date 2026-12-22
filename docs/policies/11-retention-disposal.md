# Data retention and disposal policy

> **Draft for adoption.** Prepared from how the platform and its infrastructure actually work, so each statement can be evidenced. Your security and compliance owners adapt the roles and frequencies, then the Board or its delegate approves it. The policy only takes effect once approved.

| | |
|---|---|
| Owner | Data Protection Officer |
| Approved by | _(Board / ITSC, date)_ |
| Review | At least yearly, and after a major incident or change |
| Maps to | ISO 27001 A.5.33, A.8.10; SOC 2 C1.2, P4.2; Companies Act s.128(5); DPDP Rule 8 |
## Policy
1. **Retention periods:**

   | Data | Kept for |
   |---|---|
   | Customer data | the contract, then 30 days for export, then purged with `app_purge_tenant` |
   | Evidence | each tenant's retention rules (default 8 years); legal hold overrides them |
   | Audit chain and anchors | 7 years |
   | Security events | at least 730 days |
   | Logs | 400 days |
   | Backups | 35 days |

2. **Disposal:**
   - Disposal is logged.
   - Encrypted data is disposed of by deleting the data and, for a departing tenant with its own key, the key.
3. **Legal hold** stops every disposal of the records it covers until lifted.
