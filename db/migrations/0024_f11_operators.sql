-- F11: platform operators sign in as themselves (ADR-128).
-- Platform tables, in the shared (directory) database only; no tenant data and no tenant RLS.

-- =========================================================================================
-- Operators: one row per person who may use the operator console.
-- =========================================================================================
CREATE TABLE platform_operator (
  id            uuid PRIMARY KEY,
  -- The identity provider's subject for this person (the token's sub), unique across operators.
  subject       text NOT NULL UNIQUE CHECK (length(subject) BETWEEN 1 AND 255),
  email         text NOT NULL CHECK (length(email) BETWEEN 3 AND 320),
  name          text NOT NULL CHECK (length(name) BETWEEN 1 AND 200),
  -- viewer: read status; operator: day-to-day changes; admin: create, close and purge tenants, manage operators.
  role          text NOT NULL CHECK (role IN ('viewer', 'operator', 'admin')),
  status        text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'disabled')),
  created_by    text NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  disabled_at   timestamptz,
  last_seen_at  timestamptz,
  version       int NOT NULL DEFAULT 1
);
GRANT SELECT, INSERT, UPDATE ON platform_operator TO erm_app;

-- =========================================================================================
-- Operator audit: every platform change and every refused attempt, hash-chained and append-only.
-- =========================================================================================
CREATE TABLE platform_audit (
  seq          bigserial PRIMARY KEY,
  id           uuid NOT NULL UNIQUE,
  at           timestamptz NOT NULL DEFAULT now(),
  -- operator: a signed-in person; platform_key: automation using the shared key.
  actor_kind   text NOT NULL CHECK (actor_kind IN ('operator', 'platform_key')),
  actor_id     uuid REFERENCES platform_operator (id),
  actor_name   text NOT NULL,
  action       text NOT NULL CHECK (length(action) BETWEEN 1 AND 200),
  outcome      text NOT NULL CHECK (outcome IN ('done', 'refused')),
  target_id    text,
  detail       jsonb NOT NULL DEFAULT '{}'::jsonb,
  request_id   text,
  prev_hash    text NOT NULL,
  hash         text NOT NULL UNIQUE,
  CHECK ((actor_kind = 'operator') = (actor_id IS NOT NULL))
);
CREATE TRIGGER platform_audit_append_only BEFORE UPDATE OR DELETE ON platform_audit FOR EACH ROW EXECUTE FUNCTION app_forbid_change_platform();
GRANT SELECT, INSERT ON platform_audit TO erm_app;
GRANT USAGE ON SEQUENCE platform_audit_seq_seq TO erm_app;
