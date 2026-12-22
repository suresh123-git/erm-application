-- B3: controls, control testing, attestations, issues (basic model, extended in B4),
-- compliance applicability and mapping, evidence documents and requests.

-- Org units carry entity types so compliance applicability can be derived (e.g. listed_entity, bank).
ALTER TABLE org_unit ADD COLUMN entity_types text[] NOT NULL DEFAULT '{}';

-- ---------- controls ----------
CREATE TABLE control (
  tenant_id   uuid NOT NULL REFERENCES tenant (id),
  id          uuid NOT NULL,
  control_no  text NOT NULL,
  title       text NOT NULL CHECK (length(title) BETWEEN 3 AND 300),
  description text,
  type        text NOT NULL CHECK (type IN ('preventive', 'detective', 'corrective')),
  nature      text NOT NULL CHECK (nature IN ('manual', 'automated', 'it_dependent_manual')),
  frequency   text NOT NULL CHECK (frequency IN ('event', 'daily', 'weekly', 'monthly', 'quarterly', 'annual', 'multiple_daily')),
  key_control boolean NOT NULL DEFAULT false,
  owner_id    uuid NOT NULL,
  org_unit_id uuid NOT NULL,
  status      text NOT NULL DEFAULT 'active' CHECK (status IN ('draft', 'active', 'retired')),
  ext         jsonb NOT NULL DEFAULT '{}',
  version     int NOT NULL DEFAULT 1,
  created_at  timestamptz NOT NULL DEFAULT now(),
  created_by  uuid,
  updated_at  timestamptz NOT NULL DEFAULT now(),
  updated_by  uuid,
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, control_no),
  FOREIGN KEY (tenant_id, owner_id) REFERENCES app_user (tenant_id, id),
  FOREIGN KEY (tenant_id, org_unit_id) REFERENCES org_unit (tenant_id, id)
);
CREATE INDEX control_title_trgm ON control USING gin (title gin_trgm_ops);
SELECT app_enable_tenant_rls('control');

CREATE TABLE risk_control (
  tenant_id     uuid NOT NULL REFERENCES tenant (id),
  risk_id       uuid NOT NULL,
  control_id    uuid NOT NULL,
  design_rating text NOT NULL DEFAULT 'not_rated' CHECK (design_rating IN ('effective', 'partially_effective', 'ineffective', 'not_rated')),
  rationale     text,
  updated_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, risk_id, control_id),
  FOREIGN KEY (tenant_id, risk_id) REFERENCES risk (tenant_id, id),
  FOREIGN KEY (tenant_id, control_id) REFERENCES control (tenant_id, id)
);
SELECT app_enable_tenant_rls('risk_control');

CREATE TABLE control_attestation (
  tenant_id   uuid NOT NULL REFERENCES tenant (id),
  id          uuid NOT NULL,
  control_id  uuid NOT NULL,
  period      text NOT NULL CHECK (period ~ '^\d{4}-(Q[1-4]|H[12]|M(0[1-9]|1[0-2])|FY)$'),
  result      text NOT NULL CHECK (result IN ('operating', 'not_operating')),
  comment     text,
  attested_by uuid NOT NULL,
  attested_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, control_id, period),
  FOREIGN KEY (tenant_id, control_id) REFERENCES control (tenant_id, id)
);
SELECT app_enable_tenant_rls('control_attestation');

CREATE TABLE control_test (
  tenant_id       uuid NOT NULL REFERENCES tenant (id),
  id              uuid NOT NULL,
  test_no         text NOT NULL,
  control_id      uuid NOT NULL,
  period          text NOT NULL,
  method          text NOT NULL DEFAULT 'inspection' CHECK (method IN ('inquiry', 'observation', 'inspection', 'reperformance')),
  tester_id       uuid NOT NULL,
  reviewer_id     uuid,
  population_size int CHECK (population_size IS NULL OR population_size >= 0),
  sample_size     int NOT NULL CHECK (sample_size >= 0),
  exceptions      int NOT NULL DEFAULT 0 CHECK (exceptions >= 0),
  result          text CHECK (result IN ('effective', 'ineffective')),
  conclusion      text,
  status          text NOT NULL DEFAULT 'planned' CHECK (status IN ('planned', 'in_progress', 'in_review', 'signed_off')),
  due_date        date,
  submitted_at    timestamptz,
  signed_off_at   timestamptz,
  version         int NOT NULL DEFAULT 1,
  created_at      timestamptz NOT NULL DEFAULT now(),
  created_by      uuid,
  updated_at      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, test_no),
  UNIQUE (tenant_id, control_id, period),
  FOREIGN KEY (tenant_id, control_id) REFERENCES control (tenant_id, id),
  FOREIGN KEY (tenant_id, tester_id) REFERENCES app_user (tenant_id, id)
);
SELECT app_enable_tenant_rls('control_test');

CREATE TABLE control_test_sample (
  tenant_id uuid NOT NULL REFERENCES tenant (id),
  test_id   uuid NOT NULL,
  seq       int NOT NULL,
  reference text NOT NULL,
  result    text NOT NULL CHECK (result IN ('pass', 'exception')),
  notes     text,
  PRIMARY KEY (tenant_id, test_id, seq),
  FOREIGN KEY (tenant_id, test_id) REFERENCES control_test (tenant_id, id) ON DELETE CASCADE
);
SELECT app_enable_tenant_rls('control_test_sample');

CREATE TABLE control_test_step (
  tenant_id   uuid NOT NULL REFERENCES tenant (id),
  test_id     uuid NOT NULL,
  seq         int NOT NULL,
  description text NOT NULL,
  result      text CHECK (result IN ('pass', 'fail', 'not_applicable')),
  notes       text,
  PRIMARY KEY (tenant_id, test_id, seq),
  FOREIGN KEY (tenant_id, test_id) REFERENCES control_test (tenant_id, id) ON DELETE CASCADE
);
SELECT app_enable_tenant_rls('control_test_step');

-- ---------- issues (B3 creates them from failures; B4 adds remediation and validation) ----------
CREATE TABLE issue (
  tenant_id   uuid NOT NULL REFERENCES tenant (id),
  id          uuid NOT NULL,
  issue_no    text NOT NULL,
  source_type text NOT NULL CHECK (source_type IN ('control_test', 'kri', 'incident', 'audit', 'self_identified', 'attestation')),
  source_id   uuid,
  title       text NOT NULL,
  description text,
  severity    text NOT NULL CHECK (severity IN ('low', 'medium', 'high', 'critical')),
  org_unit_id uuid NOT NULL,
  owner_id    uuid NOT NULL,
  due_date    date,
  status      text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'in_progress', 'pending_validation', 'closed')),
  version     int NOT NULL DEFAULT 1,
  created_at  timestamptz NOT NULL DEFAULT now(),
  created_by  uuid,
  updated_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, issue_no),
  FOREIGN KEY (tenant_id, org_unit_id) REFERENCES org_unit (tenant_id, id),
  FOREIGN KEY (tenant_id, owner_id) REFERENCES app_user (tenant_id, id)
);
CREATE UNIQUE INDEX issue_open_per_source ON issue (tenant_id, source_type, source_id) WHERE status <> 'closed' AND source_id IS NOT NULL;
SELECT app_enable_tenant_rls('issue');

-- ---------- compliance (catalog is cross-tenant, like SAP's cross-client tables) ----------
CREATE TABLE framework (
  id              uuid PRIMARY KEY,
  code            text NOT NULL UNIQUE,
  name            text NOT NULL,
  version         text NOT NULL,
  jurisdiction    text NOT NULL,
  obligation_type text NOT NULL CHECK (obligation_type IN ('LAW', 'DIRECTION', 'GUIDANCE', 'VOLUNTARY')),
  applies_to      text[] NOT NULL DEFAULT '{}',
  effective_from  date,
  source_url      text,
  notes           text,
  review_status   text NOT NULL DEFAULT 'unreviewed' CHECK (review_status IN ('unreviewed', 'legal_reviewed'))
);
CREATE TABLE requirement (
  id             uuid PRIMARY KEY,
  framework_id   uuid NOT NULL REFERENCES framework (id),
  parent_id      uuid REFERENCES requirement (id),
  ref            text NOT NULL,
  title          text NOT NULL,
  detail         text,
  effective_from date,
  effective_to   date,
  sort_order     int NOT NULL DEFAULT 0,
  UNIQUE (framework_id, ref)
);
REVOKE INSERT, UPDATE, DELETE ON framework, requirement FROM erm_app;

CREATE TABLE control_requirement_map (
  tenant_id      uuid NOT NULL REFERENCES tenant (id),
  control_id     uuid NOT NULL,
  requirement_id uuid NOT NULL REFERENCES requirement (id),
  coverage       text NOT NULL DEFAULT 'full' CHECK (coverage IN ('full', 'partial')),
  rationale      text,
  created_at     timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, control_id, requirement_id),
  FOREIGN KEY (tenant_id, control_id) REFERENCES control (tenant_id, id)
);
SELECT app_enable_tenant_rls('control_requirement_map');

-- Explicit applicability decisions override what entity types imply.
CREATE TABLE applicability (
  tenant_id      uuid NOT NULL REFERENCES tenant (id),
  requirement_id uuid NOT NULL REFERENCES requirement (id),
  org_unit_id    uuid NOT NULL,
  applicable     boolean NOT NULL,
  rationale      text NOT NULL,
  decided_by     uuid,
  decided_at     timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, requirement_id, org_unit_id),
  FOREIGN KEY (tenant_id, org_unit_id) REFERENCES org_unit (tenant_id, id)
);
SELECT app_enable_tenant_rls('applicability');

-- ---------- evidence ----------
CREATE TABLE document (
  tenant_id       uuid NOT NULL REFERENCES tenant (id),
  id              uuid NOT NULL,
  title           text NOT NULL,
  object_type     text NOT NULL,
  object_id       uuid NOT NULL,
  org_unit_id     uuid NOT NULL,
  current_version int NOT NULL DEFAULT 0,
  retention_until date,
  legal_hold      boolean NOT NULL DEFAULT false,
  status          text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'purged')),
  created_at      timestamptz NOT NULL DEFAULT now(),
  created_by      uuid,
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, org_unit_id) REFERENCES org_unit (tenant_id, id)
);
CREATE INDEX document_object ON document (tenant_id, object_type, object_id);
SELECT app_enable_tenant_rls('document');

CREATE TABLE document_version (
  tenant_id   uuid NOT NULL REFERENCES tenant (id),
  document_id uuid NOT NULL,
  version     int NOT NULL,
  storage_key text NOT NULL,
  filename    text NOT NULL,
  mime        text NOT NULL,
  size_bytes  bigint NOT NULL CHECK (size_bytes >= 0),
  sha256      text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  scan_status text NOT NULL CHECK (scan_status IN ('clean', 'infected', 'not_scanned')),
  uploaded_by uuid NOT NULL,
  uploaded_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, document_id, version),
  FOREIGN KEY (tenant_id, document_id) REFERENCES document (tenant_id, id)
);
SELECT app_enable_tenant_rls('document_version');

CREATE TABLE retention_rule (
  tenant_id   uuid NOT NULL REFERENCES tenant (id),
  object_type text NOT NULL,
  years       int NOT NULL CHECK (years BETWEEN 0 AND 30),
  basis       text NOT NULL,
  PRIMARY KEY (tenant_id, object_type)
);
SELECT app_enable_tenant_rls('retention_rule');

CREATE TABLE evidence_request (
  tenant_id    uuid NOT NULL REFERENCES tenant (id),
  id           uuid NOT NULL,
  object_type  text NOT NULL,
  object_id    uuid NOT NULL,
  org_unit_id  uuid NOT NULL,
  title        text NOT NULL,
  description  text,
  requested_by uuid NOT NULL,
  assignee_id  uuid NOT NULL,
  due_date     date NOT NULL,
  status       text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'submitted', 'accepted', 'rejected')),
  document_id  uuid,
  response     text,
  decided_at   timestamptz,
  created_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, assignee_id) REFERENCES app_user (tenant_id, id),
  FOREIGN KEY (tenant_id, document_id) REFERENCES document (tenant_id, id)
);
SELECT app_enable_tenant_rls('evidence_request');

-- ---------- permissions ----------
INSERT INTO permission (id, object_code, activity, description) VALUES
  ('01900000-0000-7000-8000-000000000201', 'CONTROL',      'CREATE',     'Create controls'),
  ('01900000-0000-7000-8000-000000000202', 'CONTROL',      'CHANGE',     'Change controls and risk mappings'),
  ('01900000-0000-7000-8000-000000000203', 'CONTROL',      'DISPLAY',    'Display controls'),
  ('01900000-0000-7000-8000-000000000204', 'CONTROL',      'ATTEST',     'Attest that controls operated'),
  ('01900000-0000-7000-8000-000000000205', 'CONTROL_TEST', 'PLAN',       'Plan control tests'),
  ('01900000-0000-7000-8000-000000000206', 'CONTROL_TEST', 'EXECUTE',    'Execute control tests'),
  ('01900000-0000-7000-8000-000000000207', 'CONTROL_TEST', 'REVIEW',     'Review and sign off control tests'),
  ('01900000-0000-7000-8000-000000000208', 'CONTROL_TEST', 'DISPLAY',    'Display control tests'),
  ('01900000-0000-7000-8000-000000000209', 'COMPLIANCE',   'CHANGE',     'Map controls and decide applicability'),
  ('01900000-0000-7000-8000-00000000020a', 'COMPLIANCE',   'DISPLAY',    'Display frameworks and coverage'),
  ('01900000-0000-7000-8000-00000000020b', 'EVIDENCE',     'UPLOAD',     'Upload evidence'),
  ('01900000-0000-7000-8000-00000000020c', 'EVIDENCE',     'DISPLAY',    'Display and download evidence'),
  ('01900000-0000-7000-8000-00000000020d', 'EVIDENCE',     'REQUEST',    'Request evidence and accept it'),
  ('01900000-0000-7000-8000-00000000020e', 'EVIDENCE',     'LEGAL_HOLD', 'Place and lift legal holds'),
  ('01900000-0000-7000-8000-00000000020f', 'ISSUE',        'CREATE',     'Raise issues'),
  ('01900000-0000-7000-8000-000000000210', 'ISSUE',        'CHANGE',     'Change issues'),
  ('01900000-0000-7000-8000-000000000211', 'ISSUE',        'DISPLAY',    'Display issues');
