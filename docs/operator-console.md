# Operator console

The console at `/operator` is for the platform operations team: tenants, databases, disaster recovery, jobs, operator accounts and the operator audit trail. Customer staff never use it; it has its own sign-in (ADR-128).

## How operators sign in

- Operators sign in through the identity provider with the client `WEB_OPERATOR_CLIENT_ID` (default `erm-operator-console`). Their tokens carry the audience `OPERATOR_OIDC_AUDIENCE` (default `erm-operator`), so a customer user's token can never act as an operator's, and an operator token is no use on customer routes.
- A second factor is required on every request: the token's `amr` must show one (`mfa`, `otp`, `hwk` and so on), or its `acr` must be one of `OPERATOR_MFA_ACR_VALUES`.
- The issuer is `OPERATOR_OIDC_ISSUER`, or `OIDC_ISSUER` when that is empty. Use a separate realm or directory for operators if you can.
- Register the console client in the identity provider with the redirect URI `https://<app host>/operator/callback` and the post-logout URI `https://<app host>/operator`.

## Roles

| Role | May |
|---|---|
| viewer | See tenants, databases, recovery status and drills, jobs, health and the audit trail |
| operator | Also suspend and reactivate tenants, change limits, reseed defaults, create sandboxes, record drills |
| admin | Also create, close and purge tenants, and add, change and turn off operators |

Nobody changes their own role or status, and there is always at least one active admin.

## Bootstrap: the first admin

The first operator is added with the shared platform key, from an operations host (never a browser). With the repository checked out and `PLATFORM_API_KEY` in the environment or `.env`:

```sh
ERM_API_URL="https://<api host>" npm run operator:add -- "<their identity provider subject>" "<email>" "<name>" admin
```

or, without the repository:

```sh
curl -sS -X POST "https://<api host>/v1/platform/operators" \
  -H "x-platform-key: $PLATFORM_API_KEY" -H 'content-type: application/json' \
  -d '{"subject":"<their identity provider subject>","email":"<email>","name":"<name>","role":"admin"}'
```

That admin adds everyone else in the console. Once every person and every script that used the key has an operator account, set `PLATFORM_KEY_ENABLED=false` (Terraform `platform_key_enabled = false`). The console shows a reminder to admins while the key is on.

## The audit trail

Every change through a platform route, from the console or with the key, and every attempt refused for lack of a role, is written to `platform_audit`. Each entry carries the person (or "Platform key"), the action, the target, the request details with secret-looking fields removed, and a hash chained to the entry before. The table refuses updates and deletes. **Check the chain** in the console recomputes every hash; a break means the trail from that entry on can't be trusted, and should be raised as a security incident.

## Development

```sh
npm run operator:add -- me@ops.example me@ops.example Me admin
npm run operator:token -- me@ops.example        # paste into the console's development sign-in
npm run operator:token -- me@ops.example --no-mfa  # to see the second-factor refusal
```

## What stays outside the console

Moving a tenant between databases (`npm run tenant:move`) and running recovery drills (`ops/dr-failover-drill.sh`) run from an operations host, so a long copy or failover never depends on a browser tab. The console shows their results.
