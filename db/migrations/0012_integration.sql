-- B5: event outbox, signed webhooks, connectors, spreadsheet import, security-event retention.

-- Business events are written in the same transaction as the change (transactional outbox).
-- Events are thin: ids, type and changed field names. Consumers read details through the API.
CREATE TABLE event_outbox (
  tenant_id   uuid NOT NULL REFERENCES tenant (id),
  id          uuid NOT NULL,
  seq         bigint GENERATED ALWAYS AS IDENTITY,
  event_type  text NOT NULL,
  object_type text NOT NULL,
  object_id   uuid NOT NULL,
  payload     jsonb NOT NULL,
  occurred_at timestamptz NOT NULL DEFAULT now(),
  fanned_out  boolean NOT NULL DEFAULT false,
  PRIMARY KEY (tenant_id, id)
);
CREATE UNIQUE INDEX event_outbox_seq ON event_outbox (tenant_id, seq);
CREATE INDEX event_outbox_pending ON event_outbox (tenant_id, seq) WHERE NOT fanned_out;
SELECT app_enable_tenant_rls('event_outbox');
REVOKE DELETE, TRUNCATE ON event_outbox FROM erm_app;

CREATE TABLE webhook_subscription (
  tenant_id        uuid NOT NULL REFERENCES tenant (id),
  id               uuid NOT NULL,
  url              text NOT NULL CHECK (url ~ '^https?://'),
  description      text,
  event_types      text[] NOT NULL,          -- exact types or '<object>.*' or '*'
  secret_enc       text NOT NULL,            -- AES-256-GCM, key outside the database
  active           boolean NOT NULL DEFAULT true,
  consecutive_dead int NOT NULL DEFAULT 0,
  disabled_reason  text,
  created_by       uuid NOT NULL,
  created_at       timestamptz NOT NULL DEFAULT now(),
  version          int NOT NULL DEFAULT 1,
  PRIMARY KEY (tenant_id, id)
);
SELECT app_enable_tenant_rls('webhook_subscription');

CREATE TABLE webhook_delivery (
  tenant_id       uuid NOT NULL REFERENCES tenant (id),
  id              uuid NOT NULL,
  subscription_id uuid NOT NULL,
  event_id        uuid NOT NULL,
  status          text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'delivered', 'dead')),
  attempts        int NOT NULL DEFAULT 0,
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  last_status     int,
  last_error      text,
  delivered_at    timestamptz,
  created_at      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, subscription_id, event_id),
  FOREIGN KEY (tenant_id, subscription_id) REFERENCES webhook_subscription (tenant_id, id),
  FOREIGN KEY (tenant_id, event_id) REFERENCES event_outbox (tenant_id, id)
);
CREATE INDEX webhook_delivery_due ON webhook_delivery (tenant_id, next_attempt_at) WHERE status = 'pending';
SELECT app_enable_tenant_rls('webhook_delivery');

-- Outbound connectors (Jira first). Each keeps its own cursor over the outbox.
CREATE TABLE connector (
  tenant_id   uuid NOT NULL REFERENCES tenant (id),
  id          uuid NOT NULL,
  kind        text NOT NULL CHECK (kind IN ('jira')),
  name        text NOT NULL,
  settings    jsonb NOT NULL,
  secret_enc  text NOT NULL,
  active      boolean NOT NULL DEFAULT true,
  last_seq    bigint NOT NULL DEFAULT 0,
  last_error  text,
  last_run_at timestamptz,
  created_by  uuid NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id)
);
SELECT app_enable_tenant_rls('connector');

CREATE TABLE external_link (
  tenant_id    uuid NOT NULL REFERENCES tenant (id),
  connector_id uuid NOT NULL,
  object_type  text NOT NULL,
  object_id    uuid NOT NULL,
  external_key text NOT NULL,
  url          text,
  created_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, connector_id, object_type, object_id),
  FOREIGN KEY (tenant_id, connector_id) REFERENCES connector (tenant_id, id)
);
SELECT app_enable_tenant_rls('external_link');

-- ---------- spreadsheet import ----------
CREATE TABLE import_template (
  tenant_id  uuid NOT NULL REFERENCES tenant (id),
  id         uuid NOT NULL,
  name       text NOT NULL,
  target     text NOT NULL CHECK (target IN ('risk', 'control')),
  mapping    jsonb NOT NULL,                 -- { "<source column>": "<target field>" }
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, name)
);
SELECT app_enable_tenant_rls('import_template');

CREATE TABLE import_job (
  tenant_id       uuid NOT NULL REFERENCES tenant (id),
  id              uuid NOT NULL,
  target          text NOT NULL CHECK (target IN ('risk', 'control')),
  template_id     uuid,
  file_name       text NOT NULL,
  file_sha256     text NOT NULL,
  status          text NOT NULL DEFAULT 'validated' CHECK (status IN ('validated', 'loaded')),
  source_rows     int NOT NULL,
  valid_rows      int NOT NULL,
  duplicate_rows  int NOT NULL,
  error_rows      int NOT NULL,
  loaded_rows     int NOT NULL DEFAULT 0,
  created_by      uuid NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  loaded_by       uuid,
  loaded_at       timestamptz,
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, template_id) REFERENCES import_template (tenant_id, id)
);
SELECT app_enable_tenant_rls('import_job');

CREATE TABLE import_row (
  tenant_id   uuid NOT NULL REFERENCES tenant (id),
  job_id      uuid NOT NULL,
  row_no      int NOT NULL,
  status      text NOT NULL CHECK (status IN ('valid', 'duplicate', 'error', 'loaded', 'skipped')),
  data        jsonb NOT NULL,
  errors      text[] NOT NULL DEFAULT '{}',
  duplicate_of text,
  object_id   uuid,
  PRIMARY KEY (tenant_id, job_id, row_no),
  FOREIGN KEY (tenant_id, job_id) REFERENCES import_job (tenant_id, id)
);
SELECT app_enable_tenant_rls('import_row');

-- ---------- security-event retention ----------
-- CERT-In requires ICT logs for 180 days; the purge never goes below that (enforced in code too).
-- Deletes of security events happen only through this function, run by the retention job.
CREATE FUNCTION app_security_event_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' AND current_setting('app.retention_purge', true) = 'on' AND OLD.occurred_at < now() - interval '180 days' THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'table % is append-only', TG_TABLE_NAME USING ERRCODE = 'insufficient_privilege';
END $$;
DROP TRIGGER security_event_append_only ON security_event;
CREATE TRIGGER security_event_append_only BEFORE UPDATE OR DELETE ON security_event FOR EACH ROW EXECUTE FUNCTION app_security_event_guard();

CREATE FUNCTION app_purge_security_events(keep_days int) RETURNS bigint LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE n bigint;
BEGIN
  IF keep_days < 180 THEN RAISE EXCEPTION 'security events must be kept at least 180 days'; END IF;
  IF app_current_tenant() IS NULL THEN RAISE EXCEPTION 'no tenant bound'; END IF;
  PERFORM set_config('app.retention_purge', 'on', true);
  DELETE FROM security_event WHERE tenant_id = app_current_tenant() AND occurred_at < now() - make_interval(days => keep_days);
  GET DIAGNOSTICS n = ROW_COUNT;
  PERFORM set_config('app.retention_purge', 'off', true);
  RETURN n;
END $$;
REVOKE ALL ON FUNCTION app_purge_security_events(int) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app_purge_security_events(int) TO erm_app;

INSERT INTO permission (id, object_code, activity, description) VALUES
  ('01900000-0000-7000-8000-000000000401', 'INTEGRATION', 'CHANGE',  'Manage webhooks and connectors'),
  ('01900000-0000-7000-8000-000000000402', 'INTEGRATION', 'DISPLAY', 'Display webhooks, connectors and deliveries'),
  ('01900000-0000-7000-8000-000000000403', 'IMPORT',      'RUN',     'Validate and load spreadsheet imports'),
  ('01900000-0000-7000-8000-000000000404', 'IMPORT',      'DISPLAY', 'Display imports and reconciliation');
