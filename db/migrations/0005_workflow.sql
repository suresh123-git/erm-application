-- Workflow: definitions, instances and approval steps with SLA timers; in-app notifications.

CREATE TABLE workflow_def (
  tenant_id       uuid NOT NULL REFERENCES tenant (id),
  id              uuid NOT NULL,
  object_type     text NOT NULL,
  version         int NOT NULL,
  definition_json jsonb NOT NULL,
  status          text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'retired')),
  created_at      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, object_type, version)
);
SELECT app_enable_tenant_rls('workflow_def');

CREATE TABLE workflow_instance (
  tenant_id     uuid NOT NULL REFERENCES tenant (id),
  id            uuid NOT NULL,
  definition_id uuid NOT NULL,
  object_type   text NOT NULL,
  object_id     uuid NOT NULL,
  org_unit_id   uuid NOT NULL,
  state         text NOT NULL,
  started_by    uuid NOT NULL,
  started_at    timestamptz NOT NULL DEFAULT now(),
  completed_at  timestamptz,
  version       int NOT NULL DEFAULT 1,
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, definition_id) REFERENCES workflow_def (tenant_id, id),
  FOREIGN KEY (tenant_id, org_unit_id) REFERENCES org_unit (tenant_id, id)
);
CREATE UNIQUE INDEX workflow_instance_open ON workflow_instance (tenant_id, object_type, object_id) WHERE completed_at IS NULL;
SELECT app_enable_tenant_rls('workflow_instance');

CREATE TABLE approval_step (
  tenant_id        uuid NOT NULL REFERENCES tenant (id),
  id               uuid NOT NULL,
  instance_id      uuid NOT NULL,
  step_code        text NOT NULL,
  approver_role_id uuid NOT NULL,
  decision         text CHECK (decision IN ('approve', 'reject', 'cancelled')),
  decided_by       uuid,
  decided_at       timestamptz,
  comment          text,
  sla_due_at       timestamptz,
  escalated_at     timestamptz,
  created_at       timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, instance_id) REFERENCES workflow_instance (tenant_id, id),
  FOREIGN KEY (tenant_id, approver_role_id) REFERENCES role (tenant_id, id),
  CHECK ((decision IS NULL) = (decided_at IS NULL))
);
CREATE INDEX approval_step_open ON approval_step (tenant_id, approver_role_id) WHERE decision IS NULL;
SELECT app_enable_tenant_rls('approval_step');

CREATE TABLE notification (
  tenant_id     uuid NOT NULL REFERENCES tenant (id),
  id            uuid NOT NULL,
  user_id       uuid NOT NULL,
  channel       text NOT NULL DEFAULT 'in_app' CHECK (channel IN ('in_app', 'email')),
  template_code text NOT NULL,
  payload       jsonb NOT NULL DEFAULT '{}',
  read_at       timestamptz,
  created_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, user_id) REFERENCES app_user (tenant_id, id)
);
CREATE INDEX notification_user ON notification (tenant_id, user_id, created_at DESC);
SELECT app_enable_tenant_rls('notification');
