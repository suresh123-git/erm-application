-- B7: internal audit management (AUM) and policy management (POL). Every table has forced RLS.

-- =========================================================================================
-- Audit universe and risk-based plan (AUM-01)
-- =========================================================================================
CREATE TABLE audit_entity (
  tenant_id     uuid NOT NULL REFERENCES tenant (id),
  id            uuid NOT NULL,
  entity_no     text NOT NULL,
  name          text NOT NULL,
  kind          text NOT NULL CHECK (kind IN ('process', 'business_unit', 'application', 'vendor', 'regulation', 'project', 'other')),
  description   text,
  org_unit_id   uuid NOT NULL,
  auditee_id    uuid NOT NULL,
  -- Auditor's judgement, 1 (low) to 5 (high), used in the risk-based ranking.
  inherent_risk int NOT NULL CHECK (inherent_risk BETWEEN 1 AND 5),
  control_environment int NOT NULL DEFAULT 3 CHECK (control_environment BETWEEN 1 AND 5),
  regulatory    boolean NOT NULL DEFAULT false,
  frequency_months int NOT NULL DEFAULT 36 CHECK (frequency_months BETWEEN 6 AND 120),
  last_audited_on date,
  last_opinion  text CHECK (last_opinion IN ('satisfactory', 'needs_improvement', 'unsatisfactory')),
  status        text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'retired')),
  version       int NOT NULL DEFAULT 1,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, entity_no),
  FOREIGN KEY (tenant_id, org_unit_id) REFERENCES org_unit (tenant_id, id),
  FOREIGN KEY (tenant_id, auditee_id) REFERENCES app_user (tenant_id, id)
);
SELECT app_enable_tenant_rls('audit_entity');

-- What an auditable entity covers: risks, controls, processes, vendors, assets.
CREATE TABLE audit_entity_link (
  tenant_id   uuid NOT NULL REFERENCES tenant (id),
  entity_id   uuid NOT NULL,
  object_type text NOT NULL CHECK (object_type IN ('RISK', 'CONTROL', 'PROCESS', 'VENDOR', 'ASSET')),
  object_id   uuid NOT NULL,
  PRIMARY KEY (tenant_id, entity_id, object_type, object_id),
  FOREIGN KEY (tenant_id, entity_id) REFERENCES audit_entity (tenant_id, id)
);
SELECT app_enable_tenant_rls('audit_entity_link');

CREATE TABLE audit_plan (
  tenant_id    uuid NOT NULL REFERENCES tenant (id),
  id           uuid NOT NULL,
  period_label text NOT NULL,
  period_start date NOT NULL,
  period_end   date NOT NULL,
  version      int NOT NULL,
  status       text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'in_review', 'approved', 'superseded', 'rejected')),
  capacity_days numeric(8, 1) NOT NULL CHECK (capacity_days > 0),
  notes        text,
  created_by   uuid NOT NULL,
  approved_by  uuid,
  approved_at  timestamptz,
  created_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, period_label, version),
  CHECK (period_end > period_start)
);
CREATE UNIQUE INDEX audit_plan_one_approved ON audit_plan (tenant_id, period_label) WHERE status = 'approved';
SELECT app_enable_tenant_rls('audit_plan');

CREATE TABLE audit_plan_item (
  tenant_id     uuid NOT NULL REFERENCES tenant (id),
  plan_id       uuid NOT NULL,
  entity_id     uuid NOT NULL,
  quarter       int NOT NULL CHECK (quarter BETWEEN 1 AND 4),
  planned_days  numeric(6, 1) NOT NULL CHECK (planned_days > 0),
  priority_score numeric(6, 2) NOT NULL,
  rationale     text NOT NULL,
  PRIMARY KEY (tenant_id, plan_id, entity_id),
  FOREIGN KEY (tenant_id, plan_id) REFERENCES audit_plan (tenant_id, id),
  FOREIGN KEY (tenant_id, entity_id) REFERENCES audit_entity (tenant_id, id)
);
SELECT app_enable_tenant_rls('audit_plan_item');

-- =========================================================================================
-- Engagements, workpapers and sign-offs (AUM-02)
-- =========================================================================================
CREATE TABLE audit_engagement (
  tenant_id     uuid NOT NULL REFERENCES tenant (id),
  id            uuid NOT NULL,
  engagement_no text NOT NULL,
  title         text NOT NULL,
  kind          text NOT NULL CHECK (kind IN ('assurance', 'advisory', 'follow_up', 'regulatory')),
  entity_id     uuid NOT NULL,
  plan_id       uuid,
  org_unit_id   uuid NOT NULL,
  scope         text NOT NULL,
  objectives    text NOT NULL,
  planned_start date NOT NULL,
  planned_end   date NOT NULL,
  status        text NOT NULL DEFAULT 'planning' CHECK (status IN ('planning', 'fieldwork', 'reporting', 'issued', 'closed', 'cancelled')),
  lead_id       uuid NOT NULL,
  reviewer_id   uuid NOT NULL,
  opinion       text CHECK (opinion IN ('satisfactory', 'needs_improvement', 'unsatisfactory')),
  report_summary text,
  report_sha256 text,
  issued_by     uuid,
  issued_at     timestamptz,
  version       int NOT NULL DEFAULT 1,
  created_by    uuid NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, engagement_no),
  FOREIGN KEY (tenant_id, entity_id) REFERENCES audit_entity (tenant_id, id),
  FOREIGN KEY (tenant_id, org_unit_id) REFERENCES org_unit (tenant_id, id),
  FOREIGN KEY (tenant_id, lead_id) REFERENCES app_user (tenant_id, id),
  FOREIGN KEY (tenant_id, reviewer_id) REFERENCES app_user (tenant_id, id),
  CHECK (planned_end >= planned_start),
  -- The person who leads the fieldwork does not review it.
  CHECK (lead_id <> reviewer_id)
);
SELECT app_enable_tenant_rls('audit_engagement');

CREATE TABLE audit_team_member (
  tenant_id     uuid NOT NULL REFERENCES tenant (id),
  engagement_id uuid NOT NULL,
  user_id       uuid NOT NULL,
  role          text NOT NULL CHECK (role IN ('lead', 'auditor', 'reviewer', 'specialist')),
  PRIMARY KEY (tenant_id, engagement_id, user_id),
  FOREIGN KEY (tenant_id, engagement_id) REFERENCES audit_engagement (tenant_id, id),
  FOREIGN KEY (tenant_id, user_id) REFERENCES app_user (tenant_id, id)
);
SELECT app_enable_tenant_rls('audit_team_member');

CREATE TABLE audit_workpaper (
  tenant_id     uuid NOT NULL REFERENCES tenant (id),
  id            uuid NOT NULL,
  engagement_id uuid NOT NULL,
  ref           text NOT NULL,
  title         text NOT NULL,
  procedure     text NOT NULL,
  -- Optional: the control this procedure tests.
  control_id    uuid,
  sample_size   int CHECK (sample_size >= 0),
  exceptions    int CHECK (exceptions >= 0),
  results       text,
  conclusion    text CHECK (conclusion IN ('effective', 'exception', 'not_effective', 'not_tested')),
  org_unit_id   uuid NOT NULL,
  status        text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'prepared', 'reviewed')),
  preparer_id   uuid NOT NULL,
  prepared_at   timestamptz,
  reviewer_id   uuid,
  reviewed_at   timestamptz,
  review_note   text,
  version       int NOT NULL DEFAULT 1,
  created_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, engagement_id, ref),
  FOREIGN KEY (tenant_id, engagement_id) REFERENCES audit_engagement (tenant_id, id),
  FOREIGN KEY (tenant_id, org_unit_id) REFERENCES org_unit (tenant_id, id),
  CHECK (exceptions IS NULL OR sample_size IS NULL OR exceptions <= sample_size),
  CHECK (reviewer_id IS NULL OR reviewer_id <> preparer_id)
);
SELECT app_enable_tenant_rls('audit_workpaper');

-- Review notes raised on a workpaper; the preparer clears them before sign-off.
CREATE TABLE audit_review_note (
  tenant_id    uuid NOT NULL REFERENCES tenant (id),
  id           uuid NOT NULL,
  workpaper_id uuid NOT NULL,
  note         text NOT NULL,
  raised_by    uuid NOT NULL,
  raised_at    timestamptz NOT NULL DEFAULT now(),
  response     text,
  cleared_by   uuid,
  cleared_at   timestamptz,
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, workpaper_id) REFERENCES audit_workpaper (tenant_id, id)
);
SELECT app_enable_tenant_rls('audit_review_note');

-- =========================================================================================
-- Findings and management responses (AUM-03)
-- =========================================================================================
CREATE TABLE audit_finding (
  tenant_id      uuid NOT NULL REFERENCES tenant (id),
  id             uuid NOT NULL,
  finding_no     text NOT NULL,
  engagement_id  uuid NOT NULL,
  title          text NOT NULL,
  rating         text NOT NULL CHECK (rating IN ('low', 'medium', 'high', 'critical')),
  condition      text NOT NULL,
  criteria       text NOT NULL,
  cause          text,
  effect         text NOT NULL,
  recommendation text NOT NULL,
  workpaper_ids  uuid[] NOT NULL DEFAULT '{}',
  responder_id   uuid NOT NULL,
  status         text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'awaiting_response', 'responded', 'withdrawn')),
  response       text CHECK (response IN ('agree', 'partially_agree', 'disagree')),
  response_text  text,
  action_plan    text,
  action_owner_id uuid,
  target_date    date,
  responded_by   uuid,
  responded_at   timestamptz,
  issue_id       uuid,
  created_by     uuid NOT NULL,
  created_at     timestamptz NOT NULL DEFAULT now(),
  version        int NOT NULL DEFAULT 1,
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, finding_no),
  FOREIGN KEY (tenant_id, engagement_id) REFERENCES audit_engagement (tenant_id, id),
  FOREIGN KEY (tenant_id, responder_id) REFERENCES app_user (tenant_id, id)
);
SELECT app_enable_tenant_rls('audit_finding');

-- =========================================================================================
-- Time-boxed, scoped access for auditors (AUM-04)
-- =========================================================================================
-- A grant wraps a role assignment with an end date; reads by the grantee are logged.
CREATE TABLE audit_access_grant (
  tenant_id     uuid NOT NULL REFERENCES tenant (id),
  id            uuid NOT NULL,
  user_id       uuid NOT NULL,
  assignment_id uuid NOT NULL,
  engagement_id uuid,
  org_unit_id   uuid NOT NULL,
  reason        text NOT NULL,
  valid_from    date NOT NULL,
  valid_to      date NOT NULL,
  granted_by    uuid NOT NULL,
  granted_at    timestamptz NOT NULL DEFAULT now(),
  revoked_by    uuid,
  revoked_at    timestamptz,
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, user_id) REFERENCES app_user (tenant_id, id),
  CHECK (valid_to >= valid_from AND valid_to <= valid_from + 180)
);
SELECT app_enable_tenant_rls('audit_access_grant');

CREATE TABLE audit_access_log (
  tenant_id   uuid NOT NULL REFERENCES tenant (id),
  id          bigint GENERATED ALWAYS AS IDENTITY,
  grant_id    uuid NOT NULL,
  user_id     uuid NOT NULL,
  method      text NOT NULL,
  path        text NOT NULL,
  status      int NOT NULL,
  at          timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id)
);
CREATE INDEX audit_access_log_grant ON audit_access_log (tenant_id, grant_id, at);
SELECT app_enable_tenant_rls('audit_access_log');

-- =========================================================================================
-- Policies (POL-01..04)
-- =========================================================================================
CREATE TABLE policy (
  tenant_id     uuid NOT NULL REFERENCES tenant (id),
  id            uuid NOT NULL,
  policy_no     text NOT NULL,
  title         text NOT NULL,
  category      text NOT NULL CHECK (category IN ('information_security', 'risk', 'compliance', 'hr', 'finance', 'operations', 'conduct', 'privacy', 'other')),
  owner_id      uuid NOT NULL,
  approver_role text,
  org_unit_id   uuid NOT NULL,
  review_months int NOT NULL DEFAULT 12 CHECK (review_months BETWEEN 1 AND 60),
  current_version_id uuid,
  next_review_on date,
  status        text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'active', 'retired')),
  ext           jsonb NOT NULL DEFAULT '{}',
  version       int NOT NULL DEFAULT 1,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, policy_no),
  FOREIGN KEY (tenant_id, owner_id) REFERENCES app_user (tenant_id, id),
  FOREIGN KEY (tenant_id, org_unit_id) REFERENCES org_unit (tenant_id, id)
);
SELECT app_enable_tenant_rls('policy');

CREATE TABLE policy_version (
  tenant_id     uuid NOT NULL REFERENCES tenant (id),
  id            uuid NOT NULL,
  policy_id     uuid NOT NULL,
  version_no    int NOT NULL,
  content       text NOT NULL,
  content_sha256 text NOT NULL CHECK (content_sha256 ~ '^[0-9a-f]{64}$'),
  change_summary text NOT NULL,
  -- material: needs re-attestation; minor: wording only.
  change_kind   text NOT NULL DEFAULT 'material' CHECK (change_kind IN ('material', 'minor')),
  status        text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'in_review', 'approved', 'published', 'superseded', 'rejected')),
  effective_from date,
  author_id     uuid NOT NULL,
  approved_by   uuid,
  approved_at   timestamptz,
  published_at  timestamptz,
  decision_note text,
  created_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, policy_id, version_no),
  FOREIGN KEY (tenant_id, policy_id) REFERENCES policy (tenant_id, id)
);
CREATE UNIQUE INDEX policy_one_published ON policy_version (tenant_id, policy_id) WHERE status = 'published';
CREATE UNIQUE INDEX policy_one_open ON policy_version (tenant_id, policy_id) WHERE status IN ('draft', 'in_review', 'approved');
SELECT app_enable_tenant_rls('policy_version');

-- Periodic reviews that confirm a policy without changing it (a change is a new version).
CREATE TABLE policy_review (
  tenant_id    uuid NOT NULL REFERENCES tenant (id),
  id           uuid NOT NULL,
  policy_id    uuid NOT NULL,
  version_id   uuid NOT NULL,
  outcome      text NOT NULL CHECK (outcome IN ('no_change', 'revision_started')),
  note         text NOT NULL,
  reviewed_by  uuid NOT NULL,
  reviewed_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, policy_id) REFERENCES policy (tenant_id, id)
);
SELECT app_enable_tenant_rls('policy_review');

CREATE TABLE policy_mapping (
  tenant_id   uuid NOT NULL REFERENCES tenant (id),
  policy_id   uuid NOT NULL,
  object_type text NOT NULL CHECK (object_type IN ('REQUIREMENT', 'CONTROL', 'RISK')),
  object_id   uuid NOT NULL,
  note        text,
  PRIMARY KEY (tenant_id, policy_id, object_type, object_id),
  FOREIGN KEY (tenant_id, policy_id) REFERENCES policy (tenant_id, id)
);
CREATE INDEX policy_mapping_object ON policy_mapping (tenant_id, object_type, object_id);
SELECT app_enable_tenant_rls('policy_mapping');

CREATE TABLE attestation_campaign (
  tenant_id    uuid NOT NULL REFERENCES tenant (id),
  id           uuid NOT NULL,
  campaign_no  text NOT NULL,
  title        text NOT NULL,
  version_ids  uuid[] NOT NULL CHECK (cardinality(version_ids) BETWEEN 1 AND 20),
  -- [{ orgUnitId, includeChildren }] and optional role codes; resolved to people at launch.
  audience     jsonb NOT NULL,
  due_date     date NOT NULL,
  status       text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'open', 'closed')),
  launched_at  timestamptz,
  closed_at    timestamptz,
  created_by   uuid NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, campaign_no)
);
SELECT app_enable_tenant_rls('attestation_campaign');

CREATE TABLE policy_attestation (
  tenant_id     uuid NOT NULL REFERENCES tenant (id),
  campaign_id   uuid NOT NULL,
  user_id       uuid NOT NULL,
  org_unit_id   uuid NOT NULL,
  status        text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'attested', 'declined', 'overdue', 'excused')),
  -- Hashes of the exact texts attested to, so an attestation never outlives its wording.
  attested_hashes text[],
  comment       text,
  answered_at   timestamptz,
  reminded_at   timestamptz,
  PRIMARY KEY (tenant_id, campaign_id, user_id),
  FOREIGN KEY (tenant_id, campaign_id) REFERENCES attestation_campaign (tenant_id, id),
  FOREIGN KEY (tenant_id, user_id) REFERENCES app_user (tenant_id, id)
);
CREATE INDEX policy_attestation_user ON policy_attestation (tenant_id, user_id, status);
SELECT app_enable_tenant_rls('policy_attestation');

-- =========================================================================================
-- Shared
-- =========================================================================================
INSERT INTO permission (id, object_code, activity, description) VALUES
  ('01900000-0000-7000-8000-000000000a01', 'AUDIT', 'PLAN', 'Maintain the audit universe and plans; open engagements'),
  ('01900000-0000-7000-8000-000000000a02', 'AUDIT', 'EXECUTE', 'Prepare workpapers and draft findings'),
  ('01900000-0000-7000-8000-000000000a03', 'AUDIT', 'REVIEW', 'Review workpapers and issue audit reports'),
  ('01900000-0000-7000-8000-000000000a04', 'AUDIT', 'APPROVE', 'Approve the audit plan'),
  ('01900000-0000-7000-8000-000000000a05', 'AUDIT', 'DISPLAY', 'Display audit engagements, workpapers and findings'),
  ('01900000-0000-7000-8000-000000000a06', 'AUDIT', 'GRANT', 'Grant time-boxed access to auditors'),
  ('01900000-0000-7000-8000-000000000a07', 'POLICY', 'CHANGE', 'Create policies and draft versions; map them'),
  ('01900000-0000-7000-8000-000000000a08', 'POLICY', 'APPROVE', 'Approve and publish policy versions'),
  ('01900000-0000-7000-8000-000000000a09', 'POLICY', 'DISPLAY', 'Display published policies'),
  ('01900000-0000-7000-8000-000000000a0a', 'POLICY', 'CAMPAIGN', 'Run attestation campaigns and see their results');

DO $$
DECLARE t uuid;
BEGIN
  FOR t IN SELECT id FROM tenant LOOP
    PERFORM set_config('app.tenant_id', t::text, true);
    INSERT INTO number_range (tenant_id, object_type, prefix) VALUES
      (t, 'AUDIT_ENTITY', 'AU-'), (t, 'ENGAGEMENT', 'AE-'), (t, 'AUDIT_FINDING', 'AF-'), (t, 'POLICY', 'POL-'), (t, 'ATTESTATION_CAMPAIGN', 'AC-')
    ON CONFLICT DO NOTHING;
  END LOOP;
  PERFORM set_config('app.tenant_id', '', true);
END $$;
