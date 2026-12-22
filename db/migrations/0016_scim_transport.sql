-- Phase 1 close-out: SCIM provisioning (IAM-02), config transport (CFG-04), ServiceNow connector.

-- ---------- SCIM 2.0 provisioning ----------
-- One bearer token per identity provider connection. Only the SHA-256 hash is stored.
CREATE TABLE scim_token (
  tenant_id           uuid NOT NULL REFERENCES tenant (id),
  id                  uuid NOT NULL,
  name                text NOT NULL,
  token_hash          text NOT NULL UNIQUE,
  -- Which SCIM attribute becomes the sign-in subject (the token's `sub` claim) for new users.
  subject_from        text NOT NULL DEFAULT 'userName' CHECK (subject_from IN ('userName', 'externalId')),
  -- Where users land when the identity provider sends no matching department.
  default_org_unit_id uuid NOT NULL,
  -- Whether SCIM groups may change role assignments (roles are an access decision; off by default).
  manage_roles        boolean NOT NULL DEFAULT false,
  created_by          uuid NOT NULL,
  created_at          timestamptz NOT NULL DEFAULT now(),
  last_used_at        timestamptz,
  revoked_at          timestamptz,
  expires_at          timestamptz NOT NULL,
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, default_org_unit_id) REFERENCES org_unit (tenant_id, id)
);
SELECT app_enable_tenant_rls('scim_token');

-- Resolves a token before the tenant is known. Returns nothing for revoked, expired or unknown tokens.
CREATE FUNCTION app_scim_token_lookup(hash text) RETURNS TABLE (tenant_id uuid, token_id uuid)
LANGUAGE sql SECURITY DEFINER SET search_path = public STABLE AS $$
  SELECT t.tenant_id, t.id FROM scim_token t JOIN tenant n ON n.id = t.tenant_id
   WHERE t.token_hash = hash AND t.revoked_at IS NULL AND t.expires_at > now() AND n.status = 'active'
$$;
REVOKE ALL ON FUNCTION app_scim_token_lookup(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app_scim_token_lookup(text) TO erm_app;

ALTER TABLE app_user ADD COLUMN scim_external_id text;
ALTER TABLE app_user ADD COLUMN scim_user_name text;
ALTER TABLE app_user ADD COLUMN provisioned_by text CHECK (provisioned_by IN ('manual', 'hris', 'scim'));
CREATE UNIQUE INDEX app_user_scim_external ON app_user (tenant_id, scim_external_id) WHERE scim_external_id IS NOT NULL;
CREATE UNIQUE INDEX app_user_scim_user_name ON app_user (tenant_id, lower(scim_user_name)) WHERE scim_user_name IS NOT NULL;

-- ---------- Config transport (sandbox -> production, like SAP transports) ----------
CREATE TABLE config_transport (
  tenant_id     uuid NOT NULL REFERENCES tenant (id),
  id            uuid NOT NULL,
  direction     text NOT NULL CHECK (direction IN ('export', 'import')),
  bundle_hash   text NOT NULL,
  source_tenant text NOT NULL,
  parts         text[] NOT NULL,
  summary       jsonb NOT NULL,
  created_by    uuid NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id)
);
SELECT app_enable_tenant_rls('config_transport');
-- The same bundle is imported once; a repeat is reported, not reapplied.
CREATE UNIQUE INDEX config_transport_once ON config_transport (tenant_id, bundle_hash) WHERE direction = 'import';

-- ---------- ServiceNow connector ----------
ALTER TABLE connector DROP CONSTRAINT connector_kind_check;
ALTER TABLE connector ADD CONSTRAINT connector_kind_check CHECK (kind IN ('jira', 'servicenow'));

INSERT INTO permission (id, object_code, activity, description) VALUES
  ('01900000-0000-7000-8000-000000000601', 'IAM_USER', 'PROVISION', 'Manage identity provider provisioning (SCIM) tokens'),
  ('01900000-0000-7000-8000-000000000602', 'CONFIG', 'TRANSPORT', 'Export and import configuration bundles between tenants');
