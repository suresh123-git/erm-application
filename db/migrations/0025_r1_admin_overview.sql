-- R1: the Administration overview reads the latest configuration changes by type, newest first.
CREATE INDEX IF NOT EXISTS change_log_type_seq ON change_log (tenant_id, object_type, seq DESC);
