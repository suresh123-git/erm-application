-- B8: risk quantification (QNT), interdependency (COR), analytics store and report engine (DWH).

-- =========================================================================================
-- Quantification
-- =========================================================================================
CREATE TABLE quant_scenario (
  tenant_id    uuid NOT NULL REFERENCES tenant (id),
  id           uuid NOT NULL,
  scenario_no  text NOT NULL,
  risk_id      uuid NOT NULL,
  name         text NOT NULL,
  kind         text NOT NULL DEFAULT 'residual' CHECK (kind IN ('inherent', 'residual')),
  currency     text NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  -- { min, mostLikely, max } events per year
  frequency    jsonb NOT NULL,
  -- { distribution: lognormal, p05, p95, cap? } or { distribution: pert, min, mostLikely, max, cap? }
  magnitude    jsonb NOT NULL,
  rationale    text NOT NULL,
  data_sources text,
  status       text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'approved', 'retired')),
  owner_id     uuid NOT NULL,
  created_by   uuid NOT NULL,
  approved_by  uuid,
  approved_at  timestamptz,
  version      int NOT NULL DEFAULT 1,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, scenario_no),
  FOREIGN KEY (tenant_id, risk_id) REFERENCES risk (tenant_id, id),
  FOREIGN KEY (tenant_id, owner_id) REFERENCES app_user (tenant_id, id)
);
SELECT app_enable_tenant_rls('quant_scenario');

-- Saved portfolios: which scenarios are aggregated and the correlation assumed between them.
CREATE TABLE quant_portfolio (
  tenant_id    uuid NOT NULL REFERENCES tenant (id),
  id           uuid NOT NULL,
  name         text NOT NULL,
  currency     text NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  scenario_ids uuid[] NOT NULL CHECK (cardinality(scenario_ids) BETWEEN 2 AND 50),
  -- [{ a, b, rho, rationale }]; pairs not listed are independent.
  correlations jsonb NOT NULL DEFAULT '[]',
  created_by   uuid NOT NULL,
  version      int NOT NULL DEFAULT 1,
  created_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id)
);
SELECT app_enable_tenant_rls('quant_portfolio');

-- Every run keeps its exact inputs, seed and engine version, so it can be reproduced.
CREATE TABLE quant_run (
  tenant_id      uuid NOT NULL REFERENCES tenant (id),
  id             uuid NOT NULL,
  scope          text NOT NULL CHECK (scope IN ('scenario', 'portfolio')),
  scenario_id    uuid,
  portfolio_id   uuid,
  inputs         jsonb NOT NULL,
  inputs_sha256  text NOT NULL,
  iterations     int NOT NULL CHECK (iterations BETWEEN 1000 AND 200000),
  seed           bigint NOT NULL,
  engine_version text NOT NULL,
  results        jsonb NOT NULL,
  duration_ms    int NOT NULL,
  created_by     uuid,
  created_at     timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id)
);
CREATE INDEX quant_run_scenario ON quant_run (tenant_id, scenario_id, created_at DESC);
SELECT app_enable_tenant_rls('quant_run');
REVOKE UPDATE, DELETE, TRUNCATE ON quant_run FROM erm_app;

-- =========================================================================================
-- Risk graph and bow-tie
-- =========================================================================================
CREATE TABLE risk_relation (
  tenant_id   uuid NOT NULL REFERENCES tenant (id),
  from_risk_id uuid NOT NULL,
  to_risk_id  uuid NOT NULL,
  kind        text NOT NULL CHECK (kind IN ('causes', 'amplifies', 'correlates')),
  strength    text NOT NULL DEFAULT 'moderate' CHECK (strength IN ('weak', 'moderate', 'strong')),
  note        text,
  created_by  uuid NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, from_risk_id, to_risk_id, kind),
  FOREIGN KEY (tenant_id, from_risk_id) REFERENCES risk (tenant_id, id),
  FOREIGN KEY (tenant_id, to_risk_id) REFERENCES risk (tenant_id, id),
  CHECK (from_risk_id <> to_risk_id),
  -- Correlation has no direction: stored once, lower id first.
  CHECK (kind <> 'correlates' OR from_risk_id < to_risk_id)
);
CREATE INDEX risk_relation_to ON risk_relation (tenant_id, to_risk_id);
SELECT app_enable_tenant_rls('risk_relation');

CREATE TABLE bowtie_item (
  tenant_id   uuid NOT NULL REFERENCES tenant (id),
  id          uuid NOT NULL,
  risk_id     uuid NOT NULL,
  side        text NOT NULL CHECK (side IN ('cause', 'consequence')),
  title       text NOT NULL,
  description text,
  sort_order  int NOT NULL DEFAULT 0,
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, risk_id) REFERENCES risk (tenant_id, id)
);
SELECT app_enable_tenant_rls('bowtie_item');

-- A barrier is a control placed on a cause (prevents) or a consequence (mitigates).
CREATE TABLE bowtie_barrier (
  tenant_id  uuid NOT NULL REFERENCES tenant (id),
  item_id    uuid NOT NULL,
  control_id uuid NOT NULL,
  PRIMARY KEY (tenant_id, item_id, control_id),
  FOREIGN KEY (tenant_id, item_id) REFERENCES bowtie_item (tenant_id, id),
  FOREIGN KEY (tenant_id, control_id) REFERENCES control (tenant_id, id)
);
SELECT app_enable_tenant_rls('bowtie_barrier');

-- =========================================================================================
-- Analytics store
-- =========================================================================================
-- How far the store has read the change log (the domain's change data capture stream).
CREATE TABLE an_cursor (
  tenant_id  uuid NOT NULL REFERENCES tenant (id),
  last_seq   bigint NOT NULL DEFAULT 0,
  last_full_refresh timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id)
);
SELECT app_enable_tenant_rls('an_cursor');

-- Current state of each reportable object, flattened for querying.
CREATE TABLE an_object (
  tenant_id   uuid NOT NULL REFERENCES tenant (id),
  dataset     text NOT NULL,
  object_id   uuid NOT NULL,
  org_unit_id uuid,
  attrs       jsonb NOT NULL,
  refreshed_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, dataset, object_id)
);
CREATE INDEX an_object_attrs ON an_object USING gin (attrs jsonb_path_ops);
SELECT app_enable_tenant_rls('an_object');

-- Period-end copies of an_object, for trends across periods.
CREATE TABLE an_snapshot (
  tenant_id   uuid NOT NULL REFERENCES tenant (id),
  period      date NOT NULL,
  dataset     text NOT NULL,
  object_id   uuid NOT NULL,
  org_unit_id uuid,
  attrs       jsonb NOT NULL,
  PRIMARY KEY (tenant_id, period, dataset, object_id)
);
CREATE INDEX an_snapshot_dataset ON an_snapshot (tenant_id, dataset, period);
SELECT app_enable_tenant_rls('an_snapshot');

CREATE TABLE report_definition (
  tenant_id   uuid NOT NULL REFERENCES tenant (id),
  id          uuid NOT NULL,
  name        text NOT NULL,
  description text,
  dataset     text NOT NULL,
  definition  jsonb NOT NULL,
  owner_id    uuid NOT NULL,
  shared      boolean NOT NULL DEFAULT false,
  version     int NOT NULL DEFAULT 1,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, owner_id) REFERENCES app_user (tenant_id, id)
);
SELECT app_enable_tenant_rls('report_definition');

INSERT INTO permission (id, object_code, activity, description) VALUES
  ('01900000-0000-7000-8000-000000000b01', 'QUANT', 'CHANGE', 'Create and edit quantification scenarios and portfolios'),
  ('01900000-0000-7000-8000-000000000b02', 'QUANT', 'APPROVE', 'Approve quantification scenarios'),
  ('01900000-0000-7000-8000-000000000b03', 'QUANT', 'RUN', 'Run simulations and back-tests'),
  ('01900000-0000-7000-8000-000000000b04', 'QUANT', 'DISPLAY', 'Display scenarios and results'),
  ('01900000-0000-7000-8000-000000000b05', 'REPORT', 'DESIGN', 'Design and share report definitions; take analytics snapshots');

DO $$
DECLARE t uuid;
BEGIN
  FOR t IN SELECT id FROM tenant LOOP
    PERFORM set_config('app.tenant_id', t::text, true);
    INSERT INTO number_range (tenant_id, object_type, prefix) VALUES (t, 'QUANT_SCENARIO', 'QS-') ON CONFLICT DO NOTHING;
    INSERT INTO an_cursor (tenant_id) VALUES (t) ON CONFLICT DO NOTHING;
  END LOOP;
  PERFORM set_config('app.tenant_id', '', true);
END $$;
