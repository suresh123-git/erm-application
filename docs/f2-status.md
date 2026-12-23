# F2 Administration and work screens: status (23 Dec 2026)

Code: `web/src/features/work`, `web/src/features/admin`. Decisions: ADR-083..086 in `decisions-frontend.md`.

| Task | What | Status |
|---|---|---|
| UAD-01 | People (list, add, edit, deactivate), roles (custom roles, permission grid, system roles read-only), role assignments with scope and dates | Done |
| UAD-02 | Scoring scales and bands (versions, draft editing, preview, activate now or on a date, cancel schedule), risk categories, custom fields, record numbering | Done |
| UAD-03 | Record history viewer: on a person's page and as a lookup by record type and ID | Done |
| UAD-04 | Workflow definitions viewer (new endpoint `GET /v1/workflow-definitions`) | Done |
| UAD-05 | Single sign-on (SAML) set-up with the values to give the IdP; multi-factor rule and accepted values | Done |
| UAD-06 | SCIM tokens: create (shown once), revoke, last used | Done |
| UAD-07 | Jira and ServiceNow connectors, webhooks (create, edit, test, new secret, deliveries, on/off), HR feed instructions | Done |
| UAD-08 | Teams and Slack channels | Done |
| UAD-09 | Security events (filter by type) and audit-chain and anchor verification | Done |
| UAD-10 | Workspace export (build, download), configuration transport (export, check, import), documents past retention | Done |
| UWK-01 | My work: approvals with approve or send back (reason required), my requests, everything I hold | Done |
| UWK-02 | Notification centre with the email's wording, unread count on the bell, mark read; email preferences per notification | Done |
| UWK-03 | Out of office: cover by a colleague from the people directory, optionally for one role | Done |
| UWK-04 | Leaver handover (dry run first) and DPDP erasure | Done |
| UOR-01 | Org tree editor: add under a parent, rename, close on a date, entity types; closed units hidden by default | Done |
| UOR-02 | Objectives (owner, period, parent) and risk taxonomy | Done |

**Backend changes in this milestone** (small, each with e2e tests): people directory `GET /v1/people`; `GET /v1/workflow-definitions`; notifications include rendered `subject`, `text`, `path`; `GET /v1/documents/retention-due` now needs EVIDENCE/LEGAL_HOLD (it was open to every signed-in user).

**Checks:**
- 100 web tests (16 new in F2 screens, plus a test that every text key has English wording), with axe on each screen tested.
- All 16 new screens screenshotted against a local API with a sandbox tenant, with no failed API calls.
- Eight flows run in a real browser against that API: approve a risk, set up cover, create a role and save permissions, add an org unit, check a handover, edit a draft scoring version and preview a score, add a choice field, save email preferences.
- Backend: 360 tests pass.

## Follow-ups
- The sandbox's active scoring profile endpoint doesn't return the profile name; the screen takes it from the versions list.
- 150 routes rely on scope checks inside their services rather than a route permission. That is the intended pattern, but the retention-due gap shows it's worth a one-off review of each.
- Out-of-office dates use the browser's time zone; switch to the tenant's zone with the F3 date picker.
