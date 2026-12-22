-- B4: incidents, loss ledger, regulator clocks, issue remediation and validation,
-- report snapshots and board packs, export schedules, and layered reporting views.

CREATE TABLE incident (
  tenant_id              uuid NOT NULL REFERENCES tenant (id),
  id                     uuid NOT NULL,
  incident_no            text NOT NULL,
  title                  text NOT NULL CHECK (length(title) BETWEEN 3 AND 300),
  description            text,
  occurred_at            timestamptz,
  detected_at            timestamptz NOT NULL,
  aware_at               timestamptz NOT NULL,
  reported_by            uuid NOT NULL,
  org_unit_id            uuid NOT NULL,
  category_id            uuid,
  severity               text NOT NULL DEFAULT 'medium' CHECK (severity IN ('low', 'medium', 'high', 'critical')),
  cyber                  boolean NOT NULL DEFAULT false,
  personal_data_involved boolean NOT NULL DEFAULT false,
  status                 text NOT NULL DEFAULT 'reported' CHECK (status IN ('reported', 'triaged', 'investigating', 'closed')),
  handler_id             uuid,
  root_cause             text,
  root_cause_category    text CHECK (root_cause_category IN ('people', 'process', 'systems', 'external')),
  closed_at              timestamptz,
  version                int NOT NULL DEFAULT 1,
  created_at             timestamptz NOT NULL DEFAULT now(),
  updated_at             timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, incident_no),
  FOREIGN KEY (tenant_id, org_unit_id) REFERENCES org_unit (tenant_id, id),
  FOREIGN KEY (tenant_id, category_id) REFERENCES risk_category (tenant_id, id),
  FOREIGN KEY (tenant_id, reported_by) REFERENCES app_user (tenant_id, id),
  FOREIGN KEY (tenant_id, handler_id) REFERENCES app_user (tenant_id, id),
  CHECK (occurred_at IS NULL OR occurred_at <= detected_at),
  CHECK (aware_at >= detected_at)
);
SELECT app_enable_tenant_rls('incident');

CREATE TABLE incident_link (
  tenant_id   uuid NOT NULL REFERENCES tenant (id),
  incident_id uuid NOT NULL,
  linked_type text NOT NULL CHECK (linked_type IN ('risk', 'control')),
  linked_id   uuid NOT NULL,
  link_role   text NOT NULL CHECK (link_role IN ('realised', 'failed', 'related')),
  PRIMARY KEY (tenant_id, incident_id, linked_type, linked_id),
  FOREIGN KEY (tenant_id, incident_id) REFERENCES incident (tenant_id, id)
);
SELECT app_enable_tenant_rls('incident_link');

-- Loss line items are a ledger (SAP ACDOCA pattern): never edited; corrections are new lines.
CREATE TABLE loss_entry (
  tenant_id   uuid NOT NULL REFERENCES tenant (id),
  id          uuid NOT NULL,
  incident_id uuid NOT NULL,
  entry_type  text NOT NULL CHECK (entry_type IN ('gross_loss', 'recovery', 'insurance_recovery', 'provision', 'provision_release')),
  amount      numeric(18, 2) NOT NULL CHECK (amount > 0),
  currency    text NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  booked_on   date NOT NULL,
  gl_ref      text,
  note        text,
  created_by  uuid NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, incident_id) REFERENCES incident (tenant_id, id)
);
SELECT app_enable_tenant_rls('loss_entry');
REVOKE UPDATE, DELETE, TRUNCATE ON loss_entry FROM erm_app;
CREATE TRIGGER loss_entry_append_only BEFORE UPDATE OR DELETE ON loss_entry FOR EACH ROW EXECUTE FUNCTION app_forbid_change();

-- Reporting deadlines are tenant configuration, seeded with known regimes and editable after legal review.
CREATE TABLE regulator_rule (
  tenant_id       uuid NOT NULL REFERENCES tenant (id),
  id              uuid NOT NULL,
  code            text NOT NULL CHECK (code ~ '^[A-Z][A-Z0-9_]{1,39}$'),
  regulator       text NOT NULL,
  description     text NOT NULL,
  hours           int NOT NULL CHECK (hours BETWEEN 1 AND 2160),
  when_cyber      boolean NOT NULL DEFAULT false,
  when_personal   boolean NOT NULL DEFAULT false,
  min_severity    text CHECK (min_severity IN ('low', 'medium', 'high', 'critical')),
  entity_types    text[] NOT NULL DEFAULT '{}',
  requirement_ref text,
  active          boolean NOT NULL DEFAULT true,
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, code)
);
SELECT app_enable_tenant_rls('regulator_rule');

CREATE TABLE regulatory_clock (
  tenant_id      uuid NOT NULL REFERENCES tenant (id),
  id             uuid NOT NULL,
  incident_id    uuid NOT NULL,
  rule_id        uuid NOT NULL,
  regulator      text NOT NULL,
  rule_code      text NOT NULL,
  due_at         timestamptz NOT NULL,
  status         text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'submitted', 'not_required')),
  submitted_at   timestamptz,
  submission_ref text,
  reason         text,
  decided_by     uuid,
  warned_at      timestamptz,
  overdue_at     timestamptz,
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, incident_id, rule_id),
  FOREIGN KEY (tenant_id, incident_id) REFERENCES incident (tenant_id, id),
  FOREIGN KEY (tenant_id, rule_id) REFERENCES regulator_rule (tenant_id, id)
);
CREATE INDEX regulatory_clock_due ON regulatory_clock (tenant_id, due_at) WHERE status = 'pending';
SELECT app_enable_tenant_rls('regulatory_clock');

-- ---------- issue remediation ----------
ALTER TABLE issue ADD COLUMN validation_requested_by uuid, ADD COLUMN validation_requested_at timestamptz, ADD COLUMN validated_by uuid, ADD COLUMN validated_at timestamptz, ADD COLUMN closure_note text, ADD COLUMN closed_at timestamptz;

CREATE TABLE issue_extension (
  tenant_id    uuid NOT NULL REFERENCES tenant (id),
  id           uuid NOT NULL,
  issue_id     uuid NOT NULL,
  old_due      date,
  new_due      date NOT NULL,
  reason       text NOT NULL,
  status       text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
  requested_by uuid NOT NULL,
  decided_by   uuid,
  decided_at   timestamptz,
  created_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, issue_id) REFERENCES issue (tenant_id, id)
);
CREATE UNIQUE INDEX issue_extension_pending ON issue_extension (tenant_id, issue_id) WHERE status = 'pending';
SELECT app_enable_tenant_rls('issue_extension');

-- ---------- reporting ----------
CREATE TABLE report_snapshot (
  tenant_id      uuid NOT NULL REFERENCES tenant (id),
  id             uuid NOT NULL,
  report_type    text NOT NULL CHECK (report_type IN ('board_pack')),
  period         text NOT NULL CHECK (period ~ '^\d{4}-(Q[1-4]|H[12]|FY)$'),
  status         text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'in_review', 'approved', 'released')),
  data           jsonb NOT NULL,
  content_sha256 text NOT NULL,
  commentary     jsonb NOT NULL DEFAULT '{}',
  frozen_at      timestamptz NOT NULL DEFAULT now(),
  prepared_by    uuid NOT NULL,
  approved_by    uuid,
  approved_at    timestamptz,
  released_at    timestamptz,
  version        int NOT NULL DEFAULT 1,
  PRIMARY KEY (tenant_id, id)
);
CREATE UNIQUE INDEX report_snapshot_one_live ON report_snapshot (tenant_id, report_type, period) WHERE status <> 'draft';
SELECT app_enable_tenant_rls('report_snapshot');

-- Frozen data cannot change; commentary only while draft.
CREATE FUNCTION app_snapshot_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.data IS DISTINCT FROM OLD.data OR NEW.content_sha256 IS DISTINCT FROM OLD.content_sha256 THEN
    RAISE EXCEPTION 'report snapshot data is frozen' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF OLD.status <> 'draft' AND NEW.commentary IS DISTINCT FROM OLD.commentary THEN
    RAISE EXCEPTION 'commentary is locked once the pack leaves draft' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER report_snapshot_guard BEFORE UPDATE ON report_snapshot FOR EACH ROW EXECUTE FUNCTION app_snapshot_guard();
REVOKE DELETE ON report_snapshot FROM erm_app;

CREATE TABLE export_schedule (
  tenant_id   uuid NOT NULL REFERENCES tenant (id),
  id          uuid NOT NULL,
  export_type text NOT NULL CHECK (export_type IN ('risk_register', 'issues', 'incidents')),
  frequency   text NOT NULL CHECK (frequency IN ('weekly', 'monthly')),
  recipients  uuid[] NOT NULL,
  owner_id    uuid NOT NULL,
  last_run_on date,
  active      boolean NOT NULL DEFAULT true,
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, owner_id) REFERENCES app_user (tenant_id, id)
);
SELECT app_enable_tenant_rls('export_schedule');

CREATE TABLE export_file (
  tenant_id   uuid NOT NULL REFERENCES tenant (id),
  id          uuid NOT NULL,
  schedule_id uuid,
  export_type text NOT NULL,
  format      text NOT NULL CHECK (format IN ('xlsx', 'pdf')),
  storage_key text NOT NULL,
  sha256      text NOT NULL,
  size_bytes  bigint NOT NULL,
  created_for uuid NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id)
);
SELECT app_enable_tenant_rls('export_file');

-- ---------- layered reporting views (SAP VDM pattern), all security_invoker so RLS applies ----------
-- Basic: one view per entity, stable names, no joins.
CREATE VIEW v_basic_risk WITH (security_invoker = true) AS
  SELECT tenant_id, id, risk_no, title, org_unit_id, category_id, owner_id, status, treatment, created_at, updated_at FROM risk;
CREATE VIEW v_basic_issue WITH (security_invoker = true) AS
  SELECT tenant_id, id, issue_no, title, source_type, source_id, severity, org_unit_id, owner_id, due_date, status, created_at, closed_at FROM issue;
CREATE VIEW v_basic_incident WITH (security_invoker = true) AS
  SELECT tenant_id, id, incident_no, title, org_unit_id, category_id, severity, status, cyber, personal_data_involved, detected_at, aware_at, closed_at FROM incident;

-- Composite: business meaning assembled from basic views and ledgers.
CREATE VIEW v_comp_risk_profile WITH (security_invoker = true) AS
  SELECT r.tenant_id, r.id, r.risk_no, r.title, r.org_unit_id, r.category_id, r.owner_id, r.status, r.treatment,
         inh.score AS inherent_score, inh.band_code AS inherent_band, res.score AS residual_score, res.band_code AS residual_band,
         res.posted_at AS residual_at,
         EXISTS (SELECT 1 FROM appetite_breach b WHERE b.tenant_id = r.tenant_id AND b.risk_id = r.id AND b.status = 'open') AS appetite_breached
    FROM v_basic_risk r
    LEFT JOIN v_risk_current_score inh ON inh.tenant_id = r.tenant_id AND inh.risk_id = r.id AND inh.score_type = 'inherent'
    LEFT JOIN v_risk_current_score res ON res.tenant_id = r.tenant_id AND res.risk_id = r.id AND res.score_type = 'residual';

CREATE VIEW v_comp_issue_ageing WITH (security_invoker = true) AS
  SELECT i.*, (current_date - i.created_at::date) AS age_days,
         (i.status <> 'closed' AND i.due_date IS NOT NULL AND i.due_date < current_date) AS overdue,
         CASE WHEN i.status = 'closed' THEN NULL
              WHEN current_date - i.created_at::date <= 30 THEN '0-30'
              WHEN current_date - i.created_at::date <= 90 THEN '31-90'
              WHEN current_date - i.created_at::date <= 180 THEN '91-180' ELSE '180+' END AS age_bucket
    FROM v_basic_issue i;

CREATE VIEW v_comp_incident_loss WITH (security_invoker = true) AS
  SELECT i.tenant_id, i.id, i.incident_no, i.org_unit_id, i.category_id, i.severity, i.status, i.detected_at, l.currency,
         sum(l.amount) FILTER (WHERE l.entry_type = 'gross_loss') AS gross,
         sum(l.amount) FILTER (WHERE l.entry_type IN ('recovery', 'insurance_recovery')) AS recovered,
         coalesce(sum(l.amount) FILTER (WHERE l.entry_type = 'gross_loss'), 0)
           - coalesce(sum(l.amount) FILTER (WHERE l.entry_type IN ('recovery', 'insurance_recovery')), 0) AS net,
         coalesce(sum(l.amount) FILTER (WHERE l.entry_type = 'provision'), 0)
           - coalesce(sum(l.amount) FILTER (WHERE l.entry_type = 'provision_release'), 0) AS open_provision
    FROM v_basic_incident i JOIN loss_entry l ON l.tenant_id = i.tenant_id AND l.incident_id = i.id
   GROUP BY i.tenant_id, i.id, i.incident_no, i.org_unit_id, i.category_id, i.severity, i.status, i.detected_at, l.currency;

-- ---------- permissions ----------
INSERT INTO permission (id, object_code, activity, description) VALUES
  ('01900000-0000-7000-8000-000000000301', 'INCIDENT',   'CREATE',     'Report incidents'),
  ('01900000-0000-7000-8000-000000000302', 'INCIDENT',   'CHANGE',     'Triage and investigate incidents'),
  ('01900000-0000-7000-8000-000000000303', 'INCIDENT',   'DISPLAY',    'Display incidents'),
  ('01900000-0000-7000-8000-000000000304', 'INCIDENT',   'LOSS',       'Book loss entries'),
  ('01900000-0000-7000-8000-000000000305', 'INCIDENT',   'REGULATORY', 'Manage regulatory reporting clocks'),
  ('01900000-0000-7000-8000-000000000306', 'ISSUE',      'VALIDATE',   'Validate and close issues; decide extensions'),
  ('01900000-0000-7000-8000-000000000307', 'REPORT',     'DISPLAY',    'Display dashboards and reports'),
  ('01900000-0000-7000-8000-000000000308', 'REPORT',     'EXPORT',     'Export and schedule reports'),
  ('01900000-0000-7000-8000-000000000309', 'BOARD_PACK', 'PREPARE',    'Prepare board packs'),
  ('01900000-0000-7000-8000-00000000030a', 'BOARD_PACK', 'APPROVE',    'Approve board packs'),
  ('01900000-0000-7000-8000-00000000030b', 'BOARD_PACK', 'DISPLAY',    'Read released board packs');
