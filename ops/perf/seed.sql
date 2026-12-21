-- Performance data set for one tenant: 10,000 risks over 20 units, 1,000,000 score-ledger rows,
-- 3,000 issues, 1,000 KRIs with 12 monthly values, 300 incidents with losses.
-- Run as the database owner with -v tenant=<uuid> -v owner=<user uuid> -v root=<root org uuid>.
-- Bypasses the API on purpose (speed); the change log is not populated for these rows.
\set ON_ERROR_STOP on
BEGIN;
SELECT set_config('app.tenant_id', :'tenant', true);

INSERT INTO org_unit (tenant_id, id, parent_id, code, name, type, path)
SELECT :'tenant', gen_random_uuid(), :'root', 'PERF' || lpad(g::text, 2, '0'), 'Perf unit ' || g, 'business_unit', ''
  FROM generate_series(1, 20) g;
UPDATE org_unit SET path = (SELECT path FROM org_unit WHERE id = :'root') || id || '/' WHERE tenant_id = :'tenant' AND code LIKE 'PERF%';

CREATE TEMP TABLE units AS SELECT id, row_number() OVER (ORDER BY code) AS n FROM org_unit WHERE tenant_id = :'tenant' AND code LIKE 'PERF%';
CREATE TEMP TABLE cats AS SELECT id, row_number() OVER (ORDER BY code) AS n FROM risk_category WHERE tenant_id = :'tenant';
SELECT count(*) AS cat_count FROM cats \gset

INSERT INTO risk (tenant_id, id, risk_no, title, org_unit_id, category_id, owner_id, status)
SELECT :'tenant', gen_random_uuid(), 'P-' || lpad(g::text, 6, '0'), 'Performance risk ' || g || ' ' || md5(g::text),
       (SELECT id FROM units WHERE n = 1 + g % 20), (SELECT id FROM cats WHERE n = 1 + g % :cat_count), :'owner',
       CASE WHEN g % 50 = 0 THEN 'draft' ELSE 'active' END
  FROM generate_series(1, 10000) g;

CREATE TEMP TABLE r AS SELECT id, row_number() OVER (ORDER BY risk_no) AS n FROM risk WHERE tenant_id = :'tenant' AND risk_no LIKE 'P-%';
SELECT id AS profile FROM scoring_profile WHERE tenant_id = :'tenant' AND status = 'active' \gset

-- Two approved assessments per risk (inherent, residual) with likelihood and impact.
INSERT INTO assessment (tenant_id, id, risk_id, profile_id, kind, assessor_id, status)
SELECT :'tenant', gen_random_uuid(), r.id, :'profile', k, :'owner', 'approved' FROM r CROSS JOIN (VALUES ('inherent'), ('residual')) v(k);
INSERT INTO assessment_score (tenant_id, assessment_id, dimension, level)
SELECT :'tenant', a.id, d, 1 + (abs(hashtext(a.id::text || d)) % 5) FROM assessment a CROSS JOIN (VALUES ('likelihood'), ('impact')) v(d)
 WHERE a.tenant_id = :'tenant' AND a.risk_id IN (SELECT id FROM r);

-- 1,000,000 ledger rows: 50 postings per score type per risk over four years.
INSERT INTO risk_score_ledger (tenant_id, id, risk_id, assessment_id, profile_id, score_type, score, band_code, posted_at)
SELECT :'tenant', gen_random_uuid(), a.risk_id, a.id, :'profile', a.kind, s.score,
       CASE WHEN s.score >= 17 THEN 'CRITICAL' WHEN s.score >= 10 THEN 'HIGH' WHEN s.score >= 5 THEN 'MEDIUM' ELSE 'LOW' END,
       now() - make_interval(days => (50 - p) * 30)
  FROM assessment a
  JOIN LATERAL (SELECT max(level) FILTER (WHERE dimension = 'likelihood') * max(level) FILTER (WHERE dimension = 'impact') AS score FROM assessment_score x WHERE x.tenant_id = a.tenant_id AND x.assessment_id = a.id) s ON true
  CROSS JOIN generate_series(1, 50) p
 WHERE a.tenant_id = :'tenant' AND a.risk_id IN (SELECT id FROM r);

INSERT INTO issue (tenant_id, id, issue_no, source_type, title, severity, org_unit_id, owner_id, due_date, status, created_at)
SELECT :'tenant', gen_random_uuid(), 'PI-' || lpad(g::text, 6, '0'), 'self_identified', 'Performance issue ' || g,
       (ARRAY['low', 'medium', 'high', 'critical'])[1 + g % 4], (SELECT id FROM units WHERE n = 1 + g % 20), :'owner',
       current_date + (g % 120) - 60, (ARRAY['open', 'in_progress', 'closed'])[1 + g % 3], now() - make_interval(days => g % 400)
  FROM generate_series(1, 3000) g;

INSERT INTO indicator (tenant_id, id, code, kind, name, risk_id, org_unit_id, unit, frequency, direction, amber, red, owner_id)
SELECT :'tenant', gen_random_uuid(), 'PKRI_' || g, 'KRI', 'Perf KRI ' || g, (SELECT id FROM r WHERE n = g), (SELECT id FROM units WHERE n = 1 + g % 20), 'count', 'monthly', 'higher_is_worse', 5, 10, :'owner'
  FROM generate_series(1, 1000) g;
INSERT INTO indicator_value (tenant_id, indicator_id, period_end, value, status, source)
SELECT :'tenant', i.id, (date_trunc('month', now()) - make_interval(months => m) - interval '1 day')::date, v, CASE WHEN v >= 10 THEN 'red' WHEN v >= 5 THEN 'amber' ELSE 'green' END, 'manual'
  FROM indicator i CROSS JOIN generate_series(0, 11) m CROSS JOIN LATERAL (SELECT abs(hashtext(i.id::text || m)) % 14 AS v) x
 WHERE i.tenant_id = :'tenant' AND i.code LIKE 'PKRI_%';

INSERT INTO incident (tenant_id, id, incident_no, title, detected_at, aware_at, reported_by, org_unit_id, severity, status)
SELECT :'tenant', gen_random_uuid(), 'PINC-' || g, 'Perf incident ' || g, now() - make_interval(days => g), now() - make_interval(days => g), :'owner',
       (SELECT id FROM units WHERE n = 1 + g % 20), (ARRAY['low', 'medium', 'high'])[1 + g % 3], CASE WHEN g % 4 = 0 THEN 'investigating' ELSE 'closed' END
  FROM generate_series(1, 300) g;
INSERT INTO loss_entry (tenant_id, id, incident_id, entry_type, amount, currency, booked_on, created_by)
SELECT :'tenant', gen_random_uuid(), i.id, 'gross_loss', 1000 + abs(hashtext(i.id::text)) % 500000, 'INR', i.detected_at::date, :'owner' FROM incident i WHERE i.tenant_id = :'tenant' AND i.incident_no LIKE 'PINC-%';
COMMIT;
ANALYZE;
