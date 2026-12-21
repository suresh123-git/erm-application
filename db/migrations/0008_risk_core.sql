-- B2 risk core: taxonomy, objectives, risks, scoring profiles, assessments, score ledger,
-- appetite, treatment, action plans and indicators. Every table gets forced RLS.

CREATE EXTENSION IF NOT EXISTS pg_trgm;

-- ---------- taxonomy (customizing) ----------
CREATE TABLE risk_category (
  tenant_id   uuid NOT NULL REFERENCES tenant (id),
  id          uuid NOT NULL,
  parent_id   uuid,
  code        text NOT NULL CHECK (code ~ '^[A-Z][A-Z0-9_]{1,39}$'),
  name        text NOT NULL,
  description text,
  source      text NOT NULL DEFAULT 'custom' CHECK (source IN ('custom', 'seed')),
  active      boolean NOT NULL DEFAULT true,
  version     int NOT NULL DEFAULT 1,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, code),
  FOREIGN KEY (tenant_id, parent_id) REFERENCES risk_category (tenant_id, id)
);
SELECT app_enable_tenant_rls('risk_category');

CREATE TABLE driver_category (
  tenant_id uuid NOT NULL REFERENCES tenant (id),
  id        uuid NOT NULL,
  code      text NOT NULL CHECK (code ~ '^[A-Z][A-Z0-9_]{1,39}$'),
  name      text NOT NULL,
  active    boolean NOT NULL DEFAULT true,
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, code)
);
SELECT app_enable_tenant_rls('driver_category');

CREATE TABLE impact_category (
  tenant_id uuid NOT NULL REFERENCES tenant (id),
  id        uuid NOT NULL,
  code      text NOT NULL CHECK (code ~ '^[A-Z][A-Z0-9_]{1,39}$'),
  name      text NOT NULL,
  unit      text NOT NULL DEFAULT 'rating' CHECK (unit IN ('currency', 'count', 'days', 'rating')),
  active    boolean NOT NULL DEFAULT true,
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, code)
);
SELECT app_enable_tenant_rls('impact_category');

-- ---------- objectives ----------
CREATE TABLE objective (
  tenant_id    uuid NOT NULL REFERENCES tenant (id),
  id           uuid NOT NULL,
  parent_id    uuid,
  org_unit_id  uuid NOT NULL,
  code         text NOT NULL,
  name         text NOT NULL,
  description  text,
  owner_id     uuid,
  period_start date,
  period_end   date,
  status       text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'retired')),
  version      int NOT NULL DEFAULT 1,
  created_at   timestamptz NOT NULL DEFAULT now(),
  created_by   uuid,
  updated_at   timestamptz NOT NULL DEFAULT now(),
  updated_by   uuid,
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, code),
  FOREIGN KEY (tenant_id, parent_id) REFERENCES objective (tenant_id, id),
  FOREIGN KEY (tenant_id, org_unit_id) REFERENCES org_unit (tenant_id, id),
  FOREIGN KEY (tenant_id, owner_id) REFERENCES app_user (tenant_id, id),
  CHECK (period_end IS NULL OR period_start IS NULL OR period_end >= period_start)
);
SELECT app_enable_tenant_rls('objective');

-- ---------- risks ----------
CREATE TABLE risk_template (
  tenant_id       uuid NOT NULL REFERENCES tenant (id),
  id              uuid NOT NULL,
  code            text NOT NULL CHECK (code ~ '^[A-Z][A-Z0-9_]{1,39}$'),
  title           text NOT NULL,
  description     text,
  category_id     uuid NOT NULL,
  default_drivers jsonb NOT NULL DEFAULT '[]',
  default_impacts jsonb NOT NULL DEFAULT '[]',
  active          boolean NOT NULL DEFAULT true,
  version         int NOT NULL DEFAULT 1,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, code),
  FOREIGN KEY (tenant_id, category_id) REFERENCES risk_category (tenant_id, id)
);
SELECT app_enable_tenant_rls('risk_template');

CREATE TABLE risk (
  tenant_id   uuid NOT NULL REFERENCES tenant (id),
  id          uuid NOT NULL,
  risk_no     text NOT NULL,
  title       text NOT NULL CHECK (length(title) BETWEEN 3 AND 300),
  description text,
  org_unit_id uuid NOT NULL,
  category_id uuid NOT NULL,
  owner_id    uuid NOT NULL,
  template_id uuid,
  status      text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'in_review', 'active', 'retired')),
  treatment   text CHECK (treatment IN ('accept', 'mitigate', 'transfer', 'avoid')),
  ext         jsonb NOT NULL DEFAULT '{}',
  version     int NOT NULL DEFAULT 1,
  created_at  timestamptz NOT NULL DEFAULT now(),
  created_by  uuid,
  updated_at  timestamptz NOT NULL DEFAULT now(),
  updated_by  uuid,
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, risk_no),
  FOREIGN KEY (tenant_id, org_unit_id) REFERENCES org_unit (tenant_id, id),
  FOREIGN KEY (tenant_id, category_id) REFERENCES risk_category (tenant_id, id),
  FOREIGN KEY (tenant_id, owner_id) REFERENCES app_user (tenant_id, id),
  FOREIGN KEY (tenant_id, template_id) REFERENCES risk_template (tenant_id, id)
);
CREATE INDEX risk_org ON risk (tenant_id, org_unit_id);
CREATE INDEX risk_owner ON risk (tenant_id, owner_id);
CREATE INDEX risk_title_trgm ON risk USING gin (title gin_trgm_ops);
SELECT app_enable_tenant_rls('risk');

CREATE TABLE risk_driver (
  tenant_id          uuid NOT NULL REFERENCES tenant (id),
  id                 uuid NOT NULL,
  risk_id            uuid NOT NULL,
  driver_category_id uuid,
  description        text NOT NULL,
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, risk_id) REFERENCES risk (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, driver_category_id) REFERENCES driver_category (tenant_id, id)
);
SELECT app_enable_tenant_rls('risk_driver');

CREATE TABLE risk_impact (
  tenant_id          uuid NOT NULL REFERENCES tenant (id),
  id                 uuid NOT NULL,
  risk_id            uuid NOT NULL,
  impact_category_id uuid,
  description        text NOT NULL,
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, risk_id) REFERENCES risk (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, impact_category_id) REFERENCES impact_category (tenant_id, id)
);
SELECT app_enable_tenant_rls('risk_impact');

CREATE TABLE risk_objective (
  tenant_id    uuid NOT NULL REFERENCES tenant (id),
  risk_id      uuid NOT NULL,
  objective_id uuid NOT NULL,
  PRIMARY KEY (tenant_id, risk_id, objective_id),
  FOREIGN KEY (tenant_id, risk_id) REFERENCES risk (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, objective_id) REFERENCES objective (tenant_id, id)
);
SELECT app_enable_tenant_rls('risk_objective');

CREATE TABLE saved_view (
  tenant_id   uuid NOT NULL REFERENCES tenant (id),
  id          uuid NOT NULL,
  user_id     uuid NOT NULL,
  object_type text NOT NULL,
  name        text NOT NULL,
  query       jsonb NOT NULL,
  shared      boolean NOT NULL DEFAULT false,
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, user_id, object_type, name),
  FOREIGN KEY (tenant_id, user_id) REFERENCES app_user (tenant_id, id)
);
SELECT app_enable_tenant_rls('saved_view');

-- ---------- scoring ----------
-- A profile version is immutable once active; assessments pin the exact profile row they used.
CREATE TABLE scoring_profile (
  tenant_id      uuid NOT NULL REFERENCES tenant (id),
  id             uuid NOT NULL,
  code           text NOT NULL CHECK (code ~ '^[A-Z][A-Z0-9_]{1,39}$'),
  version        int NOT NULL,
  name           text NOT NULL,
  status         text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'active', 'retired')),
  definition     jsonb NOT NULL,
  effective_from date,
  activated_by   uuid,
  activated_at   timestamptz,
  created_at     timestamptz NOT NULL DEFAULT now(),
  created_by     uuid,
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, code, version)
);
CREATE UNIQUE INDEX scoring_profile_one_active ON scoring_profile (tenant_id) WHERE status = 'active';
SELECT app_enable_tenant_rls('scoring_profile');

CREATE TABLE assessment_campaign (
  tenant_id        uuid NOT NULL REFERENCES tenant (id),
  id               uuid NOT NULL,
  name             text NOT NULL,
  kind             text NOT NULL DEFAULT 'residual' CHECK (kind IN ('inherent', 'residual', 'target')),
  scope_org_id     uuid NOT NULL,
  include_children boolean NOT NULL DEFAULT true,
  due_date         date NOT NULL,
  status           text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'launched', 'closed')),
  launched_at      timestamptz,
  created_at       timestamptz NOT NULL DEFAULT now(),
  created_by       uuid,
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, scope_org_id) REFERENCES org_unit (tenant_id, id)
);
SELECT app_enable_tenant_rls('assessment_campaign');

CREATE TABLE assessment (
  tenant_id       uuid NOT NULL REFERENCES tenant (id),
  id              uuid NOT NULL,
  risk_id         uuid NOT NULL,
  profile_id      uuid NOT NULL,
  kind            text NOT NULL CHECK (kind IN ('inherent', 'residual', 'target')),
  campaign_id     uuid,
  status          text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'in_review', 'approved', 'rejected')),
  assessor_id     uuid NOT NULL,
  computed_score  numeric,
  computed_band   text,
  override_band   text,
  override_reason text,
  final_score     numeric,
  final_band      text,
  exposure        numeric CHECK (exposure IS NULL OR exposure >= 0),
  currency        text CHECK (currency IS NULL OR currency ~ '^[A-Z]{3}$'),
  comment         text,
  due_date        date,
  submitted_at    timestamptz,
  decided_at      timestamptz,
  version         int NOT NULL DEFAULT 1,
  created_at      timestamptz NOT NULL DEFAULT now(),
  created_by      uuid,
  updated_at      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, risk_id) REFERENCES risk (tenant_id, id),
  FOREIGN KEY (tenant_id, profile_id) REFERENCES scoring_profile (tenant_id, id),
  FOREIGN KEY (tenant_id, campaign_id) REFERENCES assessment_campaign (tenant_id, id),
  FOREIGN KEY (tenant_id, assessor_id) REFERENCES app_user (tenant_id, id),
  CHECK ((override_band IS NULL) = (override_reason IS NULL))
);
CREATE INDEX assessment_risk ON assessment (tenant_id, risk_id, kind);
SELECT app_enable_tenant_rls('assessment');

CREATE TABLE assessment_score (
  tenant_id     uuid NOT NULL REFERENCES tenant (id),
  assessment_id uuid NOT NULL,
  dimension     text NOT NULL,
  level         int NOT NULL CHECK (level BETWEEN 1 AND 10),
  raw_value     numeric,
  rationale     text,
  source        text NOT NULL DEFAULT 'human' CHECK (source IN ('human', 'ai_suggestion')),
  PRIMARY KEY (tenant_id, assessment_id, dimension),
  FOREIGN KEY (tenant_id, assessment_id) REFERENCES assessment (tenant_id, id) ON DELETE CASCADE
);
SELECT app_enable_tenant_rls('assessment_score');

-- Single fact table of approved scores (SAP ACDOCA pattern): current scores and trends derive from it.
CREATE TABLE risk_score_ledger (
  tenant_id     uuid NOT NULL REFERENCES tenant (id),
  id            uuid NOT NULL,
  risk_id       uuid NOT NULL,
  assessment_id uuid NOT NULL,
  profile_id    uuid NOT NULL,
  score_type    text NOT NULL CHECK (score_type IN ('inherent', 'residual', 'target')),
  score         numeric NOT NULL,
  band_code     text NOT NULL,
  exposure      numeric,
  currency      text,
  posted_at     timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, risk_id) REFERENCES risk (tenant_id, id),
  FOREIGN KEY (tenant_id, assessment_id) REFERENCES assessment (tenant_id, id)
);
CREATE INDEX risk_score_ledger_risk ON risk_score_ledger (tenant_id, risk_id, score_type, posted_at DESC);
SELECT app_enable_tenant_rls('risk_score_ledger');
REVOKE UPDATE, DELETE, TRUNCATE ON risk_score_ledger FROM erm_app;
CREATE TRIGGER risk_score_ledger_append_only BEFORE UPDATE OR DELETE ON risk_score_ledger
  FOR EACH ROW EXECUTE FUNCTION app_forbid_change();

-- Views run as the caller, so row-level security still applies (PostgreSQL 15+).
CREATE VIEW v_risk_current_score WITH (security_invoker = true) AS
  SELECT DISTINCT ON (l.tenant_id, l.risk_id, l.score_type)
         l.tenant_id, l.risk_id, l.score_type, l.score, l.band_code, l.exposure, l.currency, l.posted_at
    FROM risk_score_ledger l
   ORDER BY l.tenant_id, l.risk_id, l.score_type, l.posted_at DESC;

-- ---------- appetite ----------
CREATE TABLE risk_appetite (
  tenant_id       uuid NOT NULL REFERENCES tenant (id),
  id              uuid NOT NULL,
  org_unit_id     uuid NOT NULL,
  category_id     uuid,
  statement       text NOT NULL,
  tolerance_score numeric NOT NULL CHECK (tolerance_score >= 0),
  status          text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'approved', 'retired')),
  valid_from      date NOT NULL DEFAULT current_date,
  valid_to        date,
  approved_by     uuid,
  approved_at     timestamptz,
  version         int NOT NULL DEFAULT 1,
  created_at      timestamptz NOT NULL DEFAULT now(),
  created_by      uuid,
  updated_at      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, org_unit_id) REFERENCES org_unit (tenant_id, id),
  FOREIGN KEY (tenant_id, category_id) REFERENCES risk_category (tenant_id, id)
);
SELECT app_enable_tenant_rls('risk_appetite');

CREATE TABLE appetite_breach (
  tenant_id   uuid NOT NULL REFERENCES tenant (id),
  id          uuid NOT NULL,
  risk_id     uuid NOT NULL,
  appetite_id uuid NOT NULL,
  score       numeric NOT NULL,
  band_code   text NOT NULL,
  status      text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'resolved')),
  detected_at timestamptz NOT NULL DEFAULT now(),
  resolved_at timestamptz,
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, risk_id) REFERENCES risk (tenant_id, id),
  FOREIGN KEY (tenant_id, appetite_id) REFERENCES risk_appetite (tenant_id, id)
);
CREATE UNIQUE INDEX appetite_breach_open ON appetite_breach (tenant_id, risk_id) WHERE status = 'open';
SELECT app_enable_tenant_rls('appetite_breach');

-- ---------- treatment and actions ----------
CREATE TABLE risk_treatment (
  tenant_id   uuid NOT NULL REFERENCES tenant (id),
  id          uuid NOT NULL,
  risk_id     uuid NOT NULL,
  decision    text NOT NULL CHECK (decision IN ('accept', 'mitigate', 'transfer', 'avoid')),
  rationale   text NOT NULL,
  status      text NOT NULL DEFAULT 'in_review' CHECK (status IN ('in_review', 'approved', 'rejected', 'withdrawn')),
  proposed_by uuid NOT NULL,
  proposed_at timestamptz NOT NULL DEFAULT now(),
  decided_at  timestamptz,
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, risk_id) REFERENCES risk (tenant_id, id)
);
SELECT app_enable_tenant_rls('risk_treatment');

CREATE TABLE action_plan (
  tenant_id         uuid NOT NULL REFERENCES tenant (id),
  id                uuid NOT NULL,
  action_no         text NOT NULL,
  parent_type       text NOT NULL CHECK (parent_type IN ('risk', 'issue')),
  parent_id         uuid NOT NULL,
  org_unit_id       uuid NOT NULL,
  title             text NOT NULL,
  description       text,
  owner_id          uuid NOT NULL,
  due_date          date NOT NULL,
  status            text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'in_progress', 'done', 'cancelled')),
  pct_done          int NOT NULL DEFAULT 0 CHECK (pct_done BETWEEN 0 AND 100),
  evidence_required boolean NOT NULL DEFAULT false,
  completion_note   text,
  completed_at      timestamptz,
  last_reminded_on  date,
  version           int NOT NULL DEFAULT 1,
  created_at        timestamptz NOT NULL DEFAULT now(),
  created_by        uuid,
  updated_at        timestamptz NOT NULL DEFAULT now(),
  updated_by        uuid,
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, action_no),
  FOREIGN KEY (tenant_id, owner_id) REFERENCES app_user (tenant_id, id),
  FOREIGN KEY (tenant_id, org_unit_id) REFERENCES org_unit (tenant_id, id)
);
CREATE INDEX action_plan_parent ON action_plan (tenant_id, parent_type, parent_id);
CREATE INDEX action_plan_due ON action_plan (tenant_id, due_date) WHERE status IN ('open', 'in_progress');
SELECT app_enable_tenant_rls('action_plan');

-- ---------- indicators ----------
CREATE TABLE indicator (
  tenant_id   uuid NOT NULL REFERENCES tenant (id),
  id          uuid NOT NULL,
  code        text NOT NULL CHECK (code ~ '^[A-Z][A-Z0-9_-]{1,39}$'),
  kind        text NOT NULL CHECK (kind IN ('KRI', 'KCI')),
  name        text NOT NULL,
  description text,
  risk_id     uuid,
  org_unit_id uuid NOT NULL,
  unit        text NOT NULL,
  frequency   text NOT NULL CHECK (frequency IN ('daily', 'weekly', 'monthly', 'quarterly')),
  direction   text NOT NULL CHECK (direction IN ('higher_is_worse', 'lower_is_worse')),
  amber       numeric NOT NULL,
  red         numeric NOT NULL,
  owner_id    uuid NOT NULL,
  source      text NOT NULL DEFAULT 'manual' CHECK (source IN ('manual', 'api', 'csv')),
  active      boolean NOT NULL DEFAULT true,
  version     int NOT NULL DEFAULT 1,
  created_at  timestamptz NOT NULL DEFAULT now(),
  created_by  uuid,
  updated_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, code),
  FOREIGN KEY (tenant_id, risk_id) REFERENCES risk (tenant_id, id),
  FOREIGN KEY (tenant_id, org_unit_id) REFERENCES org_unit (tenant_id, id),
  FOREIGN KEY (tenant_id, owner_id) REFERENCES app_user (tenant_id, id),
  CHECK ((direction = 'higher_is_worse' AND red >= amber) OR (direction = 'lower_is_worse' AND red <= amber))
);
SELECT app_enable_tenant_rls('indicator');

CREATE TABLE indicator_value (
  tenant_id    uuid NOT NULL REFERENCES tenant (id),
  indicator_id uuid NOT NULL,
  period_end   date NOT NULL,
  value        numeric NOT NULL,
  status       text NOT NULL CHECK (status IN ('green', 'amber', 'red')),
  source       text NOT NULL CHECK (source IN ('manual', 'api', 'csv')),
  captured_by  uuid,
  captured_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, indicator_id, period_end),
  FOREIGN KEY (tenant_id, indicator_id) REFERENCES indicator (tenant_id, id)
);
SELECT app_enable_tenant_rls('indicator_value');

-- ---------- permissions ----------
INSERT INTO permission (id, object_code, activity, description) VALUES
  ('01900000-0000-7000-8000-000000000101', 'RISK',            'CREATE',  'Create risks'),
  ('01900000-0000-7000-8000-000000000102', 'RISK',            'CHANGE',  'Change risks'),
  ('01900000-0000-7000-8000-000000000103', 'RISK',            'DISPLAY', 'Display risks'),
  ('01900000-0000-7000-8000-000000000104', 'RISK',            'RETIRE',  'Retire risks'),
  ('01900000-0000-7000-8000-000000000105', 'RISK_ASSESSMENT', 'CREATE',  'Create and submit risk assessments'),
  ('01900000-0000-7000-8000-000000000106', 'RISK_ASSESSMENT', 'DISPLAY', 'Display risk assessments'),
  ('01900000-0000-7000-8000-000000000107', 'RISK_ASSESSMENT', 'CAMPAIGN','Run assessment campaigns'),
  ('01900000-0000-7000-8000-000000000108', 'OBJECTIVE',       'CHANGE',  'Create and change objectives'),
  ('01900000-0000-7000-8000-000000000109', 'OBJECTIVE',       'DISPLAY', 'Display objectives'),
  ('01900000-0000-7000-8000-00000000010a', 'APPETITE',        'CHANGE',  'Draft risk appetite'),
  ('01900000-0000-7000-8000-00000000010b', 'APPETITE',        'APPROVE', 'Approve risk appetite'),
  ('01900000-0000-7000-8000-00000000010c', 'APPETITE',        'DISPLAY', 'Display risk appetite and breaches'),
  ('01900000-0000-7000-8000-00000000010d', 'ACTION_PLAN',     'CREATE',  'Create action plans'),
  ('01900000-0000-7000-8000-00000000010e', 'ACTION_PLAN',     'CHANGE',  'Change action plans'),
  ('01900000-0000-7000-8000-00000000010f', 'ACTION_PLAN',     'DISPLAY', 'Display action plans'),
  ('01900000-0000-7000-8000-000000000110', 'INDICATOR',       'CHANGE',  'Define indicators'),
  ('01900000-0000-7000-8000-000000000111', 'INDICATOR',       'CAPTURE', 'Capture indicator values'),
  ('01900000-0000-7000-8000-000000000112', 'INDICATOR',       'DISPLAY', 'Display indicators');
