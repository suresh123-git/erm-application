-- Idempotency keys: a retried POST with the same key returns the first response.

CREATE TABLE idempotency_key (
  tenant_id     uuid NOT NULL REFERENCES tenant (id),
  user_id       uuid NOT NULL,
  key           text NOT NULL CHECK (length(key) BETWEEN 8 AND 200),
  request_hash  text NOT NULL,
  status_code   int,
  response_body jsonb,
  created_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, user_id, key)
);
SELECT app_enable_tenant_rls('idempotency_key');
