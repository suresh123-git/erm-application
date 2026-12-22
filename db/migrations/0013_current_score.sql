-- Performance: current scores as a maintained table instead of DISTINCT ON over the whole ledger.
-- At 1M ledger rows the old view cost ~0.8 s per dashboard query (docs/performance.md).
-- The ledger stays the source of truth (ADR-009/010); this table is derived from it in the same
-- transaction by trigger, and can be rebuilt from it at any time with app_rebuild_current_scores().
CREATE TABLE risk_score_current (
  tenant_id     uuid NOT NULL REFERENCES tenant (id),
  risk_id       uuid NOT NULL,
  score_type    text NOT NULL,
  ledger_id     uuid NOT NULL,
  assessment_id uuid NOT NULL,
  score         numeric NOT NULL,
  band_code     text NOT NULL,
  exposure      numeric,
  currency      text,
  posted_at     timestamptz NOT NULL,
  PRIMARY KEY (tenant_id, risk_id, score_type),
  FOREIGN KEY (tenant_id, risk_id) REFERENCES risk (tenant_id, id)
);
SELECT app_enable_tenant_rls('risk_score_current');
-- Only the trigger writes it; the API role reads.
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON risk_score_current FROM erm_app;

CREATE FUNCTION app_post_current_score() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  INSERT INTO risk_score_current (tenant_id, risk_id, score_type, ledger_id, assessment_id, score, band_code, exposure, currency, posted_at)
  VALUES (NEW.tenant_id, NEW.risk_id, NEW.score_type, NEW.id, NEW.assessment_id, NEW.score, NEW.band_code, NEW.exposure, NEW.currency, NEW.posted_at)
  ON CONFLICT (tenant_id, risk_id, score_type) DO UPDATE
    SET ledger_id = EXCLUDED.ledger_id, assessment_id = EXCLUDED.assessment_id, score = EXCLUDED.score, band_code = EXCLUDED.band_code,
        exposure = EXCLUDED.exposure, currency = EXCLUDED.currency, posted_at = EXCLUDED.posted_at
    WHERE risk_score_current.posted_at <= EXCLUDED.posted_at;
  RETURN NULL;
END $$;
CREATE TRIGGER risk_score_ledger_current AFTER INSERT ON risk_score_ledger FOR EACH ROW EXECUTE FUNCTION app_post_current_score();

CREATE FUNCTION app_rebuild_current_scores() RETURNS bigint LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE n bigint;
BEGIN
  DELETE FROM risk_score_current WHERE tenant_id = app_current_tenant();
  INSERT INTO risk_score_current (tenant_id, risk_id, score_type, ledger_id, assessment_id, score, band_code, exposure, currency, posted_at)
  SELECT DISTINCT ON (tenant_id, risk_id, score_type) tenant_id, risk_id, score_type, id, assessment_id, score, band_code, exposure, currency, posted_at
    FROM risk_score_ledger WHERE tenant_id = app_current_tenant() ORDER BY tenant_id, risk_id, score_type, posted_at DESC, id DESC;
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END $$;
REVOKE ALL ON FUNCTION app_rebuild_current_scores() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app_rebuild_current_scores() TO erm_app;

-- Backfill tenant by tenant, so it also works for a migration role that is subject to forced RLS.
DO $$
DECLARE t uuid;
BEGIN
  FOR t IN SELECT id FROM tenant LOOP
    PERFORM set_config('app.tenant_id', t::text, true);
    PERFORM app_rebuild_current_scores();
  END LOOP;
  PERFORM set_config('app.tenant_id', '', true);
END $$;

-- Same columns as before plus assessment_id at the end, so dependent views keep working.
CREATE OR REPLACE VIEW v_risk_current_score WITH (security_invoker = true) AS
  SELECT tenant_id, risk_id, score_type, score, band_code, exposure, currency, posted_at, assessment_id FROM risk_score_current;

CREATE INDEX risk_score_current_band ON risk_score_current (tenant_id, score_type, band_code);
CREATE INDEX risk_org_status ON risk (tenant_id, org_unit_id, status);
CREATE INDEX issue_org_status ON issue (tenant_id, org_unit_id, status);
