-- B5 completion: notification delivery (email, Teams, Slack, digests), approval delegation,
-- leaver handover, KRI appetite limits, scheduled profile activation, sign-in events,
-- scheduled PDF exports, tenant time zone and fiscal year, tenant lifecycle, DPDP erasure.

-- ---------- tenant settings ----------
ALTER TABLE tenant
  ADD COLUMN time_zone text NOT NULL DEFAULT 'Asia/Kolkata',
  ADD COLUMN fiscal_year_start_month int NOT NULL DEFAULT 4 CHECK (fiscal_year_start_month BETWEEN 1 AND 12),
  ADD COLUMN status_reason text,
  ADD COLUMN status_changed_at timestamptz;
-- Existing tenants keep calendar periods (their reports were produced that way); new ones default to April.
UPDATE tenant SET fiscal_year_start_month = 1;

CREATE FUNCTION app_valid_time_zone(tz text) RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT EXISTS (SELECT 1 FROM pg_timezone_names WHERE name = tz)
$$;
ALTER TABLE tenant ADD CONSTRAINT tenant_time_zone_valid CHECK (app_valid_time_zone(time_zone));

-- ---------- notification delivery ----------
ALTER TABLE app_user ADD COLUMN last_sign_in_at timestamptz, ADD COLUMN erased_at timestamptz;

CREATE TABLE notification_preference (
  tenant_id     uuid NOT NULL REFERENCES tenant (id),
  user_id       uuid NOT NULL,
  template_code text NOT NULL,                        -- a template, '<prefix>.*' or '*'
  email         text NOT NULL CHECK (email IN ('immediate', 'digest', 'off')),
  PRIMARY KEY (tenant_id, user_id, template_code),
  FOREIGN KEY (tenant_id, user_id) REFERENCES app_user (tenant_id, id)
);
SELECT app_enable_tenant_rls('notification_preference');

-- Team channels (Teams or Slack incoming webhooks) that receive selected notifications.
CREATE TABLE chat_channel (
  tenant_id  uuid NOT NULL REFERENCES tenant (id),
  id         uuid NOT NULL,
  kind       text NOT NULL CHECK (kind IN ('teams', 'slack')),
  name       text NOT NULL,
  url_enc    text NOT NULL,                           -- the webhook URL is a credential: encrypted
  templates  text[] NOT NULL,
  active     boolean NOT NULL DEFAULT true,
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id)
);
SELECT app_enable_tenant_rls('chat_channel');

CREATE TABLE notification_delivery (
  tenant_id       uuid NOT NULL REFERENCES tenant (id),
  id              uuid NOT NULL,
  channel         text NOT NULL CHECK (channel IN ('email', 'chat', 'digest')),
  notification_id uuid,                               -- email: the notification sent
  user_id         uuid,                               -- email and digest recipient
  chat_channel_id uuid,
  template_code   text NOT NULL,
  payload         jsonb NOT NULL DEFAULT '{}',
  status          text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'sent', 'failed', 'skipped')),
  attempts        int NOT NULL DEFAULT 0,
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  last_error      text,
  sent_at         timestamptz,
  created_at      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, user_id) REFERENCES app_user (tenant_id, id),
  FOREIGN KEY (tenant_id, chat_channel_id) REFERENCES chat_channel (tenant_id, id)
);
CREATE INDEX notification_delivery_due ON notification_delivery (tenant_id, next_attempt_at) WHERE status = 'pending';
SELECT app_enable_tenant_rls('notification_delivery');

CREATE TABLE notification_digest (
  tenant_id    uuid NOT NULL REFERENCES tenant (id),
  user_id      uuid NOT NULL,
  last_sent_at timestamptz NOT NULL,
  PRIMARY KEY (tenant_id, user_id),
  FOREIGN KEY (tenant_id, user_id) REFERENCES app_user (tenant_id, id)
);
SELECT app_enable_tenant_rls('notification_digest');

-- ---------- approval delegation ----------
CREATE TABLE approval_delegation (
  tenant_id    uuid NOT NULL REFERENCES tenant (id),
  id           uuid NOT NULL,
  delegator_id uuid NOT NULL,
  delegate_id  uuid NOT NULL,
  role_id      uuid,                                  -- null: every approver role the delegator holds
  valid_from   timestamptz NOT NULL,
  valid_to     timestamptz NOT NULL,
  reason       text NOT NULL,
  created_by   uuid NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  revoked_at   timestamptz,
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, delegator_id) REFERENCES app_user (tenant_id, id),
  FOREIGN KEY (tenant_id, delegate_id) REFERENCES app_user (tenant_id, id),
  FOREIGN KEY (tenant_id, role_id) REFERENCES role (tenant_id, id),
  CHECK (delegator_id <> delegate_id),
  CHECK (valid_to > valid_from),
  CHECK (valid_to <= valid_from + interval '180 days')
);
CREATE INDEX approval_delegation_active ON approval_delegation (tenant_id, delegate_id) WHERE revoked_at IS NULL;
SELECT app_enable_tenant_rls('approval_delegation');
ALTER TABLE approval_step ADD COLUMN on_behalf_of uuid;

-- ---------- KRI limits inside risk appetite ----------
CREATE TABLE appetite_kri_limit (
  tenant_id    uuid NOT NULL REFERENCES tenant (id),
  appetite_id  uuid NOT NULL,
  indicator_id uuid NOT NULL,
  limit_value  numeric NOT NULL,
  PRIMARY KEY (tenant_id, appetite_id, indicator_id),
  FOREIGN KEY (tenant_id, appetite_id) REFERENCES risk_appetite (tenant_id, id),
  FOREIGN KEY (tenant_id, indicator_id) REFERENCES indicator (tenant_id, id)
);
SELECT app_enable_tenant_rls('appetite_kri_limit');
ALTER TABLE appetite_breach ALTER COLUMN risk_id DROP NOT NULL,
  ADD COLUMN indicator_id uuid, ADD COLUMN value numeric,
  ADD CONSTRAINT appetite_breach_indicator_fk FOREIGN KEY (tenant_id, indicator_id) REFERENCES indicator (tenant_id, id),
  ADD CONSTRAINT appetite_breach_subject CHECK ((risk_id IS NULL) <> (indicator_id IS NULL));
ALTER TABLE appetite_breach ALTER COLUMN score DROP NOT NULL, ALTER COLUMN band_code DROP NOT NULL;
CREATE UNIQUE INDEX appetite_breach_open_kri ON appetite_breach (tenant_id, indicator_id) WHERE status = 'open' AND indicator_id IS NOT NULL;

-- ---------- scoring profiles: scheduled activation ----------
ALTER TABLE scoring_profile DROP CONSTRAINT scoring_profile_status_check,
  ADD CONSTRAINT scoring_profile_status_check CHECK (status IN ('draft', 'scheduled', 'active', 'retired'));
CREATE UNIQUE INDEX scoring_profile_one_scheduled ON scoring_profile (tenant_id) WHERE status = 'scheduled';

-- ---------- sign-in events ----------
CREATE TABLE user_session (
  tenant_id  uuid NOT NULL REFERENCES tenant (id),
  user_id    uuid NOT NULL,
  token_hash text NOT NULL,                           -- SHA-256 of the token; the token is never stored
  first_seen timestamptz NOT NULL DEFAULT now(),
  ip         text,
  user_agent text,
  PRIMARY KEY (tenant_id, user_id, token_hash),
  FOREIGN KEY (tenant_id, user_id) REFERENCES app_user (tenant_id, id)
);
SELECT app_enable_tenant_rls('user_session');

-- ---------- scheduled PDF exports ----------
ALTER TABLE export_schedule ADD COLUMN format text NOT NULL DEFAULT 'xlsx' CHECK (format IN ('xlsx', 'pdf'));

-- ---------- tenant lifecycle ----------
CREATE TABLE tenant_export (
  tenant_id    uuid NOT NULL REFERENCES tenant (id),
  id           uuid NOT NULL,
  status       text NOT NULL DEFAULT 'ready' CHECK (status IN ('ready', 'expired')),
  storage_key  text NOT NULL,
  sha256       text NOT NULL,
  size_bytes   bigint NOT NULL,
  tables       int NOT NULL,
  rows         bigint NOT NULL,
  requested_by uuid,
  created_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id)
);
SELECT app_enable_tenant_rls('tenant_export');

-- Append-only tables may lose rows only in a tenant purge, run through app_purge_tenant.
CREATE OR REPLACE FUNCTION app_forbid_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' AND current_setting('app.tenant_purge', true) = OLD.tenant_id::text THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'table % is append-only', TG_TABLE_NAME USING ERRCODE = 'insufficient_privilege';
END $$;
CREATE OR REPLACE FUNCTION app_security_event_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' AND (current_setting('app.tenant_purge', true) = OLD.tenant_id::text
      OR (current_setting('app.retention_purge', true) = 'on' AND OLD.occurred_at < now() - interval '180 days')) THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'table % is append-only', TG_TABLE_NAME USING ERRCODE = 'insufficient_privilege';
END $$;
CREATE OR REPLACE FUNCTION app_snapshot_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF current_setting('app.tenant_purge', true) = OLD.tenant_id::text THEN RETURN OLD; END IF;
    RAISE EXCEPTION 'report snapshots cannot be deleted' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NEW.data IS DISTINCT FROM OLD.data OR NEW.content_sha256 IS DISTINCT FROM OLD.content_sha256 THEN
    RAISE EXCEPTION 'report snapshot data is frozen' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF OLD.status <> 'draft' AND NEW.commentary IS DISTINCT FROM OLD.commentary THEN
    RAISE EXCEPTION 'commentary is locked once the pack leaves draft' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER report_snapshot_guard ON report_snapshot;
CREATE TRIGGER report_snapshot_guard BEFORE UPDATE OR DELETE ON report_snapshot FOR EACH ROW EXECUTE FUNCTION app_snapshot_guard();

--
-- Deletes every row of a closed tenant, 30 days or more after closure, then the tenant itself.
-- The caller must repeat the tenant code as confirmation. Foreign keys are satisfied by deleting in
-- passes: a table whose rows are still referenced is retried in the next pass.
--
CREATE FUNCTION app_purge_tenant(target uuid, confirm_code text) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  t record; tbl text; remaining text[]; next_round text[]; pass int := 0; n bigint; total bigint := 0;
BEGIN
  SELECT * INTO t FROM tenant WHERE id = target FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'tenant not found'; END IF;
  IF t.code <> confirm_code THEN RAISE EXCEPTION 'confirmation code does not match'; END IF;
  IF t.status <> 'closed' OR t.status_changed_at > now() - interval '30 days' THEN
    RAISE EXCEPTION 'a tenant can be purged only 30 days after it was closed';
  END IF;
  PERFORM set_config('app.tenant_id', target::text, true);
  PERFORM set_config('app.tenant_purge', target::text, true);
  SELECT array_agg(c.table_name::text) INTO remaining FROM information_schema.columns c
    JOIN information_schema.tables x ON x.table_schema = c.table_schema AND x.table_name = c.table_name AND x.table_type = 'BASE TABLE'
   WHERE c.table_schema = 'public' AND c.column_name = 'tenant_id';
  WHILE array_length(remaining, 1) > 0 LOOP
    pass := pass + 1;
    IF pass > 50 THEN RAISE EXCEPTION 'purge did not converge; left: %', remaining; END IF;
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
  UPDATE tenant SET status = 'closed', status_reason = 'purged', status_changed_at = now() WHERE id = target;
  RETURN jsonb_build_object('tenant', t.code, 'rowsDeleted', total, 'passes', pass);
END $$;
REVOKE ALL ON FUNCTION app_purge_tenant(uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app_purge_tenant(uuid, text) TO erm_app;

INSERT INTO permission (id, object_code, activity, description) VALUES
  ('01900000-0000-7000-8000-000000000501', 'IAM_USER', 'HANDOVER', 'Hand a person''s work to someone else'),
  ('01900000-0000-7000-8000-000000000502', 'IAM_USER', 'ERASE', 'Erase a former user''s personal data'),
  ('01900000-0000-7000-8000-000000000503', 'TENANT', 'EXPORT', 'Export all of the organisation''s data'),
  ('01900000-0000-7000-8000-000000000504', 'TENANT', 'CHANGE', 'Change organisation settings (time zone, fiscal year)'),
  ('01900000-0000-7000-8000-000000000505', 'DELEGATION', 'CHANGE', 'Set approval delegations for other people');
