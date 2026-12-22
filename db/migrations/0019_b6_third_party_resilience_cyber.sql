-- B6: third-party risk (TPR), business continuity (BCM) and cyber risk (CYB). Every table has forced RLS.

-- =========================================================================================
-- Third-party risk
-- =========================================================================================
CREATE TABLE vendor (
  tenant_id     uuid NOT NULL REFERENCES tenant (id),
  id            uuid NOT NULL,
  vendor_no     text NOT NULL,
  name          text NOT NULL CHECK (length(name) BETWEEN 2 AND 200),
  legal_name    text,
  country       text NOT NULL DEFAULT 'IN' CHECK (country ~ '^[A-Z]{2}$'),
  website       text,
  org_unit_id   uuid NOT NULL,
  owner_id      uuid NOT NULL,
  status        text NOT NULL DEFAULT 'prospective' CHECK (status IN ('prospective', 'active', 'offboarding', 'exited')),
  -- Tier from the tiering rules (TPR-01); a manual override needs a reason.
  tier          text CHECK (tier IN ('critical', 'high', 'medium', 'low')),
  tier_basis    jsonb NOT NULL DEFAULT '{}',
  tier_override text CHECK (tier_override IN ('critical', 'high', 'medium', 'low')),
  tier_override_reason text,
  annual_spend  numeric(18, 2),
  -- From the latest completed assessment.
  residual_rating text CHECK (residual_rating IN ('critical', 'high', 'medium', 'low')),
  last_assessed_on date,
  next_review_on date,
  ext           jsonb NOT NULL DEFAULT '{}',
  version       int NOT NULL DEFAULT 1,
  created_at    timestamptz NOT NULL DEFAULT now(),
  created_by    uuid,
  updated_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, vendor_no),
  FOREIGN KEY (tenant_id, org_unit_id) REFERENCES org_unit (tenant_id, id),
  FOREIGN KEY (tenant_id, owner_id) REFERENCES app_user (tenant_id, id),
  CHECK (tier_override IS NULL OR length(tier_override_reason) >= 10)
);
CREATE INDEX vendor_name_trgm ON vendor USING gin (name gin_trgm_ops);
SELECT app_enable_tenant_rls('vendor');

CREATE TABLE vendor_service (
  tenant_id        uuid NOT NULL REFERENCES tenant (id),
  id               uuid NOT NULL,
  vendor_id        uuid NOT NULL,
  name             text NOT NULL,
  description      text,
  data_access      text NOT NULL DEFAULT 'none' CHECK (data_access IN ('none', 'internal', 'confidential', 'personal', 'sensitive_personal')),
  material_outsourcing boolean NOT NULL DEFAULT false,
  it_service       boolean NOT NULL DEFAULT false,
  cloud            boolean NOT NULL DEFAULT false,
  data_location    text NOT NULL DEFAULT 'IN' CHECK (data_location ~ '^[A-Z]{2}$'),
  substitutability text NOT NULL DEFAULT 'moderate' CHECK (substitutability IN ('easy', 'moderate', 'hard')),
  customer_facing  boolean NOT NULL DEFAULT false,
  active           boolean NOT NULL DEFAULT true,
  created_at       timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, vendor_id) REFERENCES vendor (tenant_id, id)
);
SELECT app_enable_tenant_rls('vendor_service');

-- External people at a vendor who answer questionnaires (TPR-02). They never become app_users.
CREATE TABLE vendor_user (
  tenant_id     uuid NOT NULL REFERENCES tenant (id),
  id            uuid NOT NULL,
  vendor_id     uuid NOT NULL,
  email         text NOT NULL,
  name          text NOT NULL,
  status        text NOT NULL DEFAULT 'invited' CHECK (status IN ('invited', 'active', 'disabled')),
  invite_hash   text UNIQUE,
  invite_expires_at timestamptz,
  last_sign_in_at timestamptz,
  invited_by    uuid NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, vendor_id, email),
  FOREIGN KEY (tenant_id, vendor_id) REFERENCES vendor (tenant_id, id)
);
SELECT app_enable_tenant_rls('vendor_user');

-- Resolves a portal invite before the tenant is known.
CREATE FUNCTION app_vendor_invite_lookup(hash text) RETURNS TABLE (tenant_id uuid, vendor_user_id uuid)
LANGUAGE sql SECURITY DEFINER SET search_path = public STABLE AS $$
  SELECT u.tenant_id, u.id FROM vendor_user u JOIN tenant t ON t.id = u.tenant_id
   WHERE u.invite_hash = hash AND u.invite_expires_at > now() AND u.status <> 'disabled' AND t.status = 'active'
$$;
REVOKE ALL ON FUNCTION app_vendor_invite_lookup(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app_vendor_invite_lookup(text) TO erm_app;

-- Versioned questionnaire schemas (TPR-03). Published versions are immutable.
CREATE TABLE questionnaire (
  tenant_id   uuid NOT NULL REFERENCES tenant (id),
  id          uuid NOT NULL,
  code        text NOT NULL CHECK (code ~ '^[A-Z][A-Z0-9_]{1,39}$'),
  version     int NOT NULL,
  name        text NOT NULL,
  status      text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'published', 'retired')),
  definition  jsonb NOT NULL,
  published_at timestamptz,
  published_by uuid,
  created_by  uuid,
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, code, version)
);
CREATE UNIQUE INDEX questionnaire_one_published ON questionnaire (tenant_id, code) WHERE status = 'published';
SELECT app_enable_tenant_rls('questionnaire');

CREATE TABLE vendor_assessment (
  tenant_id        uuid NOT NULL REFERENCES tenant (id),
  id               uuid NOT NULL,
  assessment_no    text NOT NULL,
  vendor_id        uuid NOT NULL,
  questionnaire_id uuid NOT NULL,
  status           text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'sent', 'submitted', 'in_review', 'completed', 'cancelled')),
  due_date         date,
  answers          jsonb NOT NULL DEFAULT '{}',
  score            numeric(5, 2),
  section_scores   jsonb,
  inherent_rating  text CHECK (inherent_rating IN ('critical', 'high', 'medium', 'low')),
  residual_rating  text CHECK (residual_rating IN ('critical', 'high', 'medium', 'low')),
  reviewer_note    text,
  requested_by     uuid NOT NULL,
  submitted_by_vendor_user uuid,
  submitted_at     timestamptz,
  reviewed_by      uuid,
  reviewed_at      timestamptz,
  version          int NOT NULL DEFAULT 1,
  created_at       timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, assessment_no),
  FOREIGN KEY (tenant_id, vendor_id) REFERENCES vendor (tenant_id, id),
  FOREIGN KEY (tenant_id, questionnaire_id) REFERENCES questionnaire (tenant_id, id)
);
SELECT app_enable_tenant_rls('vendor_assessment');

-- Findings a reviewer raised; each becomes its own issue (the issue's source is the finding).
CREATE TABLE vendor_assessment_finding (
  tenant_id     uuid NOT NULL REFERENCES tenant (id),
  id            uuid NOT NULL,
  assessment_id uuid NOT NULL,
  issue_id      uuid NOT NULL,
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, assessment_id) REFERENCES vendor_assessment (tenant_id, id),
  FOREIGN KEY (tenant_id, issue_id) REFERENCES issue (tenant_id, id)
);
SELECT app_enable_tenant_rls('vendor_assessment_finding');

-- Continuous monitoring (TPR-07): signals from rating services, breach feeds, adverse media and
-- sanctions screening, matched to a vendor by vendor number or web domain.
CREATE TABLE vendor_signal (
  tenant_id    uuid NOT NULL REFERENCES tenant (id),
  id           uuid NOT NULL,
  vendor_id    uuid NOT NULL,
  source       text NOT NULL CHECK (source ~ '^[a-z][a-z0-9_]{1,30}$'),
  external_id  text NOT NULL,
  kind         text NOT NULL CHECK (kind IN ('security_rating', 'breach', 'adverse_media', 'sanctions', 'financial')),
  severity     text NOT NULL CHECK (severity IN ('critical', 'high', 'medium', 'low', 'info')),
  score        numeric(6, 2),
  title        text NOT NULL,
  url          text,
  observed_at  timestamptz NOT NULL,
  acknowledged_by uuid,
  acknowledged_at timestamptz,
  created_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, source, external_id),
  FOREIGN KEY (tenant_id, vendor_id) REFERENCES vendor (tenant_id, id)
);
CREATE INDEX vendor_signal_vendor ON vendor_signal (tenant_id, vendor_id, observed_at DESC);
SELECT app_enable_tenant_rls('vendor_signal');

CREATE TABLE vendor_contract (
  tenant_id          uuid NOT NULL REFERENCES tenant (id),
  id                 uuid NOT NULL,
  contract_no        text NOT NULL,
  vendor_id          uuid NOT NULL,
  title              text NOT NULL,
  service_ids        uuid[] NOT NULL DEFAULT '{}',
  start_date         date NOT NULL,
  end_date           date,
  renewal_notice_days int NOT NULL DEFAULT 90 CHECK (renewal_notice_days BETWEEN 0 AND 730),
  termination_notice_days int CHECK (termination_notice_days BETWEEN 0 AND 730),
  annual_value       numeric(18, 2),
  currency           text NOT NULL DEFAULT 'INR' CHECK (currency ~ '^[A-Z]{3}$'),
  slas               jsonb NOT NULL DEFAULT '[]',
  audit_rights       boolean NOT NULL DEFAULT false,
  regulator_access   boolean NOT NULL DEFAULT false,
  data_localisation  boolean NOT NULL DEFAULT false,
  subcontracting_needs_approval boolean NOT NULL DEFAULT false,
  breach_notice_hours int CHECK (breach_notice_hours BETWEEN 1 AND 720),
  exit_plan          text,
  exit_plan_tested_on date,
  renewal_alerted_on date,
  status             text NOT NULL DEFAULT 'active' CHECK (status IN ('draft', 'active', 'expired', 'terminated')),
  version            int NOT NULL DEFAULT 1,
  created_at         timestamptz NOT NULL DEFAULT now(),
  created_by         uuid,
  updated_at         timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, contract_no),
  FOREIGN KEY (tenant_id, vendor_id) REFERENCES vendor (tenant_id, id),
  CHECK (end_date IS NULL OR end_date >= start_date)
);
SELECT app_enable_tenant_rls('vendor_contract');

CREATE TABLE vendor_subcontractor (
  tenant_id    uuid NOT NULL REFERENCES tenant (id),
  id           uuid NOT NULL,
  contract_id  uuid NOT NULL,
  name         text NOT NULL,
  service      text NOT NULL,
  country      text NOT NULL CHECK (country ~ '^[A-Z]{2}$'),
  status       text NOT NULL DEFAULT 'proposed' CHECK (status IN ('proposed', 'approved', 'rejected', 'removed')),
  decided_by   uuid,
  decided_at   timestamptz,
  created_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, contract_id) REFERENCES vendor_contract (tenant_id, id)
);
SELECT app_enable_tenant_rls('vendor_subcontractor');

-- Risks a vendor carries into the register.
CREATE TABLE vendor_risk (
  tenant_id uuid NOT NULL REFERENCES tenant (id),
  vendor_id uuid NOT NULL,
  risk_id   uuid NOT NULL,
  PRIMARY KEY (tenant_id, vendor_id, risk_id),
  FOREIGN KEY (tenant_id, vendor_id) REFERENCES vendor (tenant_id, id),
  FOREIGN KEY (tenant_id, risk_id) REFERENCES risk (tenant_id, id)
);
SELECT app_enable_tenant_rls('vendor_risk');

-- =========================================================================================
-- Business continuity
-- =========================================================================================
CREATE TABLE business_process (
  tenant_id    uuid NOT NULL REFERENCES tenant (id),
  id           uuid NOT NULL,
  process_no   text NOT NULL,
  name         text NOT NULL,
  description  text,
  org_unit_id  uuid NOT NULL,
  owner_id     uuid NOT NULL,
  -- Approved recovery targets, set when a BIA is approved (BCM-01, BCM-02).
  rto_hours    numeric(8, 2) CHECK (rto_hours > 0),
  rpo_hours    numeric(8, 2) CHECK (rpo_hours >= 0),
  mtpd_hours   numeric(8, 2) CHECK (mtpd_hours > 0),
  criticality  text CHECK (criticality IN ('critical', 'high', 'medium', 'low')),
  current_bia_id uuid,
  status       text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'retired')),
  version      int NOT NULL DEFAULT 1,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, process_no),
  FOREIGN KEY (tenant_id, org_unit_id) REFERENCES org_unit (tenant_id, id),
  FOREIGN KEY (tenant_id, owner_id) REFERENCES app_user (tenant_id, id),
  CHECK (rto_hours IS NULL OR mtpd_hours IS NULL OR rto_hours <= mtpd_hours)
);
SELECT app_enable_tenant_rls('business_process');

-- What a process depends on: another process, a vendor service or an asset.
CREATE TABLE process_dependency (
  tenant_id   uuid NOT NULL REFERENCES tenant (id),
  process_id  uuid NOT NULL,
  depends_type text NOT NULL CHECK (depends_type IN ('process', 'vendor_service', 'asset')),
  depends_id  uuid NOT NULL,
  note        text,
  PRIMARY KEY (tenant_id, process_id, depends_type, depends_id),
  FOREIGN KEY (tenant_id, process_id) REFERENCES business_process (tenant_id, id)
);
SELECT app_enable_tenant_rls('process_dependency');

CREATE TABLE bia (
  tenant_id     uuid NOT NULL REFERENCES tenant (id),
  id            uuid NOT NULL,
  process_id    uuid NOT NULL,
  version       int NOT NULL,
  status        text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'in_review', 'approved', 'rejected', 'superseded')),
  -- [{ afterHours, financial, regulatory, customer, reputation }] with 1-5 ratings, non-decreasing over time.
  impacts       jsonb NOT NULL,
  proposed_rto_hours numeric(8, 2) NOT NULL CHECK (proposed_rto_hours > 0),
  proposed_rpo_hours numeric(8, 2) NOT NULL CHECK (proposed_rpo_hours >= 0),
  mtpd_hours    numeric(8, 2) NOT NULL CHECK (mtpd_hours > 0),
  peak_periods  text,
  minimum_staff int CHECK (minimum_staff >= 0),
  rationale     text NOT NULL,
  prepared_by   uuid NOT NULL,
  approved_by   uuid,
  approved_at   timestamptz,
  created_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, process_id, version),
  FOREIGN KEY (tenant_id, process_id) REFERENCES business_process (tenant_id, id),
  CHECK (proposed_rto_hours <= mtpd_hours)
);
SELECT app_enable_tenant_rls('bia');

CREATE TABLE continuity_plan (
  tenant_id    uuid NOT NULL REFERENCES tenant (id),
  id           uuid NOT NULL,
  plan_no      text NOT NULL,
  version      int NOT NULL,
  kind         text NOT NULL CHECK (kind IN ('bcp', 'drp', 'crisis', 'pandemic')),
  title        text NOT NULL,
  process_ids  uuid[] NOT NULL DEFAULT '{}',
  content      jsonb NOT NULL,
  status       text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'in_review', 'approved', 'superseded', 'rejected')),
  owner_id     uuid NOT NULL,
  org_unit_id  uuid NOT NULL,
  approved_by  uuid,
  approved_at  timestamptz,
  next_review_on date,
  created_by   uuid,
  created_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, plan_no, version),
  FOREIGN KEY (tenant_id, owner_id) REFERENCES app_user (tenant_id, id),
  FOREIGN KEY (tenant_id, org_unit_id) REFERENCES org_unit (tenant_id, id)
);
CREATE UNIQUE INDEX continuity_plan_one_approved ON continuity_plan (tenant_id, plan_no) WHERE status = 'approved';
SELECT app_enable_tenant_rls('continuity_plan');

CREATE TABLE bcm_exercise (
  tenant_id     uuid NOT NULL REFERENCES tenant (id),
  id            uuid NOT NULL,
  exercise_no   text NOT NULL,
  kind          text NOT NULL CHECK (kind IN ('tabletop', 'walkthrough', 'simulation', 'dr_failover', 'full_interruption')),
  plan_id       uuid NOT NULL,
  scheduled_for date NOT NULL,
  status        text NOT NULL DEFAULT 'planned' CHECK (status IN ('planned', 'completed', 'cancelled')),
  conducted_on  date,
  participants  int CHECK (participants >= 0),
  -- [{ processId, achievedRtoHours, achievedRpoHours }]
  results       jsonb NOT NULL DEFAULT '[]',
  outcome       text CHECK (outcome IN ('passed', 'passed_with_gaps', 'failed')),
  lessons       text,
  lead_id       uuid NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  version       int NOT NULL DEFAULT 1,
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, exercise_no),
  FOREIGN KEY (tenant_id, plan_id) REFERENCES continuity_plan (tenant_id, id),
  FOREIGN KEY (tenant_id, lead_id) REFERENCES app_user (tenant_id, id)
);
SELECT app_enable_tenant_rls('bcm_exercise');

-- =========================================================================================
-- Cyber and IT risk
-- =========================================================================================
CREATE TABLE asset (
  tenant_id    uuid NOT NULL REFERENCES tenant (id),
  id           uuid NOT NULL,
  asset_no     text NOT NULL,
  name         text NOT NULL,
  kind         text NOT NULL CHECK (kind IN ('application', 'server', 'database', 'cloud_resource', 'endpoint', 'network_device', 'saas', 'data_store', 'other')),
  environment  text NOT NULL DEFAULT 'production' CHECK (environment IN ('production', 'staging', 'development', 'dr')),
  criticality  text NOT NULL DEFAULT 'medium' CHECK (criticality IN ('critical', 'high', 'medium', 'low')),
  data_class   text NOT NULL DEFAULT 'internal' CHECK (data_class IN ('public', 'internal', 'confidential', 'personal', 'sensitive_personal')),
  internet_facing boolean NOT NULL DEFAULT false,
  org_unit_id  uuid NOT NULL,
  owner_id     uuid,
  -- Where it came from; synced assets match on (source, external_id).
  source       text NOT NULL DEFAULT 'manual' CHECK (source ~ '^[a-z][a-z0-9_]{1,30}$'),
  external_id  text,
  attributes   jsonb NOT NULL DEFAULT '{}',
  status       text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'retired')),
  last_seen_at timestamptz,
  version      int NOT NULL DEFAULT 1,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, asset_no),
  FOREIGN KEY (tenant_id, org_unit_id) REFERENCES org_unit (tenant_id, id),
  FOREIGN KEY (tenant_id, owner_id) REFERENCES app_user (tenant_id, id)
);
CREATE UNIQUE INDEX asset_source_external ON asset (tenant_id, source, external_id) WHERE external_id IS NOT NULL;
SELECT app_enable_tenant_rls('asset');

-- Assets linked to the risks and controls they bear on (CYB-03).
CREATE TABLE asset_link (
  tenant_id   uuid NOT NULL REFERENCES tenant (id),
  asset_id    uuid NOT NULL,
  object_type text NOT NULL CHECK (object_type IN ('RISK', 'CONTROL')),
  object_id   uuid NOT NULL,
  PRIMARY KEY (tenant_id, asset_id, object_type, object_id),
  FOREIGN KEY (tenant_id, asset_id) REFERENCES asset (tenant_id, id)
);
SELECT app_enable_tenant_rls('asset_link');

CREATE TABLE security_finding (
  tenant_id    uuid NOT NULL REFERENCES tenant (id),
  id           uuid NOT NULL,
  finding_no   text NOT NULL,
  kind         text NOT NULL CHECK (kind IN ('vulnerability', 'misconfiguration', 'siem_alert')),
  source       text NOT NULL CHECK (source ~ '^[a-z][a-z0-9_]{1,30}$'),
  external_id  text NOT NULL,
  asset_id     uuid,
  title        text NOT NULL,
  detail       text,
  cve          text CHECK (cve IS NULL OR cve ~ '^CVE-[0-9]{4}-[0-9]{4,}$'),
  cvss         numeric(3, 1) CHECK (cvss BETWEEN 0 AND 10),
  severity     text NOT NULL CHECK (severity IN ('critical', 'high', 'medium', 'low', 'info')),
  known_exploited boolean NOT NULL DEFAULT false,
  status       text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'fixed', 'risk_accepted', 'false_positive')),
  first_seen_at timestamptz NOT NULL,
  last_seen_at timestamptz NOT NULL,
  due_at       timestamptz,
  closed_at    timestamptz,
  decision_note text,
  decided_by   uuid,
  -- A risk acceptance lapses; a critical or high one is recorded against a risk in the register.
  accepted_until date,
  accepted_risk_id uuid,
  issue_id     uuid,
  version      int NOT NULL DEFAULT 1,
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, finding_no),
  UNIQUE (tenant_id, source, external_id),
  FOREIGN KEY (tenant_id, asset_id) REFERENCES asset (tenant_id, id)
);
CREATE INDEX security_finding_open_due ON security_finding (tenant_id, due_at) WHERE status = 'open';
SELECT app_enable_tenant_rls('security_finding');

-- Fix deadlines per severity, in hours (the vulnerability policy). Tenants adjust them.
ALTER TABLE tenant ADD COLUMN vuln_sla_hours jsonb NOT NULL DEFAULT '{"critical": 72, "high": 360, "medium": 1080, "low": 2160}';

-- =========================================================================================
-- Shared
-- =========================================================================================
ALTER TABLE issue DROP CONSTRAINT issue_source_type_check;
ALTER TABLE issue ADD CONSTRAINT issue_source_type_check CHECK (source_type IN (
  'control_test', 'kri', 'incident', 'audit', 'self_identified', 'attestation', 'vendor_assessment', 'bcm_exercise', 'security_finding'));

INSERT INTO permission (id, object_code, activity, description) VALUES
  ('01900000-0000-7000-8000-000000000901', 'VENDOR', 'CREATE', 'Create vendors and services'),
  ('01900000-0000-7000-8000-000000000902', 'VENDOR', 'CHANGE', 'Change vendors, contracts and subcontractors'),
  ('01900000-0000-7000-8000-000000000903', 'VENDOR', 'DISPLAY', 'Display vendors, contracts and assessments'),
  ('01900000-0000-7000-8000-000000000904', 'VENDOR', 'ASSESS', 'Send and review vendor assessments; manage questionnaires and portal users'),
  ('01900000-0000-7000-8000-000000000905', 'BCM', 'CHANGE', 'Manage processes, BIAs, plans and exercises'),
  ('01900000-0000-7000-8000-000000000906', 'BCM', 'DISPLAY', 'Display business continuity records'),
  ('01900000-0000-7000-8000-000000000907', 'BCM', 'APPROVE', 'Approve BIAs and continuity plans'),
  ('01900000-0000-7000-8000-000000000908', 'ASSET', 'CHANGE', 'Manage assets and their links'),
  ('01900000-0000-7000-8000-000000000909', 'ASSET', 'DISPLAY', 'Display assets'),
  ('01900000-0000-7000-8000-00000000090a', 'ASSET', 'SYNC', 'Sync assets from a CMDB or cloud account'),
  ('01900000-0000-7000-8000-00000000090b', 'SECURITY_FINDING', 'INGEST', 'Ingest scanner and SIEM findings'),
  ('01900000-0000-7000-8000-00000000090c', 'SECURITY_FINDING', 'CHANGE', 'Close, accept or reject security findings'),
  ('01900000-0000-7000-8000-00000000090d', 'SECURITY_FINDING', 'DISPLAY', 'Display security findings');

-- Number ranges for existing tenants (new tenants get them from the seed).
DO $$
DECLARE t uuid;
BEGIN
  FOR t IN SELECT id FROM tenant LOOP
    PERFORM set_config('app.tenant_id', t::text, true);
    INSERT INTO number_range (tenant_id, object_type, prefix) VALUES
      (t, 'VENDOR', 'V-'), (t, 'VENDOR_ASSESSMENT', 'VA-'), (t, 'CONTRACT', 'CTR-'), (t, 'PROCESS', 'BP-'),
      (t, 'CONTINUITY_PLAN', 'PLN-'), (t, 'EXERCISE', 'EX-'), (t, 'ASSET', 'AS-'), (t, 'SECURITY_FINDING', 'SF-')
    ON CONFLICT DO NOTHING;
  END LOOP;
  PERFORM set_config('app.tenant_id', '', true);
END $$;
