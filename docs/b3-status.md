# B3 Controls and compliance: status against the backend blueprint

Task IDs match the tracker in the [ERM backend blueprint](https://claude.ai/artifact/Kj1EJn1m2ZE49QieYEGvCR).
Updated 21 Dec 2026.

| Task | Status | What exists / what is left |
|---|---|---|
| CTL-01 Control library | Done | C-numbering; type, nature, frequency, key flag, owner, org unit, custom fields |
| CTL-02 Risk-control mapping with design rating | Done | Change rights needed on both risk and control |
| CTL-03 Control self-assessments and attestations | Done | Attestation per period; "not operating" raises an issue; attestation requests by scope |
| CTL-04 Control and mapping-matrix APIs | Done | `/v1/controls`, `/v1/control-matrix`, `/v1/risks/{id}/control-effectiveness` |
| CTT-01 Test plans with sampling | Done | Plans key controls in scope; starting sample sizes by frequency (configurable later); testers cannot test their own controls |
| CTT-02 Test execution | Done | Steps, samples and exceptions; exceptions counted from samples |
| CTT-03 Reviewer sign-off; deficiencies raise issues | Done | Reviewer must differ from tester; failed key control → high issue; risk owners notified |
| CTT-04 Effectiveness roll-up into residual risk | Done | Design × operating per control; any failed key control makes the risk's set ineffective; risk owners are prompted to reassess (residual stays a human judgement) |
| CTT-05 Testing APIs | Done | |
| CMP-01 Framework catalog, cross-tenant, versioned | Done | 14 frameworks, 65 requirements (ADR-013) |
| CMP-02 India pack | In progress | Companies Act, SEBI LODR Reg 21, SEBI CSCRF, RBI IT governance, RBI IT outsourcing, IRDAI 2023, DPDP, CERT-In loaded at summary level. Left: full requirement detail from primary texts |
| CMP-03 Global pack | In progress | NIST CSF 2.0 functions, GDPR articles, ISO 27001 / ISO 31000 / COSO / SOC 2 structures. Left: licensed text loaded by tenants; NIST categories |
| CMP-04 Common-control mapping | Done | One control maps to requirements in many frameworks |
| CMP-05 Applicability and coverage gaps | Done | Entity types plus explicit decisions (ADR-014); covered, covered-but-untested, partial, gap |
| CMP-06 Legal review of labels | Not started | Needs counsel; every framework is marked `unreviewed` until then |
| EVD-01 Upload, virus scan, hash, versions | In progress | Done: type allowlist, size limit, hashes verified on download, versions. Left: ClamAV or cloud scanner adapter, S3 storage adapter |
| EVD-02 Evidence requests | Done | Assignee submits, someone else accepts or rejects |
| EVD-03 Retention and legal hold | Done | Retention rules per object type (8-year starting default); purge blocked by hold or retention; files removed, metadata kept |
| EVD-04 Signed URLs and previews | In progress | 5-minute HMAC-signed download links. Left: preview generation |

## Also moved forward by B3

| Task | Change |
|---|---|
| KRI-03 (B2) | Now done: persistent red breaches raise an issue |
| TRT-02 (B2) | Evidence-required actions now need an uploaded document, not a note |
| ISS-01 (B4) | Done early: issue model with sources (ADR-016) |
