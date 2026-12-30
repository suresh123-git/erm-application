# Frontend decisions

Numbered after the backend's (ADR-071..077 are B10's). Backend decisions are in `decisions.md`.

## ADR-078 The web app lives in this repository, under web/
**Decision:** the frontend is a separate npm project in `web/` of the API repository, not a separate repository.
- Its API types are generated from `contracts/openapi.v1.json` in the same commit that changes the contract, and CI fails if they are stale (`npm run api:check`).
- It has its own `package.json` and lock file, so backend and frontend dependencies never mix. The backend image ignores `web/`.
- **Stack:** React 19, TypeScript 6 (same major as the backend), Vite, React Router, TanStack Query, openapi-fetch, i18next, Vitest with Testing Library and axe-core, Storybook.

## ADR-079 One client applies the API conventions
**Decision:** every call goes through `web/src/api/client.ts`, which applies the handover rules once:
- bearer token from the sign-in provider;
- `If-Match` from the last `ETag` seen for that path, on PATCH, PUT and DELETE;
- a fresh `Idempotency-Key` on every POST, so a retried POST is replayed by the server instead of repeated;
- two retries on `overloaded`, `timeout`, `rate_limited` and `tenant_moving`, honouring `Retry-After` (never on other 503s such as `tenant_key_unavailable`);
- problem details become `ApiProblem` (status, code, detail, field errors, request id);
- service states raise one app-wide banner (busy, workspace moving, key unavailable, maintenance, offline).

**Gap recorded:** most operations in the contract describe neither their responses nor their query parameters (the server validates them with zod). Screens declare the response shapes they use in `api/models.ts` and pass queries through `query()`. Adding response schemas and query parameters to the contract is a backend follow-up; when it lands, those casts go.

## ADR-080 Sign-in: OIDC code flow with PKCE, tokens in session storage
**Decision:**
- The browser is a public OIDC client (no secret). It uses the authorization code flow with PKCE through `oidc-client-ts`, renews silently, and signs out at the identity provider too.
- Tokens are kept in `sessionStorage`, so they end with the tab. The return path after sign-in is accepted only as a same-site path.
- Runtime settings come from `/config.json` (identity provider, client id, scope, audience), so one build runs in every environment. The file holds no secret.
- `authMode: "dev"` lets a developer paste a token from `npm run token:dev` against a local API. The API refuses dev tokens in production, so this mode can't be used there.
- A 401 opens a "session has ended" dialog over the page instead of navigating away, so unsaved input isn't thrown away.

## ADR-081 Ink and brass, from tokens, in two themes
**Decision:**
- The look approved on 23 Dec 2026 (UFN-10) is built from CSS variables in `web/src/theme/tokens.css`; components never use raw colours.
- **Light is the default.** Dark is a switch in the account menu; "System" follows the device. The choice is stored per user on the device and applied before first paint by `/theme-boot.js` (a file, not inline, so the content security policy needs no `unsafe-inline`).
- Fonts (Instrument Serif, Hanken Grotesk) are bundled from `@fontsource`, not loaded from Google, so no third party sees who opens the app.
- **Contrast is tested:** every text and background pair, and every severity chip on its tint, is checked for 4.5:1 in both themes (`contrast.test.ts`), because axe can't measure contrast in jsdom.
- **Severity:** the tenant's band codes map to four visual steps (low, medium, high, critical). Unknown codes show as neutral rather than guessing a colour. Severity is always shown with its word and score.
- **The risk terrain** replaces the coloured heat-map grid. Its contours are the tenant's band edges (lines of equal score). It carries a hidden table with the same data for screen readers; with linked points it is a group of links.

## ADR-082 Permission-aware rendering mirrors, never replaces, the server
**Decision:**
- `/v1/me/permissions` drives what the UI shows. `can(object, activity)` decides navigation and entry points; `canAt(object, activity, orgUnit)` decides a record's actions using the org tree's paths.
- Without the org tree (users who can't list org units), only exact scope matches pass, so the UI never shows an action the server will refuse.
- Records outside scope come back from the API as 404; the UI shows "this page doesn't exist", never "no access".
- Custom field definitions for forms come from `/v1/metadata/{objectType}`, which any signed-in user may read (corrected in ADR-086; F1 first used the CONFIG-only list).

## ADR-083 A people directory any signed-in user can search
**Decision:** `GET /v1/people?q=` (at least 2 characters, at most 20 results) and `GET /v1/people?ids=` (up to 100) return id, name, email and status of colleagues in the same tenant.
- **Why:** choosing a delegate, an owner or a handover recipient, and showing who did what, needed names; `/v1/users` is an admin list (IAM_USER display), so ordinary users couldn't pick anyone.
- Search returns only active people; lookups by id also resolve inactive people so old records keep their names. Erased people never match a search.
- Wildcards in the search text are escaped, and the result cap stops it being used to page through the whole organisation.

## ADR-084 Workflow definitions are readable; notifications carry their wording
**Decision:**
- `GET /v1/workflow-definitions` (WORKFLOW display) lists the registered workflows (states, approver roles, SLAs, transitions) for the read-only viewer. They stay defined in code.
- `GET /v1/notifications` now includes `subject`, `text` and `path`, rendered by the same templates as the email, so the notification centre and the inbox say the same thing.

## ADR-085 Documents past retention need legal-hold permission
**Decision:** `GET /v1/documents/retention-due` now requires EVIDENCE/LEGAL_HOLD. It had no permission check, so any signed-in user could read the titles of every document past retention in their tenant. Found while building the Data and retention screen; the e2e test now checks the refusal.

## ADR-086 Admin screens follow the server's rules, not their own
**Decision:**
- Updates send If-Match with the version the screen showed (detail GETs are tracked automatically; list rows send their `version`), so a stale edit is refused with the API's message instead of overwriting.
- Secrets (SCIM tokens, webhook signing secrets) are shown once, with a copy button and a plain note that they won't be shown again; third-party API tokens are typed into password fields and never displayed.
- Destructive steps (erase, remove role, revoke, delete role, turn off SSO) use a danger dialog that names what happens; erasure also asks for the person's name to be typed.
- Handover always runs a dry run first and shows how many items move and how many stay out of scope before the real handover.
- Custom field definitions for forms come from `/v1/metadata/{objectType}`, which any signed-in user may read (this replaces the F1 follow-up about CONFIG display).
- Work and admin screens load on first visit (route-level code splitting); the main bundle went from 536 kB to 363 kB.

## ADR-087 Register filters live in the URL
The register's filters and sort are query parameters, so a view can be bookmarked or shared, and a saved view is simply that query stored by the API. Quick views (mine, critical, drafts) are the same queries built in.

## ADR-088 Scores on screen come from the API's engine
The assessment form never computes a score itself: it calls `POST /v1/scoring-profiles/preview` with the profile and the chosen levels, the same code the API uses when it saves. The preview build mirrors this with a product of levels for sample data only.

## ADR-089 Appetite is resolved the way the API resolves it
The risk page marks the applicable tolerance using the API's rule: nearest org unit up the tree with an approved statement, then the nearest matching category, then the statement for all categories (`appetiteFor`, unit-tested). Breaches themselves are always the API's.

## ADR-090 A page shows history it already has
The risk aggregate carries the last 20 history entries, so the risk page shows them to anyone who can open the risk; the full audit lookup still needs audit rights.

## ADR-091 Evidence is fetched with the user's token and shown from a local copy
Previews and evidence files are fetched with the bearer token, turned into an object URL and shown in a frame with an empty `sandbox` attribute, so nothing in a file can run or reach the app. Downloads use the API's short-lived signed link instead of the token.

## ADR-092 No answers from the browser's HTTP cache
Every API request is sent with `cache: 'no-store'`. ETags track record versions for If-Match, but some fields are derived from other records (operating status, current scores) and change without a new version; a 304 would show stale values.

## ADR-093 Test results stay the API's
The test page shows what the result will be (any exception fails the control) and blocks submitting until the samples and a conclusion are in, but the result is set by the API on submit, and sign-off by someone else is enforced there.

## ADR-094 Coverage shows what applies by default
The coverage view hides requirements that don't apply to the chosen unit unless asked, and says why when nothing applies (no matching entity type), so an empty list isn't mistaken for full coverage.

## ADR-095 Regulator deadlines are counted by the API and only shown by the browser
The incident page counts down each regulator clock from the API's deadline and says how late a report is, but whether a clock started, its deadline and whether a report was late are the API's. The browser never works out a deadline from rules itself, so a change to a regulator's rule takes effect everywhere at once.

## ADR-096 The API serves the web app from the same address
The production image contains the web build and the API serves it (`WEB_DIST_DIR`): pages at `/`, the API at `/v1`. There is no CDN or separate web host, so every request stays in the Mumbai region behind the load balancer and WAF (India-only residency), tokens are never sent to another origin, and CORS isn't needed for the app. The page has a strict content security policy (scripts, styles and fonts only from the same address, connections only to it and the identity provider, no framing); fonts are kept as files rather than inlined so `font-src 'self'` holds. `/config.json` is generated from the environment, so one image runs everywhere.

## ADR-097 Approvers see what they are deciding on
An approval in My work and on Home names the record ("Risk: Cash in transit robbed"), and assessment and treatment steps link to their risk. The inbox API returns the record's title and its risk, so the list needs no extra calls.

## ADR-098 The UI end-to-end suite seeds its own tenant
`web/e2e` drives the 15 core workflows through the real screens against a real API. Each run seeds a fresh sandbox tenant and mints short-lived development tokens into a git-ignored file, so runs never depend on each other and no key is in the repository. The accessibility audit runs after the workflows, so every kind of record exists, and treats any content-security-policy refusal or server error as a failure.

## ADR-099 The vendor portal has its own session
Vendor contacts are not staff and never get a staff token. `/vendor` sits outside the signed-in app, keeps its own short session in the tab's session storage, and calls only `/v1/vendor-portal/*`. The invitation link is exchanged once, then removed from the address so it is not left in history or shared by copying the link.

## ADR-100 Screens check the same rules as the API before saving
Questionnaire definitions, impact analyses and vendor review ratings are checked in the browser with the API's own rules (at least two labelled options for a choice, every required impact cell filled, the residual rating worked out from the inherent tier and the score the way the API does, so the reviewer sees it before overriding), so people see every problem at once. The API still decides; its problems are shown against the question or field they name.

## ADR-101 A detail query never runs without an id
Every query that loads one record is disabled until it has an id, so an empty id can never fetch a list by accident. Each area's routes have an error page, so an unexpected failure offers a way back rather than a blank screen.

## ADR-102 The sandbox covers every role that has screens
The sandbox seeds the third-party, continuity and cyber data and people the F6 screens need, so the UI suite, the screenshots and the preview all run against realistic records without hand-made fixtures.

## ADR-103 Reviewers work from one queue
Assessments are reviewed from a single queue across vendors (`GET /v1/vendor-assessments`), filtered by status or lateness and limited to vendors the reviewer can see, rather than by opening each vendor. A vendor's owner cannot review its own assessment.

## ADR-104 Separation of duties is shown, not only enforced
Where the API refuses an action to someone because of who they are on the record (a plan’s preparer approving it, a workpaper’s preparer signing it off, the lead issuing the report, a policy version’s author approving it), the screen doesn’t offer the button and says in a line who can. People don’t find the rule by being refused.

## ADR-105 People asked to respond reach findings without audit rights
A finding’s named responder opens it from My work and responds there. The page loads only the finding for them, not the engagement, which they may not see, so no refused request happens behind the screen.

## ADR-106 Approvers see what a new policy version changes
A version waiting for approval is shown as a paragraph-by-paragraph comparison with the version in force (added and removed paragraphs marked, and announced to screen readers), with the full text one click away. Approvers judge the change, not the whole text again.

## ADR-107 Confirming a policy means ticking each one read
Each policy in an attestation is shown in full and ticked as read before Confirm is accepted. The confirmation sends the fingerprints of the texts shown, so it can’t be recorded against wording the person didn’t see.

## ADR-108 One picker for linking records
Linking an audit entity or mapping a policy uses one picker: choose the kind, then the record. Risks are searched; other kinds are listed. Each list loads only when its kind is chosen, so nobody is asked for data their role can’t read.

## ADR-109 Loss estimates speak in return periods and rupees
A scenario’s results lead with five numbers people ask about: expected loss a year, the 1-in-20 and 1-in-100-year losses, the average of the worst 1% and the share of years with any loss, in ₹ lakh and crore. The loss exceedance curve uses a log scale for amounts, marks the 1-in-20 and 1-in-100 points, can be read with the arrow keys, and has a table view with the same figures. Inputs are asked for as ranges with plain-words labels (“nine in ten losses fall between”), with the amount shown in lakh or crore as it is typed.

## ADR-110 Scenario and correlation checks run in the browser first
The scenario form repeats the engine’s rules (fewest ≤ most likely ≤ most, a high end above the low end, at most 10,000 events a year, a reason of at least 10 characters) and the portfolio dialog checks that the correlations can hold together (a Cholesky factor exists) before anything is sent. The API stays the authority; the browser’s copy only gives the reason beside the field.

## ADR-111 The author of an estimate never sees an Approve button
A person with approval rights who built a scenario sees why they can’t approve it instead of a button the API would refuse; a scenario with no run yet says it needs one. Replay reruns a stored run with its seed and inputs and reports whether the result is identical, so a model validator can check reproducibility from the screen.

## ADR-112 The risk network is a drawing with a list beside it
The network is laid out by a deterministic force layout, so the same risks land in the same places every time (and match a board pack). Arrow, dash and dot styles tell causes, makes-worse and tends-to-happen-with apart without colour; ring colour is the residual rating. Each circle is a link to the risk named in full; the abbreviated drawing text sits outside the link so its accessible name contains everything shown. Every link is also listed in words in a table, where it can be removed. A link that would make a loop of causes is refused with the API’s explanation and a way out.

## ADR-113 The report designer runs against the reporting store and downloads safe CSV
Reports are built from the API’s datasets as rows or totals, with filters suited to each field type, at most four group-bys, and a check of the definition before it runs. Results say how fresh the data is. CSV is built in the browser with every cell quoted and formula-like cells prefixed so a spreadsheet reads them as text. Saved reports can be shared; each viewer still sees only the rows their own access allows.

## ADR-114 Charts follow one system
Line charts use four validated categorical colours in fixed order, assigned to groups by name so a filter never repaints them; more than four groups draw the four largest and the table has all. Lines are 2px, points at least 8px, axes split into round steps, line-end labels are pushed apart so they never overprint, text uses text colours, and every chart has a table view and a keyboard-readable hover layer.

## ADR-115 AI output is marked, explained and never applied by itself
Every AI suggestion appears in one card style: a "Suggested by AI" badge, what it proposes, the evidence (quotes marked in the source text, the figures a draft may use), why, the confidence where the model gives one, who asked and when, and, for those who may read the call log, a link to the prompt as sent. Nothing changes until a person accepts. Accept and Reject appear only for people who hold the right the API checks for that kind of record (RISK CHANGE for a risk, COMPLIANCE CHANGE for a control, EVIDENCE UPLOAD for a document, REG_CHANGE REVIEW, EMERGING_RISK CHANGE); everyone else sees the suggestion read-only.

## ADR-116 People pick which parts of a list suggestion to accept
Suggestions made of several items (possible duplicates, requirements a control meets, requirements a regulatory change affects, facts found in a document) list each with its own tick box, all ticked to start; Accept sends only the ticked ones. Drafted summaries are edited in place before accepting; numbers that aren't in the computed figures are flagged after acceptance, as the API reports them.

## ADR-117 A highlight only marks text that is really there
Facts found in a document are marked in the viewer only when the text at the stored positions equals the quote, so a highlight never points at the wrong words (another version, a converted file). Quotes are always shown in the card as well, so nothing depends on the highlight.

## ADR-118 AI stays out of the way when it's off
The AI panels, buttons and My work tab content appear only when AI is on for the workspace and the task isn't switched off. Turning AI on asks for confirmation and states what the platform does: personal data replaced before sending, Indian regions only, a person accepts every suggestion, every call logged. When no model is set up for the installation, the settings page says so instead of offering a switch that would fail.

## ADR-119 The UI suite and sandbox run on the local stub model
The web-e2e CI job and the sandbox test start the API with `AI_PROVIDER=stub`: a deterministic stand-in that answers from the request's own context, so AI screens are tested end to end with no model account and no data leaving the runner. Production uses Amazon Bedrock in India (ADR-066). Sandbox regulatory items are labelled as samples written for testing, not as texts from any regulator.

## ADR-120 Assessments read as answers once submitted
An AI assessment being filled in shows choices for each NIST AI RMF item; once submitted or approved, each answer is shown as words (In place, Partly, Not in place, Doesn't apply) instead of disabled controls, which are hard to read. The assessor never sees an approve button for their own assessment; the screen says why. ISO/IEC 42001 objectives are shown by number only, since the standard's text is licensed.

## ADR-121 People see before saving that a project risk will escalate
The risk dialog shows the score as likelihood and impact change and says plainly when it reaches the project's threshold, because saving it sends the risk to the risk team. Project risks use the same risk terrain as the register, with contours at 5, 10 and the project's threshold; a score at the threshold is shown as critical. Only holders of PROJECT ESCALATE see the decision on an escalation; creating an enterprise risk asks for a category and owner, and a rejection needs a reason the project manager reads.

## ADR-122 Project members and ESG data owners work from My work
Most people who keep a project register or supply an ESG figure hold no project or ESG role. Their part lives under My work (My projects, ESG data), not in areas whose navigation depends on roles; the project and figure pages open for them as the API allows, without links to screens that would refuse them.

## ADR-123 ESG evidence attaches to the figure
Evidence for a figure is uploaded on the figure itself, so the person asked for it can attach it under the normal evidence permission and the BRSR Core readiness check sees it. The submit dialog lists the figure's documents to send with it and uploads new ones in place.

## ADR-124 Separation of duties is shown, not just enforced
Where the API refuses one person both steps, the screen does not offer the second: no review on a figure you sent, no activation of a key you registered, no apply or reject on a promotion you requested. Each says in one line who does it instead.

## ADR-125 The app knows when it is in a sandbox
`/v1/me` carries the tenant's kind. A sandbox shows a "Sandbox" marker in the top bar, and the promotions page changes with it: a sandbox asks and sees outcomes, production previews and decides. When production changed after a request, the page shows what would change now and the person applying confirms they checked it.

## ADR-126 No operator console until operators sign in as themselves
The platform endpoints (tenants, dedicated databases, DR, jobs) accept one shared platform key. A browser console would put that key in a web page and record no person against an action, so UPL-01..04 wait for per-person operator sign-in with MFA and an audit trail; operations keep using the runbooks and scripts meanwhile.

## ADR-127 The UI suite runs with the KMS test stand-in
The web-e2e job and the sandbox test start the API with `KMS_DRIVER=stub`, which checks keys locally, so customer-key screens are tested end to end without an AWS account. The setting is refused in production.

## ADR-128 Operators sign in as themselves
Platform routes accept an operator's bearer token: issued by the identity provider for the operator audience (`erm-operator`), with a second factor shown in `amr` or an accepted `acr`, for a person in `platform_operator`. Roles are viewer, operator and admin; each route names the least role it needs (reads viewer, changes admin unless marked), and closing a tenant needs admin even through the status route. The shared platform key still works for automation while `PLATFORM_KEY_ENABLED` is on, and counts as admin, but every use is recorded as "Platform key". A browser never holds the key.

## ADR-129 The operator trail is chained and records refusals
Every successful platform change and every attempt refused for lack of a role goes into `platform_audit` before the response is sent: who, what, the target, the request details with secret-looking fields removed, and a SHA-256 hash over the entry and the previous hash. The table is append-only at the database. The console can recompute the chain and names the first broken entry.

## ADR-130 The console is its own app inside the web build
`/operator` has its own session (its own OIDC client and storage keys), its own API client that only ever sends the operator token, and its own shell with an inverted band, so nobody mistakes it for a customer workspace. It calls only `/v1/platform/*`; the UI suite fails if it calls anything else. Times are shown in India Standard Time, since the console belongs to no tenant.

## ADR-131 Long platform operations stay on operations hosts
Tenant database moves and recovery drills run from scripts on an operations host and report their results to the API; the console shows them and the command to run, but doesn't start them, so a copy or failover never depends on a browser tab staying open.

## ADR-132 R1 redesign: refine ink and brass, don't replace it
Suresh approved the "Final" direction on the design canvas (30 Dec 2026) after comparing a refined, a glass and a corrected glass version. The identity stays: navy, muted blue-grey, Instrument Serif titles, Hanken Grotesk text, brass. What changes is structure and discipline: grouped sidebar, breadcrumbs, tabs under the title instead of a second column, one status chip, and token values tuned for contrast in both themes. Same token names, so every screen picked the change up without being rewritten.

## ADR-133 Glass for the shell, solid surfaces for content
The sidebar and top bar are frosted glass over a quiet contour backdrop. Cards, tables and dialogs stay on near-solid surfaces: light glass barely reads as glass, blur over long tables costs time on older laptops, and rows must stay sharp. People who ask for reduced transparency get solid chrome.

## ADR-134 Severity steps in weight, brass is a mark
Severity colours were the same lightness in light mode (Critical, High and Medium within 0.005 of each other), so they relied on hue. They now step: Low is an outline, Medium a light amber, High a stronger orange, Critical a solid red chip with white text; the contrast test checks the solid chip stands apart from the tints in both themes. Map dots use their own lighter set with a dark edge. Warning moved to a yellower amber, and brass is used only for marks (active nav, tabs, focus, the logo), never for text, links or badges, so it can't be read as "medium". Links are text colour; links in running text keep an underline. Severity chips have a square marker; status chips (states such as Active or Delivered) a round dot.

## ADR-135 Administration overview reads real counts, and only what each person may open
`GET /v1/admin/summary` returns the workspace facts in one call. It needs the same administrative permissions as the navigation, and each fact is null unless the person holds the right that opens that section, so the page never shows what the section would refuse. Recent configuration changes come from the existing audit ledger (`GET /v1/audit/config-changes`, AUDIT_LOG/DISPLAY): which kind of record, the action, who, and field names, never values. Home's "since" line on owned risks comes from the last month-end snapshot that records owners (`GET /v1/analytics/my-trend`); with no such snapshot it shows nothing rather than a guess.

## ADR-136 Sign-in says where you're going and why you can't get in
The sign-in screens use the Final direction: one glass panel on the terrain backdrop, with the logo's meridian drawn large in hairline on wide screens. Before handing over, the panel names the workspace and the identity provider ("Continue with Microsoft Entra ID") and says the password and second factor stay with that provider; these come from optional public `workspace` fields in `config.json` (`name`, `provider`, `help`), and without them the screen falls back to plain wording. A session that ended returns with `?reason=expired` and a notice. When the provider signs someone in but the workspace refuses, the API now gives distinct codes (`user_not_provisioned`, `user_inactive` with 403; `mfa_required`, `tenant_inactive` with 401) and the app shows a matching screen with the way out (sign out, or sign in again for a second factor) instead of an empty shell. The development token sign-in uses the same panel with a "Development only" marker. Light, dark and system can be chosen before signing in.
