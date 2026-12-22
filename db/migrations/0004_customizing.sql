-- Customizing: number ranges and custom field definitions (clean-core extensibility).

CREATE TABLE number_range (
  tenant_id   uuid NOT NULL REFERENCES tenant (id),
  object_type text NOT NULL CHECK (object_type ~ '^[A-Z][A-Z0-9_]{1,39}$'),
  prefix      text NOT NULL CHECK (prefix ~ '^[A-Z]{1,6}-?$'),
  next_value  bigint NOT NULL DEFAULT 1 CHECK (next_value > 0),
  padding     int NOT NULL DEFAULT 6 CHECK (padding BETWEEN 1 AND 12),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, object_type)
);
SELECT app_enable_tenant_rls('number_range');

CREATE TABLE custom_field_def (
  tenant_id   uuid NOT NULL REFERENCES tenant (id),
  id          uuid NOT NULL,
  object_type text NOT NULL CHECK (object_type ~ '^[A-Z][A-Z0-9_]{1,39}$'),
  key         text NOT NULL CHECK (key ~ '^[a-z][a-z0-9_]{1,39}$'),
  label       text NOT NULL,
  data_type   text NOT NULL CHECK (data_type IN ('text', 'number', 'date', 'boolean', 'select')),
  required    boolean NOT NULL DEFAULT false,
  options     jsonb NOT NULL DEFAULT '[]',
  active      boolean NOT NULL DEFAULT true,
  version     int NOT NULL DEFAULT 1,
  created_at  timestamptz NOT NULL DEFAULT now(),
  created_by  uuid,
  updated_at  timestamptz NOT NULL DEFAULT now(),
  updated_by  uuid,
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, object_type, key)
);
SELECT app_enable_tenant_rls('custom_field_def');
