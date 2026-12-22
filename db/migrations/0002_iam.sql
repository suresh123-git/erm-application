-- Identity and access: org units, users, roles, permissions and org-scoped assignments.
-- Permission = object code + activity, like SAP authorization objects with ACTVT.

CREATE TABLE permission (
  id          uuid PRIMARY KEY,
  object_code text NOT NULL CHECK (object_code ~ '^[A-Z][A-Z0-9_]{1,39}$'),
  activity    text NOT NULL CHECK (activity ~ '^[A-Z][A-Z_]{1,19}$'),
  description text NOT NULL,
  UNIQUE (object_code, activity)
);
REVOKE INSERT, UPDATE, DELETE ON permission FROM erm_app;

CREATE TABLE org_unit (
  tenant_id  uuid NOT NULL REFERENCES tenant (id),
  id         uuid NOT NULL,
  parent_id  uuid,
  code       text NOT NULL CHECK (length(code) BETWEEN 1 AND 40),
  name       text NOT NULL CHECK (length(name) BETWEEN 1 AND 200),
  type       text NOT NULL CHECK (type IN ('root', 'legal_entity', 'business_unit', 'department', 'site', 'other')),
  path       text NOT NULL,                       -- materialized path: /<root id>/<child id>/
  valid_from date NOT NULL DEFAULT current_date,
  valid_to   date,
  version    int  NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid,
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid,
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, code),
  FOREIGN KEY (tenant_id, parent_id) REFERENCES org_unit (tenant_id, id),
  CHECK ((type = 'root') = (parent_id IS NULL)),
  CHECK (valid_to IS NULL OR valid_to >= valid_from)
);
CREATE UNIQUE INDEX org_unit_one_root ON org_unit (tenant_id) WHERE parent_id IS NULL;
CREATE INDEX org_unit_path ON org_unit (tenant_id, path text_pattern_ops);
SELECT app_enable_tenant_rls('org_unit');

CREATE TABLE app_user (
  tenant_id   uuid NOT NULL REFERENCES tenant (id),
  id          uuid NOT NULL,
  idp_subject text NOT NULL,
  email       text NOT NULL CHECK (email ~ '^[^@\s]+@[^@\s]+$'),
  name        text NOT NULL,
  org_unit_id uuid NOT NULL,
  status      text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'inactive')),
  version     int  NOT NULL DEFAULT 1,
  created_at  timestamptz NOT NULL DEFAULT now(),
  created_by  uuid,
  updated_at  timestamptz NOT NULL DEFAULT now(),
  updated_by  uuid,
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, idp_subject),
  UNIQUE (tenant_id, email),
  FOREIGN KEY (tenant_id, org_unit_id) REFERENCES org_unit (tenant_id, id)
);
SELECT app_enable_tenant_rls('app_user');

CREATE TABLE role (
  tenant_id   uuid NOT NULL REFERENCES tenant (id),
  id          uuid NOT NULL,
  code        text NOT NULL CHECK (code ~ '^[A-Z][A-Z0-9_]{1,39}$'),
  name        text NOT NULL,
  is_system   boolean NOT NULL DEFAULT false,
  version     int  NOT NULL DEFAULT 1,
  created_at  timestamptz NOT NULL DEFAULT now(),
  created_by  uuid,
  updated_at  timestamptz NOT NULL DEFAULT now(),
  updated_by  uuid,
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, code)
);
SELECT app_enable_tenant_rls('role');

CREATE TABLE role_permission (
  tenant_id     uuid NOT NULL REFERENCES tenant (id),
  role_id       uuid NOT NULL,
  permission_id uuid NOT NULL REFERENCES permission (id),
  PRIMARY KEY (tenant_id, role_id, permission_id),
  FOREIGN KEY (tenant_id, role_id) REFERENCES role (tenant_id, id) ON DELETE CASCADE
);
SELECT app_enable_tenant_rls('role_permission');

CREATE TABLE user_role (
  tenant_id        uuid NOT NULL REFERENCES tenant (id),
  id               uuid NOT NULL,
  user_id          uuid NOT NULL,
  role_id          uuid NOT NULL,
  scope_org_id     uuid NOT NULL,
  include_children boolean NOT NULL DEFAULT true,
  valid_from       date NOT NULL DEFAULT current_date,
  valid_to         date,
  created_at       timestamptz NOT NULL DEFAULT now(),
  created_by       uuid,
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, user_id, role_id, scope_org_id),
  FOREIGN KEY (tenant_id, user_id) REFERENCES app_user (tenant_id, id),
  FOREIGN KEY (tenant_id, role_id) REFERENCES role (tenant_id, id),
  FOREIGN KEY (tenant_id, scope_org_id) REFERENCES org_unit (tenant_id, id),
  CHECK (valid_to IS NULL OR valid_to >= valid_from)
);
CREATE INDEX user_role_user ON user_role (tenant_id, user_id);
SELECT app_enable_tenant_rls('user_role');
