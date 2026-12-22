# SCIM user provisioning

The ERM accepts SCIM 2.0 (RFC 7643 and 7644) from Microsoft Entra ID, Okta and other identity providers. People are created, changed and deactivated from the identity provider, so joiners, movers and leavers need no manual work in the ERM.

## Connect an identity provider

1. In the ERM, an administrator with **IAM_USER / PROVISION** calls `POST /v1/scim-tokens`. The body is:
   - `name`: a label for the connection.
   - `defaultOrgUnitId`: where people land when their department matches no org unit.
   - `subjectFrom`: `userName` (default), or `externalId` if your sign-in token's `sub` claim is the identity provider's object ID.
   - `manageRoles`: whether groups may change roles. Off by default.
   - `expiresInDays`: 365 by default, 730 at most.
2. Copy the `token` from the answer. It is shown once; the ERM keeps only its hash.
3. In the identity provider, set:
   - **Tenant URL / SCIM base URL:** `https://<api-host>/v1/scim/v2`
   - **Secret token / API token:** the token from step 2

### Microsoft Entra ID
Enterprise application → Provisioning → Automatic. Keep the default user mappings. To place people in org units, map `department` to the enterprise extension's `department`. The value must match an ERM org unit code or name, such as `FIN` or `Finance`.

### Okta
Application → Provisioning → Integration, with SCIM 2.0 and HTTP header authentication using the token. Enable *Create users*, *Update user attributes* and *Deactivate users*.

## What happens

| Identity provider action | ERM effect |
|---|---|
| Assign a person | A user is created. If someone already exists with the same sign-in subject or email (created by hand or by the HRIS feed), that user is linked, not duplicated. |
| Change name, email or department | The user is updated. A department that matches no org unit leaves the org unit unchanged. |
| Disable or unassign | The user is deactivated. History, ownership and the audit trail stay intact. |
| `DELETE` | Also only a deactivation. Erasing personal data is a separate, deliberate step: `POST /v1/users/:id/erase`. |
| Push a group | Groups are the ERM's roles. Membership changes become tenant-wide role assignments, only when the token has `manageRoles: true`. Roles are never created or deleted from the identity provider. |

**Safety rails**
- The last active tenant administrator can't be deactivated or removed from TENANT_ADMIN.
- The sign-in subject never changes after creation, so renaming one account can't take over another.
- Every change goes into the change log and security events with `source: scim`.

## Supported protocol
- **Endpoints:** `ServiceProviderConfig`, `ResourceTypes`, `Schemas`, `Users` (GET, POST, PUT, PATCH, DELETE), `Groups` (GET, PATCH).
- **Filters:** `eq` on `userName`, `externalId`, `id` and `emails`; `displayName eq` on groups. Paging uses `startIndex` and `count` (200 at most).
- **PATCH:** `add`, `replace` and `remove`, in any letter case, with or without a path. Entra's string booleans (`"False"`) are accepted.
- **ETags:** `W/"<version>"`. `If-Match` is honoured on PUT and PATCH.
- **Not supported:** bulk, sorting, password changes.

Revoke a token with `DELETE /v1/scim-tokens/:id`. It stops working at once.
