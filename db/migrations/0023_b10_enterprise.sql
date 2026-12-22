-- B10: enterprise tier (ENT), project and program risk (PRJ), ESG and climate (ESG), mobile backend (MOB).

-- =========================================================================================
-- ENT-01 Dedicated databases. The shared database is the directory: its tenant table says which
-- database holds each tenant. Every database knows its own name, so a tenant's rows can be removed
-- from a database only once the directory has moved the tenant somewhere else.
-- =========================================================================================
CREATE TABLE cluster_identity (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  name      text NOT NULL CHECK (name ~ '^[a-z][a-z0-9-]{1,30}$')
);
INSERT INTO cluster_identity (name) VALUES ('shared');
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON cluster_identity FROM erm_app;
GRANT SELECT ON cluster_identity TO erm_app;

ALTER TABLE tenant
  ADD COLUMN db_cluster text NOT NULL DEFAULT 'shared' CHECK (db_cluster ~ '^[a-z][a-z0-9-]{1,30}$'),
  ADD COLUMN move_state text CHECK (move_state IN ('moving')),
  ADD COLUMN move_target text,
  -- ENT-04 sandboxes: a sandbox belongs to one production tenant and promotes configuration to it.
  ADD COLUMN kind text NOT NULL DEFAULT 'production' CHECK (kind IN ('production', 'sandbox')),
  ADD COLUMN parent_tenant_id uuid REFERENCES tenant (id),
  -- MOB-01: what a push notification may show on a lock screen.
  ADD COLUMN push_detail text NOT NULL DEFAULT 'minimal' CHECK (push_detail IN ('minimal', 'subject')),
  -- PRJ-02: a project risk at or above this score (1-25) is escalated to the enterprise register.
  ADD COLUMN project_escalation_score int NOT NULL DEFAULT 15 CHECK (project_escalation_score BETWEEN 1 AND 25),
  ADD CONSTRAINT tenant_sandbox_parent CHECK ((kind = 'sandbox') = (parent_tenant_id IS NOT NULL));

/**
 * Removes every row of one tenant from this database after it moved elsewhere (ENT-01). Refuses when
 * this database's copy of the tenant row still points here, so live data can never be evicted.
 */
CREATE FUNCTION app_evict_tenant(target uuid) RETURNS jsonb
  LANGUAGE plpgsql AS $$
DECLARE
  home text; me text; tbl text; remaining text[]; next_round text[]; pass int := 0; n bigint; total bigint := 0;
BEGIN
  SELECT db_cluster INTO home FROM tenant WHERE id = target;
  IF NOT FOUND THEN RAISE EXCEPTION 'tenant not found'; END IF;
  SELECT name INTO me FROM cluster_identity;
  IF home = me THEN RAISE EXCEPTION 'tenant % still lives in this database (%)', target, me; END IF;
  PERFORM set_config('app.tenant_id', target::text, true);
  PERFORM set_config('app.tenant_purge', target::text, true);
  SELECT array_agg(c.table_name::text) INTO remaining FROM information_schema.columns c
    JOIN information_schema.tables x ON x.table_schema = c.table_schema AND x.table_name = c.table_name AND x.table_type = 'BASE TABLE'
   WHERE c.table_schema = 'public' AND c.column_name = 'tenant_id' AND c.table_name NOT IN ('rate_bucket');
  WHILE array_length(remaining, 1) > 0 LOOP
    pass := pass + 1;
    IF pass > 50 THEN RAISE EXCEPTION 'eviction did not converge; left: %', remaining; END IF;
    next_round := '{}';
    FOREACH tbl IN ARRAY remaining LOOP
      BEGIN
        EXECUTE format('DELETE FROM %I WHERE tenant_id = $1', tbl) USING target;
        GET DIAGNOSTICS n = ROW_COUNT;
        total := total + n;
      EXCEPTION WHEN foreign_key_violation THEN
        next_round := next_round || tbl;
      END;
    END LOOP;
    remaining := next_round;
  END LOOP;
  RETURN jsonb_build_object('rowsDeleted', total, 'passes', pass, 'database', me);
END $$;
REVOKE EXECUTE ON FUNCTION app_evict_tenant(uuid) FROM PUBLIC, erm_app;

-- Platform history, not tenant data (so no tenant_id column, no row-level security).
CREATE TABLE tenant_move (
  id           uuid PRIMARY KEY,
  moved_tenant uuid NOT NULL REFERENCES tenant (id),
  from_cluster text NOT NULL,
  to_cluster   text NOT NULL,
  status       text NOT NULL CHECK (status IN ('copying', 'switched', 'failed', 'cleaned')),
  tables       int,
  rows_copied  bigint,
  checksums    jsonb,
  error        text,
  started_at   timestamptz NOT NULL DEFAULT now(),
  switched_at  timestamptz,
  cleaned_at   timestamptz,
  performed_by text NOT NULL
);
GRANT SELECT ON tenant_move TO erm_app;

-- =========================================================================================
-- ENT-02 Customer-managed keys. tenant.kms_key_arn stays the key new files are written with.
-- =========================================================================================
CREATE TABLE tenant_key (
  tenant_id      uuid NOT NULL REFERENCES tenant (id),
  id             uuid NOT NULL,
  key_arn        text NOT NULL CHECK (key_arn ~ '^arn:aws:kms:ap-south-[12]:[0-9]{12}:key/[A-Za-z0-9-]+$'),
  managed_by     text NOT NULL CHECK (managed_by IN ('platform', 'customer')),
  status         text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'verified', 'active', 'retired', 'unavailable', 'released')),
  registered_by  uuid,
  verified_at    timestamptz,
  activated_by   uuid,
  activated_at   timestamptz,
  retired_at     timestamptz,
  last_check_at  timestamptz,
  last_error     text,
  -- Files re-encrypted under the active key after a change (ENT-02 rotation).
  rekey_cursor   timestamptz,
  rekeyed        int NOT NULL DEFAULT 0,
  rekey_done_at  timestamptz,
  created_at     timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, key_arn)
);
CREATE UNIQUE INDEX tenant_key_one_active ON tenant_key (tenant_id) WHERE status IN ('active', 'unavailable');
SELECT app_enable_tenant_rls('tenant_key');

-- =========================================================================================
-- ENT-03 Disaster recovery drills (platform records; no tenant data).
-- =========================================================================================
CREATE TABLE dr_drill (
  id            uuid PRIMARY KEY,
  kind          text NOT NULL CHECK (kind IN ('replica_promotion', 'backup_restore', 'region_failover', 'tenant_restore')),
  environment   text NOT NULL,
  source_region text NOT NULL,
  target_region text NOT NULL,
  started_at    timestamptz NOT NULL,
  finished_at   timestamptz NOT NULL,
  rpo_seconds   int,
  rto_seconds   int NOT NULL,
  rpo_target_seconds int NOT NULL,
  rto_target_seconds int NOT NULL,
  passed        boolean NOT NULL,
  checks        jsonb NOT NULL,
  notes         text,
  performed_by  text NOT NULL,
  recorded_at   timestamptz NOT NULL DEFAULT now(),
  CHECK (finished_at >= started_at)
);
CREATE FUNCTION app_forbid_change_platform() RETURNS trigger
  LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'table % is append-only', TG_TABLE_NAME USING ERRCODE = 'insufficient_privilege';
END $$;
CREATE TRIGGER dr_drill_append_only BEFORE UPDATE OR DELETE ON dr_drill FOR EACH ROW EXECUTE FUNCTION app_forbid_change_platform();
GRANT SELECT, INSERT ON dr_drill TO erm_app;

-- Written on the primary every minute; its newest row on a promoted replica gives the measured RPO.
CREATE TABLE dr_canary (
  id         int PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  written_at timestamptz NOT NULL
);
GRANT SELECT, INSERT, UPDATE ON dr_canary TO erm_app;

-- =========================================================================================
-- ENT-04 Promotion of sandbox configuration into production. Stored in the production tenant.
-- =========================================================================================
CREATE TABLE config_promotion (
  tenant_id        uuid NOT NULL REFERENCES tenant (id),
  id               uuid NOT NULL,
  promotion_no     text NOT NULL,
  -- No foreign key: production and its sandbox may live in different databases (ENT-01).
  source_tenant_id uuid NOT NULL,
  source_code      text NOT NULL,
  requested_by_subject text NOT NULL,
  requested_by_name    text NOT NULL,
  note             text NOT NULL,
  parts            text[] NOT NULL,
  bundle           jsonb NOT NULL,
  bundle_hash      text NOT NULL,
  preview          jsonb NOT NULL,
  status           text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'applied', 'rejected', 'withdrawn', 'expired')),
  decided_by       uuid,
  decided_at       timestamptz,
  decision_comment text,
  result           jsonb,
  expires_at       timestamptz NOT NULL,
  created_at       timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, promotion_no),
  FOREIGN KEY (tenant_id, decided_by) REFERENCES app_user (tenant_id, id)
);
CREATE INDEX config_promotion_source ON config_promotion (tenant_id, source_tenant_id, created_at DESC);
SELECT app_enable_tenant_rls('config_promotion');

-- =========================================================================================
-- PRJ-01 Programs, projects and project risk registers
-- =========================================================================================
CREATE TABLE program (
  tenant_id   uuid NOT NULL REFERENCES tenant (id),
  id          uuid NOT NULL,
  program_no  text NOT NULL,
  name        text NOT NULL,
  description text,
  org_unit_id uuid NOT NULL,
  manager_id  uuid NOT NULL,
  status      text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'closed')),
  version     int NOT NULL DEFAULT 1,
  created_by  uuid NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, program_no),
  FOREIGN KEY (tenant_id, org_unit_id) REFERENCES org_unit (tenant_id, id),
  FOREIGN KEY (tenant_id, manager_id) REFERENCES app_user (tenant_id, id)
);
SELECT app_enable_tenant_rls('program');

CREATE TABLE project (
  tenant_id   uuid NOT NULL REFERENCES tenant (id),
  id          uuid NOT NULL,
  project_no  text NOT NULL,
  program_id  uuid,
  name        text NOT NULL,
  description text,
  org_unit_id uuid NOT NULL,
  manager_id  uuid NOT NULL,
  sponsor_id  uuid,
  phase       text NOT NULL DEFAULT 'initiation' CHECK (phase IN ('initiation', 'planning', 'execution', 'closure')),
  status      text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'on_hold', 'closed')),
  start_date  date,
  end_date    date,
  budget      numeric(18, 2) CHECK (budget >= 0),
  currency    text NOT NULL DEFAULT 'INR' CHECK (currency ~ '^[A-Z]{3}$'),
  -- Overrides the tenant's escalation score for this project.
  escalation_score int CHECK (escalation_score BETWEEN 1 AND 25),
  closed_note text,
  version     int NOT NULL DEFAULT 1,
  created_by  uuid NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, project_no),
  CHECK (end_date IS NULL OR start_date IS NULL OR end_date >= start_date),
  FOREIGN KEY (tenant_id, program_id) REFERENCES program (tenant_id, id),
  FOREIGN KEY (tenant_id, org_unit_id) REFERENCES org_unit (tenant_id, id),
  FOREIGN KEY (tenant_id, manager_id) REFERENCES app_user (tenant_id, id),
  FOREIGN KEY (tenant_id, sponsor_id) REFERENCES app_user (tenant_id, id)
);
CREATE INDEX project_program ON project (tenant_id, program_id);
SELECT app_enable_tenant_rls('project');

CREATE TABLE project_member (
  tenant_id  uuid NOT NULL REFERENCES tenant (id),
  project_id uuid NOT NULL,
  user_id    uuid NOT NULL,
  PRIMARY KEY (tenant_id, project_id, user_id),
  FOREIGN KEY (tenant_id, project_id) REFERENCES project (tenant_id, id),
  FOREIGN KEY (tenant_id, user_id) REFERENCES app_user (tenant_id, id)
);
SELECT app_enable_tenant_rls('project_member');

CREATE TABLE project_risk (
  tenant_id     uuid NOT NULL REFERENCES tenant (id),
  id            uuid NOT NULL,
  risk_no       text NOT NULL,
  project_id    uuid NOT NULL,
  title         text NOT NULL,
  description   text,
  cause         text,
  consequence   text,
  category_id   uuid,
  owner_id      uuid NOT NULL,
  likelihood    int NOT NULL CHECK (likelihood BETWEEN 1 AND 5),
  impact        int NOT NULL CHECK (impact BETWEEN 1 AND 5),
  score         int GENERATED ALWAYS AS (likelihood * impact) STORED,
  proximity_date date,
  response      text CHECK (response IN ('avoid', 'reduce', 'transfer', 'accept')),
  response_plan text,
  status        text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'closed')),
  closed_note   text,
  enterprise_risk_id uuid,
  -- After a rejected escalation the threshold fires again only above the score that was rejected.
  escalation_suppressed_below int,
  version       int NOT NULL DEFAULT 1,
  created_by    uuid NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, risk_no),
  FOREIGN KEY (tenant_id, project_id) REFERENCES project (tenant_id, id),
  FOREIGN KEY (tenant_id, category_id) REFERENCES risk_category (tenant_id, id),
  FOREIGN KEY (tenant_id, owner_id) REFERENCES app_user (tenant_id, id),
  FOREIGN KEY (tenant_id, enterprise_risk_id) REFERENCES risk (tenant_id, id)
);
CREATE INDEX project_risk_project ON project_risk (tenant_id, project_id, status);
CREATE INDEX project_risk_enterprise ON project_risk (tenant_id, enterprise_risk_id);
SELECT app_enable_tenant_rls('project_risk');

-- PRJ-02 One escalation can carry several project risks (a pattern across projects).
CREATE TABLE project_escalation (
  tenant_id     uuid NOT NULL REFERENCES tenant (id),
  id            uuid NOT NULL,
  escalation_no text NOT NULL,
  trigger_kind  text NOT NULL CHECK (trigger_kind IN ('threshold', 'manual')),
  reason        text NOT NULL,
  org_unit_id   uuid NOT NULL,
  requested_by  uuid,
  status        text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'accepted', 'rejected', 'withdrawn')),
  decision      text CHECK (decision IN ('link', 'create')),
  enterprise_risk_id uuid,
  decided_by    uuid,
  decided_at    timestamptz,
  comment       text,
  created_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, escalation_no),
  FOREIGN KEY (tenant_id, org_unit_id) REFERENCES org_unit (tenant_id, id),
  FOREIGN KEY (tenant_id, enterprise_risk_id) REFERENCES risk (tenant_id, id),
  FOREIGN KEY (tenant_id, decided_by) REFERENCES app_user (tenant_id, id)
);
SELECT app_enable_tenant_rls('project_escalation');

CREATE TABLE project_escalation_item (
  tenant_id       uuid NOT NULL REFERENCES tenant (id),
  escalation_id   uuid NOT NULL,
  project_risk_id uuid NOT NULL,
  score_at_escalation int NOT NULL,
  PRIMARY KEY (tenant_id, escalation_id, project_risk_id),
  FOREIGN KEY (tenant_id, escalation_id) REFERENCES project_escalation (tenant_id, id),
  FOREIGN KEY (tenant_id, project_risk_id) REFERENCES project_risk (tenant_id, id)
);
CREATE INDEX project_escalation_item_risk ON project_escalation_item (tenant_id, project_risk_id);
SELECT app_enable_tenant_rls('project_escalation_item');

-- =========================================================================================
-- ESG-01 Metrics catalog, climate attributes on risks; ESG-02 collection and reporting
-- =========================================================================================
CREATE TABLE esg_metric (
  tenant_id    uuid NOT NULL REFERENCES tenant (id),
  id           uuid NOT NULL,
  code         text NOT NULL CHECK (code ~ '^[A-Z][A-Z0-9_]{1,39}$'),
  name         text NOT NULL,
  pillar       text NOT NULL CHECK (pillar IN ('E', 'S', 'G')),
  topic        text NOT NULL,
  unit         text NOT NULL,
  kind         text NOT NULL CHECK (kind IN ('input', 'derived')),
  -- input: how values from several org units combine. derived: computed from other metrics.
  aggregation  text CHECK (aggregation IN ('sum', 'avg', 'max', 'min')),
  formula      jsonb,
  decimals     int NOT NULL DEFAULT 2 CHECK (decimals BETWEEN 0 AND 6),
  higher_is_better boolean,
  brsr_attribute int CHECK (brsr_attribute BETWEEN 1 AND 9),
  brsr_ref     text,
  ghg_scope    int CHECK (ghg_scope BETWEEN 1 AND 3),
  description  text,
  source       text NOT NULL DEFAULT 'tenant' CHECK (source IN ('seed', 'tenant')),
  active       boolean NOT NULL DEFAULT true,
  created_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, code),
  CHECK ((kind = 'input') = (aggregation IS NOT NULL)),
  CHECK ((kind = 'derived') = (formula IS NOT NULL))
);
SELECT app_enable_tenant_rls('esg_metric');

CREATE TABLE esg_period (
  tenant_id  uuid NOT NULL REFERENCES tenant (id),
  id         uuid NOT NULL,
  code       text NOT NULL CHECK (code ~ '^[A-Z0-9][A-Z0-9_-]{1,19}$'),
  starts_on  date NOT NULL,
  ends_on    date NOT NULL,
  due_on     date NOT NULL,
  status     text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'locked')),
  locked_by  uuid,
  locked_at  timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, code),
  CHECK (ends_on > starts_on)
);
SELECT app_enable_tenant_rls('esg_period');

CREATE TABLE esg_target (
  tenant_id  uuid NOT NULL REFERENCES tenant (id),
  metric_id  uuid NOT NULL,
  period_id  uuid NOT NULL,
  value      numeric NOT NULL,
  note       text,
  set_by     uuid NOT NULL,
  set_at     timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, metric_id, period_id),
  FOREIGN KEY (tenant_id, metric_id) REFERENCES esg_metric (tenant_id, id),
  FOREIGN KEY (tenant_id, period_id) REFERENCES esg_period (tenant_id, id)
);
SELECT app_enable_tenant_rls('esg_target');

-- One data point to collect: a metric, for an org unit, in a period, from one person.
CREATE TABLE esg_value (
  tenant_id    uuid NOT NULL REFERENCES tenant (id),
  id           uuid NOT NULL,
  period_id    uuid NOT NULL,
  metric_id    uuid NOT NULL,
  org_unit_id  uuid NOT NULL,
  owner_id     uuid NOT NULL,
  value        numeric,
  method       text,
  evidence_ids uuid[] NOT NULL DEFAULT '{}',
  comment      text,
  status       text NOT NULL DEFAULT 'requested' CHECK (status IN ('requested', 'submitted', 'approved', 'rejected')),
  submitted_by uuid,
  submitted_at timestamptz,
  reviewed_by  uuid,
  reviewed_at  timestamptz,
  review_comment text,
  restatements int NOT NULL DEFAULT 0,
  version      int NOT NULL DEFAULT 1,
  created_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, period_id, metric_id, org_unit_id),
  FOREIGN KEY (tenant_id, period_id) REFERENCES esg_period (tenant_id, id),
  FOREIGN KEY (tenant_id, metric_id) REFERENCES esg_metric (tenant_id, id),
  FOREIGN KEY (tenant_id, org_unit_id) REFERENCES org_unit (tenant_id, id),
  FOREIGN KEY (tenant_id, owner_id) REFERENCES app_user (tenant_id, id)
);
CREATE INDEX esg_value_owner ON esg_value (tenant_id, owner_id, status);
SELECT app_enable_tenant_rls('esg_value');

-- Every submitted, approved or restated value, kept for assurance.
CREATE TABLE esg_value_history (
  tenant_id  uuid NOT NULL REFERENCES tenant (id),
  id         uuid NOT NULL,
  value_id   uuid NOT NULL,
  event      text NOT NULL CHECK (event IN ('submitted', 'approved', 'rejected', 'restated')),
  value      numeric,
  evidence_ids uuid[] NOT NULL DEFAULT '{}',
  actor_id   uuid NOT NULL,
  comment    text,
  at         timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, value_id) REFERENCES esg_value (tenant_id, id)
);
CREATE INDEX esg_value_history_value ON esg_value_history (tenant_id, value_id, at);
CREATE TRIGGER esg_value_history_append_only BEFORE UPDATE OR DELETE ON esg_value_history FOR EACH ROW EXECUTE FUNCTION app_forbid_change();
SELECT app_enable_tenant_rls('esg_value_history');

-- Climate attributes of a register risk (TCFD-style physical and transition types).
CREATE TABLE risk_climate (
  tenant_id     uuid NOT NULL REFERENCES tenant (id),
  risk_id       uuid NOT NULL,
  climate_type  text NOT NULL CHECK (climate_type IN ('physical_acute', 'physical_chronic', 'transition_policy', 'transition_technology', 'transition_market', 'transition_reputation')),
  time_horizon  text NOT NULL CHECK (time_horizon IN ('short', 'medium', 'long')),
  scenario      text,
  financial_impact numeric(18, 2),
  currency      text NOT NULL DEFAULT 'INR' CHECK (currency ~ '^[A-Z]{3}$'),
  updated_by    uuid NOT NULL,
  updated_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, risk_id),
  FOREIGN KEY (tenant_id, risk_id) REFERENCES risk (tenant_id, id)
);
SELECT app_enable_tenant_rls('risk_climate');

-- =========================================================================================
-- MOB-01 Devices, push and sync; MOB-02 offline attestations
-- =========================================================================================
CREATE TABLE mobile_device (
  tenant_id     uuid NOT NULL REFERENCES tenant (id),
  id            uuid NOT NULL,
  user_id       uuid NOT NULL,
  platform      text NOT NULL CHECK (platform IN ('ios', 'android')),
  push_token_enc text,
  push_token_hash text,
  app_version   text NOT NULL,
  os_version    text,
  label         text,
  push_enabled  boolean NOT NULL DEFAULT true,
  status        text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'revoked', 'token_invalid')),
  sync_generation bigint NOT NULL DEFAULT 0,
  last_sync_at  timestamptz,
  last_seen_at  timestamptz NOT NULL DEFAULT now(),
  revoked_at    timestamptz,
  revoked_reason text,
  created_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, user_id) REFERENCES app_user (tenant_id, id)
);
CREATE UNIQUE INDEX mobile_device_token ON mobile_device (tenant_id, push_token_hash) WHERE status = 'active' AND push_token_hash IS NOT NULL;
CREATE INDEX mobile_device_user ON mobile_device (tenant_id, user_id) WHERE status = 'active';
SELECT app_enable_tenant_rls('mobile_device');

-- What each device was last sent, so the next sync returns only changes and removals.
CREATE TABLE mobile_sync_item (
  tenant_id uuid NOT NULL REFERENCES tenant (id),
  device_id uuid NOT NULL,
  item_key  text NOT NULL,
  digest    text NOT NULL,
  PRIMARY KEY (tenant_id, device_id, item_key),
  FOREIGN KEY (tenant_id, device_id) REFERENCES mobile_device (tenant_id, id)
);
SELECT app_enable_tenant_rls('mobile_sync_item');

-- One row per answer a device sent, so a retried upload returns the same result.
CREATE TABLE mobile_offline_action (
  tenant_id  uuid NOT NULL REFERENCES tenant (id),
  device_id  uuid NOT NULL,
  client_id  text NOT NULL,
  kind       text NOT NULL CHECK (kind IN ('attestation')),
  outcome    text NOT NULL,
  detail     jsonb NOT NULL,
  received_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, device_id, client_id),
  FOREIGN KEY (tenant_id, device_id) REFERENCES mobile_device (tenant_id, id)
);
SELECT app_enable_tenant_rls('mobile_offline_action');

ALTER TABLE notification_preference ADD COLUMN push text CHECK (push IN ('on', 'off'));
ALTER TABLE notification_delivery DROP CONSTRAINT notification_delivery_channel_check;
ALTER TABLE notification_delivery ADD CONSTRAINT notification_delivery_channel_check CHECK (channel IN ('email', 'chat', 'digest', 'push'));

ALTER TABLE policy_attestation
  ADD COLUMN channel text NOT NULL DEFAULT 'web' CHECK (channel IN ('web', 'mobile', 'mobile_offline')),
  ADD COLUMN device_id uuid,
  ADD COLUMN device_answered_at timestamptz,
  ADD COLUMN late_sync boolean NOT NULL DEFAULT false;


-- =========================================================================================
-- Shared
-- =========================================================================================
INSERT INTO permission (id, object_code, activity, description) VALUES
  ('01900000-0000-7000-8000-000000000d01', 'TENANT_KEY', 'CHANGE', 'Register, verify and activate encryption keys'),
  ('01900000-0000-7000-8000-000000000d02', 'TENANT_KEY', 'DISPLAY', 'Display encryption keys and their state'),
  ('01900000-0000-7000-8000-000000000d03', 'PROJECT', 'CHANGE', 'Manage programs, projects and project risks'),
  ('01900000-0000-7000-8000-000000000d04', 'PROJECT', 'ESCALATE', 'Decide escalations of project risks to the enterprise register'),
  ('01900000-0000-7000-8000-000000000d05', 'PROJECT', 'DISPLAY', 'Display programs, projects and project risks'),
  ('01900000-0000-7000-8000-000000000d06', 'ESG', 'CONFIGURE', 'Manage ESG metrics, periods and targets'),
  ('01900000-0000-7000-8000-000000000d07', 'ESG', 'COLLECT', 'Request ESG data from people'),
  ('01900000-0000-7000-8000-000000000d08', 'ESG', 'APPROVE', 'Review and approve ESG data'),
  ('01900000-0000-7000-8000-000000000d09', 'ESG', 'DISPLAY', 'Display ESG data and reports'),
  ('01900000-0000-7000-8000-000000000d0a', 'DEVICE', 'MANAGE', 'See and revoke the mobile devices of the tenant''s users');

DO $$
DECLARE t uuid;
BEGIN
  FOR t IN SELECT id FROM tenant LOOP
    PERFORM set_config('app.tenant_id', t::text, true);
    INSERT INTO number_range (tenant_id, object_type, prefix) VALUES
      (t, 'PROGRAM', 'PGM-'), (t, 'PROJECT', 'PRJ-'), (t, 'PROJECT_RISK', 'PR-'), (t, 'PROJECT_ESCALATION', 'ESC-'), (t, 'CONFIG_PROMOTION', 'CP-')
    ON CONFLICT DO NOTHING;
    -- Existing kms_key_arn values become platform-managed active keys.
    INSERT INTO tenant_key (tenant_id, id, key_arn, managed_by, status, activated_at)
    SELECT id, gen_random_uuid(), kms_key_arn, 'platform', 'active', now() FROM tenant
     WHERE id = t AND kms_key_arn ~ '^arn:aws:kms:ap-south-[12]:[0-9]{12}:key/[A-Za-z0-9-]+$'
    ON CONFLICT DO NOTHING;
  END LOOP;
  PERFORM set_config('app.tenant_id', '', true);
END $$;
