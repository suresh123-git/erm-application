-- Production safety: single-run scheduled jobs, shared rate limits, tenant limits, ops functions.

-- One row per job per scheduled slot. The primary key makes a slot run once however many servers fire it.
-- Platform table (no tenant_id): jobs loop over tenants themselves.
CREATE TABLE job_run (
  name         text NOT NULL,
  slot         timestamptz NOT NULL,
  instance     text NOT NULL,
  status       text NOT NULL DEFAULT 'running' CHECK (status IN ('running', 'succeeded', 'failed', 'abandoned')),
  started_at   timestamptz NOT NULL DEFAULT now(),
  heartbeat_at timestamptz NOT NULL DEFAULT now(),
  finished_at  timestamptz,
  result       jsonb,
  error        text,
  PRIMARY KEY (name, slot)
);
CREATE INDEX job_run_running ON job_run (name) WHERE status = 'running';
GRANT SELECT, INSERT, UPDATE, DELETE ON job_run TO erm_app;

-- Fixed-window request counters shared by every API server. UNLOGGED: counters may be lost on a
-- crash, which only resets a minute of limits, and writes skip the WAL.
CREATE UNLOGGED TABLE rate_bucket (
  bucket       text NOT NULL,
  window_start timestamptz NOT NULL,
  hits         int NOT NULL DEFAULT 0,
  PRIMARY KEY (bucket, window_start)
);
GRANT SELECT, INSERT, UPDATE, DELETE ON rate_bucket TO erm_app;

-- Per-tenant overrides of platform limits, e.g. {"requestsPerMinute": 12000, "storageBytes": 107374182400}.
ALTER TABLE tenant ADD COLUMN limits jsonb NOT NULL DEFAULT '{}';

-- Storage used by a tenant's evidence (all versions, files not yet purged).
CREATE FUNCTION app_tenant_storage_bytes() RETURNS bigint LANGUAGE sql STABLE SECURITY INVOKER AS $$
  SELECT coalesce(sum(v.size_bytes), 0)::bigint FROM document_version v JOIN document d ON d.tenant_id = v.tenant_id AND d.id = v.document_id
   WHERE d.status = 'active'
$$;

-- Outbox events not yet fanned out, across all tenants, for the metrics endpoint. Counts only.
CREATE FUNCTION app_outbox_backlog() RETURNS TABLE (pending bigint, oldest_seconds double precision)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT count(*), coalesce(extract(epoch FROM now() - min(occurred_at)), 0) FROM event_outbox WHERE NOT fanned_out
$$;
REVOKE ALL ON FUNCTION app_outbox_backlog() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app_outbox_backlog() TO erm_app;

CREATE FUNCTION app_webhook_backlog() RETURNS TABLE (pending bigint, dead bigint)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT count(*) FILTER (WHERE status = 'pending'), count(*) FILTER (WHERE status = 'dead') FROM webhook_delivery
$$;
REVOKE ALL ON FUNCTION app_webhook_backlog() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app_webhook_backlog() TO erm_app;

-- Readiness checks compare the applied schema with the one the code expects.
GRANT SELECT ON schema_migrations TO erm_app;
