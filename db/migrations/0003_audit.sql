-- Change documents (SAP CDHDR/CDPOS pattern) plus a per-tenant hash chain,
-- security events and daily chain anchors. All append-only.

CREATE TABLE change_log (
  tenant_id   uuid NOT NULL REFERENCES tenant (id),
  id          uuid NOT NULL,
  seq         bigint GENERATED ALWAYS AS IDENTITY,
  object_type text NOT NULL,
  object_id   uuid NOT NULL,
  action      text NOT NULL CHECK (action IN ('create', 'update', 'delete', 'transition')),
  actor_id    uuid,
  request_id  text,
  occurred_at timestamptz NOT NULL,
  prev_hash   text NOT NULL,
  hash        text NOT NULL,
  PRIMARY KEY (tenant_id, id)
);
CREATE INDEX change_log_object ON change_log (tenant_id, object_type, object_id, seq);
CREATE UNIQUE INDEX change_log_chain ON change_log (tenant_id, seq);
SELECT app_enable_tenant_rls('change_log');

CREATE TABLE change_log_item (
  tenant_id     uuid NOT NULL REFERENCES tenant (id),
  change_log_id uuid NOT NULL,
  field_name    text NOT NULL,
  old_value     text,
  new_value     text,
  PRIMARY KEY (tenant_id, change_log_id, field_name),
  FOREIGN KEY (tenant_id, change_log_id) REFERENCES change_log (tenant_id, id)
);
SELECT app_enable_tenant_rls('change_log_item');

CREATE TABLE security_event (
  tenant_id   uuid NOT NULL REFERENCES tenant (id),
  id          uuid NOT NULL,
  event_type  text NOT NULL,
  actor_id    uuid,
  request_id  text,
  ip          text,
  user_agent  text,
  detail      jsonb NOT NULL DEFAULT '{}',
  occurred_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id)
);
CREATE INDEX security_event_time ON security_event (tenant_id, occurred_at DESC);
SELECT app_enable_tenant_rls('security_event');

CREATE TABLE ledger_anchor (
  tenant_id       uuid NOT NULL REFERENCES tenant (id),
  anchor_date     date NOT NULL,
  head_seq        bigint NOT NULL,
  chain_head_hash text NOT NULL,
  storage_key     text NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, anchor_date)
);
SELECT app_enable_tenant_rls('ledger_anchor');

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['change_log', 'change_log_item', 'security_event', 'ledger_anchor'] LOOP
    EXECUTE format('REVOKE UPDATE, DELETE, TRUNCATE ON %I FROM erm_app', t);
    EXECUTE format('CREATE TRIGGER %I BEFORE UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION app_forbid_change()', t || '_append_only', t);
  END LOOP;
END $$;
