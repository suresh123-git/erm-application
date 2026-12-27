# Go-live runbook (ULV-04)

How to take the platform live for a first customer: what must be true beforehand, the order of work on the day, how to check it worked, and how to back out. It links to the detailed runbooks rather than repeating them.

| Read with | For |
|---|---|
| `infra/README.md` | Building the AWS environment (Mumbai, with a Hyderabad copy) |
| `docs/runbooks/operations.md` | Secrets, probes, capacity, sign-in, alerts, day-to-day fixes |
| `docs/runbooks/backup-restore.md` | Restores and the restore drill |
| `docs/runbooks/breach-response.md` | A suspected breach or leaked key |
| `docs/signoff/phase1-signoff.md` | The backend sign-off pack and its open items |

Roles used below: **release lead** (runs the day), **DevOps**, **customer admin** (the customer's platform owner), **CRO** (signs off), **CISO**.

## 1. Before go-live: all must be true

Nothing on this list can be done on the day itself.

| # | Check | Owner | Evidence |
|---|---|---|---|
| 1 | Every open item in `phase1-signoff.md` is closed or accepted in writing: Terraform applied, real identity provider with MFA, legal review, licensed framework text loaded, external penetration test, restore drill, policies approved | Release lead | Signed sign-off table |
| 2 | CI is green on the release commit, including the UI suite (15 core workflows) and the accessibility audit (both themes, WCAG 2.2 AA with colour contrast) | Release lead | CI run link |
| 3 | The design-partner pilot (ULV-03) ran on staging with the customer's real files and its findings are fixed or accepted | Product | Pilot notes |
| 4 | Staging runs the exact image to be released, and the checks in section 4 pass there | DevOps | Check output |
| 5 | The identity provider has a client for the web app (see section 2) and a test user per role signs in with MFA on staging | Customer IT | Screenshot of each role's Home |
| 6 | Alerts reach a monitored mailbox; someone is on call for the first two weeks | DevOps | Test alert received |
| 7 | The customer's legacy data is exported to CSV and the column mapping has been tried in a staging dry run with zero unexplained problems | Customer admin | Dry-run reconciliation |
| 8 | A communication to users is ready: the address, how to sign in, who to ask | Customer admin | Draft message |

## 2. Settings that change per environment

The image is the same everywhere. The web app is inside it and is served by the API from the same address (ADR-096), so there is no separate web hosting and no CDN: all traffic stays in the Mumbai region behind the load balancer and WAF.

| Setting | Value | Notes |
|---|---|---|
| `OIDC_ISSUER` | The identity provider's issuer URL | Also added to the page's allowed connections for sign-in |
| `OIDC_AUDIENCE` | `erm-api` unless the provider needs another | Must match the access token's `aud` |
| `WEB_OIDC_CLIENT_ID` | The web app's client id at the provider (default `erm-web`) | Public client, authorisation code with PKCE, no secret |
| `WEB_PRODUCT_NAME` | The name shown in the app (default `Meridian`) | |
| `APP_BASE_URL` | `https://<your domain>` | Used in e-mail links |

Register these at the identity provider for the web client:
- Redirect URI: `https://<your domain>/auth/callback`
- Sign-out redirect URI: `https://<your domain>/signed-out`
- Web origin (for CORS at the provider): `https://<your domain>`

The page is served with a strict content security policy: scripts, styles and fonts only from the same address, connections only to the same address and the identity provider, no framing by other sites. If a customer needs another connection (for example a second identity provider), change `webCsp()` in `src/web-hosting.ts` in a reviewed change. Never loosen it on a server by hand.

## 3. The day

Times are relative to opening for users (T). Stop at any failed check and use section 6.

| When | Step | Who |
|---|---|---|
| T−1 day | Freeze changes in the legacy register. Take its final export | Customer admin |
| T−1 day | Build and push the release image tagged with the git SHA; note the previous image tag for rollback | DevOps |
| T−4 h | Run the migration task, then update the API service to the new image (`infra/README.md`, "Each deploy"). Migrations only add, so the previous image keeps working | DevOps |
| T−4 h | Run the release checks in section 4 | DevOps |
| T−3 h | Create the tenant with the platform key (`POST /v1/platform/tenants`), set its limits, and, if it has its own key, set it (`PUT /v1/tenant/security`) | DevOps |
| T−3 h | Connect SCIM from the identity provider so people and their departments arrive (`docs/scim.md`); check the user count matches | Customer IT |
| T−3 h | Customer admin signs in and sets up: organisation, roles and assignments, scoring, appetite, frameworks that apply, regulator rules, out-of-office cover | Customer admin |
| T−2 h | Load legacy data with **Import from a spreadsheet** (risk register and control library): check the file, fix every problem row, load, and confirm the reconciliation says every row is accounted for | Customer admin |
| T−1 h | Spot-check ten imported risks and ten controls against the legacy export with their owners | Customer admin |
| T−30 min | Each role's test user walks their main task (section 5) | Customer admin |
| T | CRO signs the go-live decision. Send the user message | CRO, customer admin |

## 4. Release checks (staging, then production)

Run each one; all must pass.

```bash
BASE=https://<your domain>
curl -sf $BASE/health/ready                              # 200: database up, schema matches the code
curl -sI $BASE/ | grep -i content-security-policy        # strict policy present on the page
curl -s  $BASE/config.json                               # authMode "oidc", the right issuer and client id
curl -s -o /dev/null -w '%{http_code}\n' $BASE/v1/risks  # 401 without a token
curl -s -o /dev/null -w '%{http_code}\n' $BASE/metrics   # 404: blocked at the load balancer
```

Then, in a browser:
- Sign in as the customer admin. Home loads with the admin's name and organisation.
- The browser console shows no errors and no "Refused to …" policy messages.
- Switch to dark theme and back; it is kept after a reload.
- Open an evidence document; the preview shows inside the page.
- Download an export; the file opens.

## 5. First-hour walkthrough by role

One person per role does their first real task while the release lead watches the alerts.

| Role | Task | Done when |
|---|---|---|
| Any employee | Report an incident | "Thank you, it's reported" and it appears under My reports |
| Risk manager | Triage that incident; approve a submitted risk | Clocks show; the risk is active in the register |
| Risk owner | Submit a risk; complete an assessment | The approval appears in the risk manager's My work with the risk's name |
| Control owner | Attest a control | Attestation recorded |
| Compliance | Ask for evidence; accept it | Request shows as accepted |
| CRO | Open the heat map and the CRO dashboard | Numbers match the imported register |
| Board member | Open the released board pack (after the first one is released) | "Checked: unchanged since frozen" |

## 6. Backing out

| Situation | Action |
|---|---|
| A release check fails before users are in | Roll the API service back to the previous image tag. Migrations only add, so the old image runs on the new schema |
| An import loaded wrong data, before users are in | Close and purge the tenant (`operations.md`, "Tenant operations"), fix the file, and start section 3 again from "Create the tenant" |
| A problem after users are in | Do not purge. Fix forward; correct records through the app so the audit trail shows the change. Suspend the tenant only if data is being exposed, and follow `breach-response.md` |
| Sign-in fails for everyone | Check `config.json` against the provider's client settings and the redirect URIs in section 2; check the provider's status. The API keeps running |
| The page loads blank | Check the browser console for policy messages; a missing or changed identity provider address in `OIDC_ISSUER` is the usual cause |

## 7. Hypercare (first two weeks)

- **Daily, 10:00 IST:** review alerts, 5xx rate, slow requests, failed jobs and webhook backlog (`operations.md`, "When something is wrong"), and the support inbox. Note anything in the hypercare log.
- **End of week 1:** check the audit-chain anchor ran every night and verifies (`POST /v1/audit/verify`).
- **End of week 2:** run the restore drill on a copy, hand on-call to business-as-usual, and close hypercare with the CRO.

## 8. Sign-off

| Role | Name | Decision | Date |
|---|---|---|---|
| Release lead | | | |
| Customer admin | | | |
| CISO | | | |
| CRO | | Go / no go | |
