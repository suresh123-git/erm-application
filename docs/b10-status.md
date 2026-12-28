# B10 enterprise tier, project risk, ESG and mobile backend: status against the backend blueprint

Task IDs match the tracker in the [ERM backend blueprint](https://claude.ai/artifact/Kj1EJn1m2ZE49QieYEGvCR).
Updated 22 Dec 2026. Migration `0023_b10_enterprise.sql`. This is the last backend milestone.

## Enterprise tier (ENT)

| Task | Status | What exists |
|---|---|---|
| ENT-01 Dedicated database tier and India-resident region | Done | Shared database as the directory; requests routed to each tenant's database; `npm run tenant:move` copies, checks every table and switches; `evict` removes the old copy; Terraform `dedicated_databases` in Mumbai (ADR-071) |
| ENT-02 Customer-managed keys (BYOK) | Done | Register, verify (data key round trip, India-only, single-Region), activate by a second admin, hourly health check, background re-encryption, release; key policy template; database encryption with the customer key in Terraform (ADR-072) |
| ENT-03 Cross-region DR with failover tests | Done | Replica in Hyderabad, backups and secrets copied there, peered DR network; canary for measured RPO; `GET /v1/platform/dr/status`; `ops/dr-failover-drill.sh` and `npm run dr:verify`; append-only drill records (ADR-073) |
| ENT-04 Sandbox tenants with config promotion | Done | Sandbox created from production with its admins and config; signed promotion requests; preview, apply by someone else, reject with reason, withdraw, expiry (ADR-074) |

## Project and program risk (PRJ)

| Task | Status | What exists |
|---|---|---|
| PRJ-01 Project and program registers linked to enterprise risks | Done | Programs, projects, members, project risk registers on 5 x 5; links to enterprise risks; program view of systemic categories (ADR-075) |
| PRJ-02 Escalation of project risks to enterprise level | Done | Automatic at the threshold, manual for one or several risks; link, create or reject; re-escalation only above a rejected score |

## ESG and climate risk (ESG)

| Task | Status | What exists |
|---|---|---|
| ESG-01 ESG and climate categories and metrics | Done | 28 seeded metrics covering the nine BRSR Core attributes, derived intensities and shares, custom metrics; 10 ESG and climate categories; climate attributes on risks (ADR-076) |
| ESG-02 ESG indicator collection and reporting APIs | Done | Requests to named people, submission with method and evidence, review by someone else, restatements, period lock, targets; summary with prior period and targets, CSV, BRSR Core readiness, climate risk view |

## Mobile backend (MOB)

| Task | Status | What exists |
|---|---|---|
| MOB-01 Push notifications and mobile sync API | Done | Device registration, FCM (HTTP v1) and APNs (HTTP/2) senders, minimal lock-screen text by default, dead-token handling, push preferences; sync of work, attestations with texts, ESG requests and notifications, with deletes and resets (ADR-077) |
| MOB-02 Offline attestation conflict handling | Done | Signed offline tokens, clock correction, idempotent uploads, late answers within grace, explicit conflict outcomes |

## Permissions and roles
New objects: TENANT_KEY (CHANGE, DISPLAY), PROJECT (CHANGE, ESCALATE, DISPLAY), ESG (CONFIGURE, COLLECT, APPROVE, DISPLAY), DEVICE (MANAGE).
- New roles: PROJECT_MANAGER, ESG_MANAGER.
- Risk managers and the CRO get all of PROJECT.
- Auditors get DISPLAY on keys, projects and ESG.
- Compliance officers get ESG DISPLAY.

## After upgrading
Run the platform seed for each existing tenant (`POST /v1/platform/tenants/:id/seed`) to add the ESG metrics and categories and the new roles. New tenants get them at creation.

## To set up in production
- **Dedicated databases and failover drills:** see `infra/README.md` → Enterprise tier.
- **Customer keys:** tenant administrators use `/v1/encryption/keys`; the policy their key needs is returned there.
- **Push:** enter the Firebase and APNs credentials in Secrets Manager, then set `push_enabled`.

## Tests
- `test/b10-enterprise.e2e.test.ts` (13): moving a full demo tenant both ways, eviction, keys, DR, sandboxes.
- `test/b10-projects-esg-mobile.e2e.test.ts` (14).
- `src/mobile/push.spec.ts`: FCM and APNs against local servers.
- `src/esg/catalog.spec.ts`.
