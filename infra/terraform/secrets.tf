# Every key and password the API needs, generated here and kept in Secrets Manager (encrypted with the
# platform key). ECS injects them as environment variables; they never appear in code, images or
# task definitions. Terraform state holds them too, so the state bucket is KMS-encrypted and private.

resource "random_password" "secret" {
  for_each = toset(["PLATFORM_API_KEY", "INTEGRATION_SECRET_KEY", "DOWNLOAD_SIGNING_SECRET", "CONFIG_TRANSPORT_KEY", "SESSION_SIGNING_SECRET", "METRICS_TOKEN"])
  length   = 48
  special  = false
}

locals {
  db_host = aws_db_instance.main.address
  secret_values = merge(
    { for k, v in random_password.secret : k => v.result },
    {
      APP_DB_PASSWORD    = random_password.db_app.result
      DATABASE_URL       = "postgres://erm_app:${random_password.db_app.result}@${local.db_host}:5432/erm?sslmode=require"
      DATABASE_OWNER_URL = "postgres://erm_owner:${random_password.db_owner.result}@${local.db_host}:5432/erm?sslmode=require"
    },
  )
  # Secrets the API reads. The owner URL goes only to the migration task.
  api_secrets     = ["DATABASE_URL", "PLATFORM_API_KEY", "INTEGRATION_SECRET_KEY", "DOWNLOAD_SIGNING_SECRET", "CONFIG_TRANSPORT_KEY", "SESSION_SIGNING_SECRET", "METRICS_TOKEN", "SMTP_URL"]
  migrate_secrets = ["DATABASE_OWNER_URL", "APP_DB_PASSWORD"]
}

resource "aws_secretsmanager_secret" "app" {
  #checkov:skip=CKV2_AWS_57:application keys are rotated by the runbook procedure (docs/runbooks/operations.md#secrets); a blind rotation would break signed links and stored ciphertext
  for_each                = toset(concat(keys(local.secret_values), ["SMTP_URL"]))
  name                    = "${local.name}/${each.key}"
  kms_key_id              = aws_kms_key.platform.arn
  recovery_window_in_days = 30
}

resource "aws_secretsmanager_secret_version" "app" {
  for_each      = local.secret_values
  secret_id     = aws_secretsmanager_secret.app[each.key].id
  secret_string = each.value
}

# The mail relay login is entered by an operator: smtp://user:pass@email-smtp.<region>.amazonaws.com:587
resource "aws_secretsmanager_secret_version" "smtp_placeholder" {
  secret_id     = aws_secretsmanager_secret.app["SMTP_URL"].id
  secret_string = "smtp://set-me@localhost:587"
  lifecycle { ignore_changes = [secret_string] }
}
