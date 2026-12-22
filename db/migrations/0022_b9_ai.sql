-- B9: AI assistance (AIA), regulatory change monitoring (RCM), emerging risk (EMR), AI governance (AIG).

-- =========================================================================================
-- AI gateway and suggestions
-- =========================================================================================
-- Off until a tenant administrator turns it on (AIA-05).
ALTER TABLE tenant
  ADD COLUMN ai_enabled boolean NOT NULL DEFAULT false,
  ADD COLUMN ai_monthly_token_limit int NOT NULL DEFAULT 2000000 CHECK (ai_monthly_token_limit BETWEEN 0 AND 1000000000),
  ADD COLUMN ai_disabled_tasks text[] NOT NULL DEFAULT '{}';

-- Every model call, with the redacted prompt actually sent and the response received (AIA-01).
CREATE TABLE ai_call (
  tenant_id     uuid NOT NULL REFERENCES tenant (id),
  id            uuid NOT NULL,
  task          text NOT NULL,
  purpose_type  text,
  purpose_id    uuid,
  provider      text NOT NULL,
  model         text NOT NULL,
  region        text NOT NULL,
  prompt_redacted text NOT NULL,
  response      text,
  redactions    int NOT NULL DEFAULT 0,
  input_tokens  int NOT NULL DEFAULT 0,
  output_tokens int NOT NULL DEFAULT 0,
  latency_ms    int NOT NULL DEFAULT 0,
  status        text NOT NULL CHECK (status IN ('ok', 'error', 'refused', 'invalid_output')),
  error         text,
  user_id       uuid,
  created_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id)
);
CREATE INDEX ai_call_month ON ai_call (tenant_id, created_at);
SELECT app_enable_tenant_rls('ai_call');
REVOKE UPDATE, TRUNCATE ON ai_call FROM erm_app;

-- A proposal a person accepts or rejects; nothing changes until they do (AIA-02..05).
CREATE TABLE ai_suggestion (
  tenant_id    uuid NOT NULL REFERENCES tenant (id),
  id           uuid NOT NULL,
  kind         text NOT NULL CHECK (kind IN ('risk_category', 'control_requirements', 'duplicate_risks', 'evidence_extraction', 'narrative', 'reg_summary', 'reg_impact', 'signal_tags')),
  target_type  text NOT NULL,
  target_id    uuid NOT NULL,
  payload      jsonb NOT NULL,
  citations    jsonb NOT NULL DEFAULT '[]',
  rationale    text,
  confidence   numeric(4, 3) CHECK (confidence BETWEEN 0 AND 1),
  call_id      uuid NOT NULL,
  status       text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'accepted', 'rejected', 'expired', 'superseded')),
  requested_by uuid NOT NULL,
  decided_by   uuid,
  decided_at   timestamptz,
  decision_note text,
  applied      jsonb,
  created_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id)
);
CREATE INDEX ai_suggestion_target ON ai_suggestion (tenant_id, target_type, target_id, kind);
CREATE INDEX ai_suggestion_pending ON ai_suggestion (tenant_id, status, created_at);
SELECT app_enable_tenant_rls('ai_suggestion');

-- Facts a person accepted from a document, each tied to the exact text it came from (AIA-03).
CREATE TABLE document_fact (
  tenant_id   uuid NOT NULL REFERENCES tenant (id),
  id          uuid NOT NULL,
  document_id uuid NOT NULL,
  version     int NOT NULL,
  name        text NOT NULL,
  value       text NOT NULL,
  quote       text NOT NULL,
  char_start  int NOT NULL,
  char_end    int NOT NULL,
  suggestion_id uuid,
  accepted_by uuid NOT NULL,
  accepted_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, document_id) REFERENCES document (tenant_id, id),
  CHECK (char_end > char_start)
);
SELECT app_enable_tenant_rls('document_fact');

-- Evaluation runs of the AI tasks against fixed cases (AIA-06).
CREATE TABLE ai_eval_run (
  tenant_id  uuid NOT NULL REFERENCES tenant (id),
  id         uuid NOT NULL,
  provider   text NOT NULL,
  model      text NOT NULL,
  results    jsonb NOT NULL,
  metrics    jsonb NOT NULL,
  passed     boolean NOT NULL,
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id)
);
SELECT app_enable_tenant_rls('ai_eval_run');

-- =========================================================================================
-- Regulatory change monitoring
-- =========================================================================================
CREATE TABLE reg_feed (
  tenant_id    uuid NOT NULL REFERENCES tenant (id),
  id           uuid NOT NULL,
  regulator    text NOT NULL,
  name         text NOT NULL,
  kind         text NOT NULL CHECK (kind IN ('rss', 'html_links', 'manual')),
  url          text,
  -- html_links: only links whose address matches this pattern are items.
  link_pattern text,
  enabled      boolean NOT NULL DEFAULT true,
  note         text,
  last_polled_at timestamptz,
  last_status  text,
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, regulator, name)
);
SELECT app_enable_tenant_rls('reg_feed');

CREATE TABLE reg_change (
  tenant_id    uuid NOT NULL REFERENCES tenant (id),
  id           uuid NOT NULL,
  change_no    text NOT NULL,
  feed_id      uuid NOT NULL,
  regulator    text NOT NULL,
  guid         text NOT NULL,
  title        text NOT NULL,
  url          text,
  published_at timestamptz,
  excerpt      text,
  status       text NOT NULL DEFAULT 'new' CHECK (status IN ('new', 'in_review', 'no_impact', 'impact', 'closed')),
  reviewer_id  uuid,
  summary      text,
  decision_note text,
  decided_by   uuid,
  decided_at   timestamptz,
  version      int NOT NULL DEFAULT 1,
  created_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, change_no),
  UNIQUE (tenant_id, feed_id, guid),
  FOREIGN KEY (tenant_id, feed_id) REFERENCES reg_feed (tenant_id, id)
);
SELECT app_enable_tenant_rls('reg_change');

CREATE TABLE reg_change_impact (
  tenant_id     uuid NOT NULL REFERENCES tenant (id),
  change_id     uuid NOT NULL,
  requirement_id uuid NOT NULL REFERENCES requirement (id),
  note          text,
  added_by      uuid NOT NULL,
  added_at      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, change_id, requirement_id),
  FOREIGN KEY (tenant_id, change_id) REFERENCES reg_change (tenant_id, id)
);
SELECT app_enable_tenant_rls('reg_change_impact');

-- Issues raised for control owners when a change has impact.
CREATE TABLE reg_change_issue (
  tenant_id  uuid NOT NULL REFERENCES tenant (id),
  change_id  uuid NOT NULL,
  issue_id   uuid NOT NULL,
  control_id uuid NOT NULL,
  PRIMARY KEY (tenant_id, change_id, issue_id),
  FOREIGN KEY (tenant_id, change_id) REFERENCES reg_change (tenant_id, id),
  FOREIGN KEY (tenant_id, issue_id) REFERENCES issue (tenant_id, id)
);
SELECT app_enable_tenant_rls('reg_change_issue');

ALTER TABLE issue DROP CONSTRAINT issue_source_type_check;
ALTER TABLE issue ADD CONSTRAINT issue_source_type_check CHECK (source_type IN (
  'control_test', 'kri', 'incident', 'audit', 'self_identified', 'attestation', 'vendor_assessment', 'bcm_exercise', 'security_finding', 'regulatory_change'));

-- =========================================================================================
-- Emerging risk
-- =========================================================================================
CREATE TABLE emerging_risk (
  tenant_id    uuid NOT NULL REFERENCES tenant (id),
  id           uuid NOT NULL,
  er_no        text NOT NULL,
  title        text NOT NULL,
  description  text NOT NULL,
  category_id  uuid,
  horizon      text NOT NULL CHECK (horizon IN ('0-1y', '1-3y', '3-5y', '5y+')),
  velocity     text NOT NULL DEFAULT 'medium' CHECK (velocity IN ('slow', 'medium', 'fast')),
  potential_impact int NOT NULL CHECK (potential_impact BETWEEN 1 AND 5),
  status       text NOT NULL DEFAULT 'watch' CHECK (status IN ('watch', 'assess', 'promoted', 'dismissed')),
  owner_id     uuid NOT NULL,
  review_on    date NOT NULL,
  promoted_risk_id uuid,
  dismissed_reason text,
  created_by   uuid NOT NULL,
  version      int NOT NULL DEFAULT 1,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, er_no),
  FOREIGN KEY (tenant_id, category_id) REFERENCES risk_category (tenant_id, id),
  FOREIGN KEY (tenant_id, owner_id) REFERENCES app_user (tenant_id, id)
);
SELECT app_enable_tenant_rls('emerging_risk');

CREATE TABLE ext_signal (
  tenant_id    uuid NOT NULL REFERENCES tenant (id),
  id           uuid NOT NULL,
  source       text NOT NULL CHECK (source ~ '^[a-z][a-z0-9_]{1,30}$'),
  external_id  text NOT NULL,
  title        text NOT NULL,
  url          text,
  published_at timestamptz NOT NULL,
  body         text,
  category_id  uuid,
  emerging_risk_id uuid,
  trend        text CHECK (trend IN ('rising', 'stable', 'falling')),
  tagged_by    text CHECK (tagged_by IN ('ai', 'person')),
  created_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, source, external_id),
  FOREIGN KEY (tenant_id, emerging_risk_id) REFERENCES emerging_risk (tenant_id, id)
);
CREATE INDEX ext_signal_er ON ext_signal (tenant_id, emerging_risk_id, published_at);
SELECT app_enable_tenant_rls('ext_signal');

-- =========================================================================================
-- AI and model governance
-- =========================================================================================
CREATE TABLE ai_system (
  tenant_id    uuid NOT NULL REFERENCES tenant (id),
  id           uuid NOT NULL,
  system_no    text NOT NULL,
  name         text NOT NULL,
  purpose      text NOT NULL,
  owner_id     uuid NOT NULL,
  org_unit_id  uuid NOT NULL,
  vendor_id    uuid,
  provider     text,
  model        text,
  deployment   text NOT NULL CHECK (deployment IN ('built_in_house', 'vendor_product', 'embedded_in_vendor_service', 'api_model')),
  lifecycle    text NOT NULL DEFAULT 'idea' CHECK (lifecycle IN ('idea', 'development', 'pilot', 'production', 'retired')),
  data_categories text[] NOT NULL DEFAULT '{}',
  personal_data boolean NOT NULL DEFAULT false,
  automated_decisions boolean NOT NULL DEFAULT false,
  affects      text[] NOT NULL DEFAULT '{}',
  risk_tier    text NOT NULL,
  tier_basis   jsonb NOT NULL,
  tier_override text CHECK (tier_override IN ('high', 'medium', 'low')),
  tier_override_reason text,
  managed_by_platform boolean NOT NULL DEFAULT false,
  version      int NOT NULL DEFAULT 1,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, system_no),
  FOREIGN KEY (tenant_id, owner_id) REFERENCES app_user (tenant_id, id),
  FOREIGN KEY (tenant_id, org_unit_id) REFERENCES org_unit (tenant_id, id),
  CHECK (tier_override IS NULL OR tier_override_reason IS NOT NULL)
);
SELECT app_enable_tenant_rls('ai_system');

CREATE TABLE ai_system_risk (
  tenant_id uuid NOT NULL REFERENCES tenant (id),
  system_id uuid NOT NULL,
  risk_id   uuid NOT NULL,
  PRIMARY KEY (tenant_id, system_id, risk_id),
  FOREIGN KEY (tenant_id, system_id) REFERENCES ai_system (tenant_id, id),
  FOREIGN KEY (tenant_id, risk_id) REFERENCES risk (tenant_id, id)
);
SELECT app_enable_tenant_rls('ai_system_risk');

CREATE TABLE ai_assessment (
  tenant_id   uuid NOT NULL REFERENCES tenant (id),
  id          uuid NOT NULL,
  system_id   uuid NOT NULL,
  version     int NOT NULL,
  answers     jsonb NOT NULL DEFAULT '{}',
  scores      jsonb,
  status      text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'submitted', 'approved', 'returned')),
  assessor_id uuid NOT NULL,
  approver_id uuid,
  approved_at timestamptz,
  note        text,
  created_at  timestamptz NOT NULL DEFAULT now(),
  row_version int NOT NULL DEFAULT 1,
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, system_id, version),
  FOREIGN KEY (tenant_id, system_id) REFERENCES ai_system (tenant_id, id)
);
SELECT app_enable_tenant_rls('ai_assessment');

INSERT INTO permission (id, object_code, activity, description) VALUES
  ('01900000-0000-7000-8000-000000000c01', 'AI', 'CONFIGURE', 'Turn AI assistance on or off and set its limits'),
  ('01900000-0000-7000-8000-000000000c02', 'AI', 'LOGS', 'Read AI call logs, evaluations and monitoring'),
  ('01900000-0000-7000-8000-000000000c03', 'REG_CHANGE', 'CHANGE', 'Manage regulatory feeds and items'),
  ('01900000-0000-7000-8000-000000000c04', 'REG_CHANGE', 'REVIEW', 'Review regulatory changes and decide their impact'),
  ('01900000-0000-7000-8000-000000000c05', 'REG_CHANGE', 'DISPLAY', 'Display regulatory changes'),
  ('01900000-0000-7000-8000-000000000c06', 'EMERGING_RISK', 'CHANGE', 'Manage emerging risks and external signals'),
  ('01900000-0000-7000-8000-000000000c07', 'EMERGING_RISK', 'DISPLAY', 'Display emerging risks and signals'),
  ('01900000-0000-7000-8000-000000000c08', 'AI_SYSTEM', 'CHANGE', 'Register AI systems'),
  ('01900000-0000-7000-8000-000000000c09', 'AI_SYSTEM', 'ASSESS', 'Assess AI systems'),
  ('01900000-0000-7000-8000-000000000c0a', 'AI_SYSTEM', 'APPROVE', 'Approve AI system assessments'),
  ('01900000-0000-7000-8000-000000000c0b', 'AI_SYSTEM', 'DISPLAY', 'Display the AI system inventory');

DO $$
DECLARE t uuid;
BEGIN
  FOR t IN SELECT id FROM tenant LOOP
    PERFORM set_config('app.tenant_id', t::text, true);
    INSERT INTO number_range (tenant_id, object_type, prefix) VALUES
      (t, 'REG_CHANGE', 'RC-'), (t, 'EMERGING_RISK', 'ER-'), (t, 'AI_SYSTEM', 'AIS-')
    ON CONFLICT DO NOTHING;
  END LOOP;
  PERFORM set_config('app.tenant_id', '', true);
END $$;

-- Starter regulator feeds for existing tenants (new tenants get them from the seed; see REG_FEEDS).
DO $$
DECLARE t uuid;
BEGIN
  FOR t IN SELECT id FROM tenant LOOP
    PERFORM set_config('app.tenant_id', t::text, true);
    INSERT INTO reg_feed (tenant_id, id, regulator, name, kind, url, link_pattern, enabled, note) VALUES
      (t, gen_random_uuid(), 'RBI', 'Notifications', 'rss', 'https://rbi.org.in/notifications_rss.xml', NULL, true, NULL),
      (t, gen_random_uuid(), 'RBI', 'Press releases', 'rss', 'https://rbi.org.in/pressreleases_rss.xml', NULL, true, NULL),
      (t, gen_random_uuid(), 'SEBI', 'Circulars, press releases and orders', 'rss', 'https://www.sebi.gov.in/sebirss.xml', NULL, true, NULL),
      (t, gen_random_uuid(), 'IRDAI', 'Circulars', 'html_links', 'https://policyholder.gov.in/web/guest/circulars', '/documents/', false, 'No RSS. Check the listing page and link pattern before enabling, or post items from IRDAI email alerts.'),
      (t, gen_random_uuid(), 'CERT-In', 'Advisories', 'manual', NULL, NULL, true, 'No RSS found. Post advisories through the intake API (for example from the CERT-In mailing list).'),
      (t, gen_random_uuid(), 'MeitY', 'Notifications', 'manual', NULL, NULL, true, 'No RSS found. Post notifications through the intake API.')
    ON CONFLICT (tenant_id, regulator, name) DO NOTHING;
  END LOOP;
  PERFORM set_config('app.tenant_id', '', true);
END $$;
