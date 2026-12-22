# Supplier and third-party security policy

> **Draft for adoption.** Prepared from how the platform and its infrastructure actually work, so each statement can be evidenced. Your security and compliance owners adapt the roles and frequencies, then the Board or its delegate approves it. The policy only takes effect once approved.

| | |
|---|---|
| Owner | Head of procurement with the CISO |
| Approved by | _(Board / ITSC, date)_ |
| Review | At least yearly, and after a major incident or change |
| Maps to | ISO 27001 A.5.19-5.23; SOC 2 CC9.2; RBI Outsourcing Directions 2025 |
## Policy
1. **Register.** Suppliers that process customer data or run part of the service are listed in a supplier register with their data location and sub-processors. Today these are AWS, the email provider and the identity providers customers bring.
2. **Due diligence and contracts:**
   - Due diligence comes before the contract.
   - Contracts give audit rights, require breach notice to us within 6 hours, and keep data in India where the customer needs it.
3. **Reviews:**
   - Critical suppliers are reviewed yearly, using their SOC 2 or ISO 27001 reports.
   - Concentration risk (a single cloud provider) is recorded as a risk with an exit plan.
4. **Customer obligations.** We support our regulated customers' own outsourcing duties: audit and RBI inspection rights, sub-processor change notice and exit assistance with data return.

## Evidence
Supplier register (to be created), contracts, `docs/security/readiness.md`.
