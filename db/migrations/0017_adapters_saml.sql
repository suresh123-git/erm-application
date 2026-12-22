-- Phase 1 close-out, part 2: per-tenant encryption keys (FND-05), anchor verification (AUD-02),
-- previews (EVD-04), SAML sign-in and an MFA requirement (IAM-01).

-- ---------- per-tenant KMS keys ----------
-- The KMS key that encrypts this tenant's evidence files. Null: the bucket's default key.
ALTER TABLE tenant ADD COLUMN kms_key_arn text CHECK (kms_key_arn IS NULL OR kms_key_arn ~ '^arn:aws[a-z-]*:kms:[a-z0-9-]+:[0-9]{12}:(key|alias)/[A-Za-z0-9/_-]+$');

-- ---------- anchors are checked against the write-once store ----------
-- ledger_anchor stays append-only; each check is its own row.
CREATE TABLE ledger_anchor_check (
  tenant_id   uuid NOT NULL REFERENCES tenant (id),
  anchor_date date NOT NULL,
  checked_at  timestamptz NOT NULL DEFAULT now(),
  result      text NOT NULL CHECK (result IN ('match', 'mismatch', 'missing')),
  reason      text,
  PRIMARY KEY (tenant_id, anchor_date, checked_at),
  FOREIGN KEY (tenant_id, anchor_date) REFERENCES ledger_anchor (tenant_id, anchor_date)
);
SELECT app_enable_tenant_rls('ledger_anchor_check');

-- ---------- previews ----------
ALTER TABLE document_version ADD COLUMN preview_key text;

-- ---------- MFA requirement ----------
ALTER TABLE tenant ADD COLUMN require_mfa boolean NOT NULL DEFAULT false;
-- Extra `acr` values that count as multi-factor (for example Entra authentication context "c1").
ALTER TABLE tenant ADD COLUMN mfa_acr_values text[] NOT NULL DEFAULT '{}';

-- ---------- SAML 2.0 ----------
CREATE TABLE saml_connection (
  tenant_id         uuid NOT NULL REFERENCES tenant (id),
  id                uuid NOT NULL,
  idp_entity_id     text NOT NULL,
  sso_url           text NOT NULL CHECK (sso_url ~ '^https://'),
  -- PEM certificates. More than one during a certificate rollover.
  idp_certs         text[] NOT NULL CHECK (cardinality(idp_certs) BETWEEN 1 AND 3),
  -- Attribute that holds the sign-in subject; null means the NameID.
  subject_attribute text,
  active            boolean NOT NULL DEFAULT true,
  created_by        uuid NOT NULL,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  version           int NOT NULL DEFAULT 1,
  PRIMARY KEY (tenant_id, id)
);
CREATE UNIQUE INDEX saml_connection_one_active ON saml_connection (tenant_id) WHERE active;
SELECT app_enable_tenant_rls('saml_connection');

-- AuthnRequest IDs we issued, so a response must answer a request from us (InResponseTo).
CREATE TABLE saml_request (
  tenant_id  uuid NOT NULL REFERENCES tenant (id),
  id         text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id)
);
SELECT app_enable_tenant_rls('saml_request');

-- Assertion IDs already used, so a captured response cannot be replayed.
CREATE TABLE saml_assertion_seen (
  tenant_id    uuid NOT NULL REFERENCES tenant (id),
  assertion_id text NOT NULL,
  expires_at   timestamptz NOT NULL,
  PRIMARY KEY (tenant_id, assertion_id)
);
SELECT app_enable_tenant_rls('saml_assertion_seen');

-- Sign-in routes know only the tenant code from the URL.
CREATE FUNCTION app_tenant_by_code(c text) RETURNS uuid LANGUAGE sql SECURITY DEFINER SET search_path = public STABLE AS $$
  SELECT id FROM tenant WHERE code = c AND status = 'active'
$$;
REVOKE ALL ON FUNCTION app_tenant_by_code(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app_tenant_by_code(text) TO erm_app;

INSERT INTO permission (id, object_code, activity, description) VALUES
  ('01900000-0000-7000-8000-000000000701', 'TENANT', 'SECURITY', 'Change sign-in settings: SAML, MFA requirement, encryption key');
