# API versioning and compatibility

- **Contract:** `contracts/openapi.v1.json` is the released contract for `/v1`. CI fails on any breaking change against it (ADR-027).
- **Allowed without a new version:**
  - New endpoints.
  - New optional request fields.
  - New response fields.
  - New enum values in responses.
  - Looser limits.

  Clients must ignore response fields they don't know.
- **Breaking, so a new version:**
  - Removing or renaming an endpoint, parameter or field.
  - Making something required.
  - Changing a type.
  - Removing an enum value.
  - Tightening a limit.

  These ship under `/v2` for the affected resources, while `/v1` keeps working.
- **Deprecation:**
  - A `/v1` operation replaced by `/v2` gets `deprecated: true` in the spec and a `Deprecation` header.
  - It is removed no sooner than 12 months after the replacement ships, with notice to every tenant admin.
- **Events:** event types and payload fields follow the same rules. New event types and new payload fields are additive.
- **Recording additive changes:** run `npm run contract:update` and commit the file with the change.
