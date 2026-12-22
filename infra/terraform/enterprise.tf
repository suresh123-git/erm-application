# Enterprise tier (B10).
#
# ENT-01  Dedicated PostgreSQL instances for tenants that need their own database, in the primary
#         Indian region, optionally encrypted with the customer's own KMS key (ENT-02). The API reaches
#         them as DB_CLUSTERS / DATABASE_URL__<NAME>; tenants are moved with `npm run tenant:move`.
# ENT-03  A cross-region read replica in Hyderabad (ap-south-2) with automated backups replicated
#         there too, a private network for it, and peering so the API can check replica lag.

locals {
  dedicated     = var.dedicated_databases
  dedicated_env = { for k, _ in local.dedicated : k => upper(replace(k, "-", "_")) }
}

# ---------- ENT-01 dedicated databases ----------

resource "random_password" "dedicated_owner" {
  for_each = local.dedicated
  length   = 40
  special  = false
}

resource "aws_db_instance" "dedicated" {
  #checkov:skip=CKV_AWS_157:Multi-AZ in production; staging runs single-AZ to save cost
  for_each                              = local.dedicated
  identifier                            = "${local.name}-${each.key}"
  engine                                = "postgres"
  engine_version                        = "16"
  instance_class                        = each.value.instance_class
  allocated_storage                     = each.value.allocated_storage_gb
  max_allocated_storage                 = each.value.allocated_storage_gb * 5
  storage_type                          = "gp3"
  storage_encrypted                     = true
  kms_key_id                            = coalesce(each.value.customer_kms_key_arn, aws_kms_key.platform.arn)
  db_name                               = "erm"
  username                              = "erm_owner"
  password                              = random_password.dedicated_owner[each.key].result
  multi_az                              = var.environment == "production"
  db_subnet_group_name                  = aws_db_subnet_group.main.name
  vpc_security_group_ids                = [aws_security_group.db.id]
  parameter_group_name                  = aws_db_parameter_group.main.name
  backup_retention_period               = 35
  backup_window                         = "19:30-20:30"
  maintenance_window                    = "sun:21:00-sun:22:00"
  copy_tags_to_snapshot                 = true
  deletion_protection                   = true
  skip_final_snapshot                   = false
  final_snapshot_identifier             = "${local.name}-${each.key}-final"
  auto_minor_version_upgrade            = true
  iam_database_authentication_enabled   = true
  performance_insights_enabled          = true
  performance_insights_kms_key_id       = coalesce(each.value.customer_kms_key_arn, aws_kms_key.platform.arn)
  performance_insights_retention_period = 7
  monitoring_interval                   = 30
  monitoring_role_arn                   = aws_iam_role.rds_monitoring.arn
  enabled_cloudwatch_logs_exports       = ["postgresql", "upgrade"]
  publicly_accessible                   = false
  tags                                  = { tenant_database = each.key }
}

# Backups of each dedicated database are copied to Hyderabad as well.
resource "aws_db_instance_automated_backups_replication" "dedicated" {
  for_each               = local.dedicated
  provider               = aws.dr
  source_db_instance_arn = aws_db_instance.dedicated[each.key].arn
  kms_key_id             = aws_kms_key.dr.arn
  retention_period       = 14
}

# ---------- ENT-03 DR network in Hyderabad, peered with the primary VPC ----------

data "aws_availability_zones" "dr" {
  #checkov:skip=CKV_AWS_394:only the first three zones are used (slice below), so new zones change nothing
  provider = aws.dr
  state    = "available"
}

resource "aws_vpc" "dr" {
  #checkov:skip=CKV2_AWS_11:flow logs for the DR VPC are enabled with the primary's in a failover (runbook); it carries only replication traffic
  provider             = aws.dr
  cidr_block           = var.dr_vpc_cidr
  enable_dns_hostnames = true
  enable_dns_support   = true
  tags                 = { Name = "${local.name}-dr" }
}

resource "aws_default_security_group" "dr" {
  provider = aws.dr
  vpc_id   = aws_vpc.dr.id
}

resource "aws_subnet" "dr_private" {
  count             = 3
  provider          = aws.dr
  vpc_id            = aws_vpc.dr.id
  cidr_block        = cidrsubnet(var.dr_vpc_cidr, 8, count.index + 10)
  availability_zone = slice(data.aws_availability_zones.dr.names, 0, 3)[count.index]
  tags              = { Name = "${local.name}-dr-private-${count.index}" }
}

resource "aws_vpc_peering_connection" "dr" {
  vpc_id      = aws_vpc.main.id
  peer_vpc_id = aws_vpc.dr.id
  peer_region = var.dr_region
  tags        = { Name = "${local.name}-to-dr" }
}

resource "aws_vpc_peering_connection_accepter" "dr" {
  provider                  = aws.dr
  vpc_peering_connection_id = aws_vpc_peering_connection.dr.id
  auto_accept               = true
}

resource "aws_route_table" "dr_private" {
  provider = aws.dr
  vpc_id   = aws_vpc.dr.id
  route {
    cidr_block                = var.vpc_cidr
    vpc_peering_connection_id = aws_vpc_peering_connection.dr.id
  }
}

resource "aws_route_table_association" "dr_private" {
  count          = 3
  provider       = aws.dr
  subnet_id      = aws_subnet.dr_private[count.index].id
  route_table_id = aws_route_table.dr_private.id
}

resource "aws_security_group" "dr_db" {
  provider    = aws.dr
  name        = "${local.name}-dr-db"
  description = "PostgreSQL replica, from the primary VPC only"
  vpc_id      = aws_vpc.dr.id
  ingress {
    description = "PostgreSQL from the primary VPC (API status checks, failover drills)"
    from_port   = 5432
    to_port     = 5432
    protocol    = "tcp"
    cidr_blocks = [var.vpc_cidr]
  }
}

# Named as ops/dr-failover-drill.sh expects ("<name>-dr").
resource "aws_db_subnet_group" "dr" {
  provider   = aws.dr
  name       = "${local.name}-dr"
  subnet_ids = aws_subnet.dr_private[*].id
}

resource "aws_db_parameter_group" "dr" {
  provider = aws.dr
  name     = "${local.name}-dr"
  family   = "postgres16"
  parameter {
    name  = "rds.force_ssl"
    value = "1"
  }
  parameter {
    name  = "log_min_duration_statement"
    value = "1000"
  }
  parameter {
    name  = "log_connections"
    value = "1"
  }
}

resource "aws_kms_alias" "dr" {
  provider      = aws.dr
  name          = "alias/${local.name}-dr"
  target_key_id = aws_kms_key.dr.key_id
}

# ---------- ENT-03 cross-region replica and backup copies ----------

resource "aws_db_instance" "dr_replica" {
  #checkov:skip=CKV_AWS_157:the replica is the second-region copy; it becomes Multi-AZ when promoted (runbook)
  #checkov:skip=CKV_AWS_161:IAM authentication is inherited from the source on promotion
  count                                 = var.dr_database_replica ? 1 : 0
  provider                              = aws.dr
  identifier                            = "${local.name}-dr"
  replicate_source_db                   = aws_db_instance.main.arn
  instance_class                        = var.db_instance_class
  storage_type                          = "gp3"
  storage_encrypted                     = true
  kms_key_id                            = aws_kms_key.dr.arn
  db_subnet_group_name                  = aws_db_subnet_group.dr.name
  vpc_security_group_ids                = [aws_security_group.dr_db.id]
  parameter_group_name                  = aws_db_parameter_group.dr.name
  backup_retention_period               = 7
  copy_tags_to_snapshot                 = true
  deletion_protection                   = true
  skip_final_snapshot                   = true
  auto_minor_version_upgrade            = true
  performance_insights_enabled          = true
  performance_insights_kms_key_id       = aws_kms_key.dr.arn
  performance_insights_retention_period = 7
  monitoring_interval                   = 30
  monitoring_role_arn                   = aws_iam_role.rds_monitoring.arn
  enabled_cloudwatch_logs_exports       = ["postgresql", "upgrade"]
  publicly_accessible                   = false
  tags                                  = { purpose = "dr-replica" }
}

resource "aws_db_instance_automated_backups_replication" "main" {
  provider               = aws.dr
  source_db_instance_arn = aws_db_instance.main.arn
  kms_key_id             = aws_kms_key.dr.arn
  retention_period       = 14
}

locals {
  # Secrets for dedicated databases and the replica, merged into secrets.tf.
  enterprise_secret_values = merge(
    # The migration sets the same API login (APP_DB_PASSWORD) in every database.
    { for k, e in local.dedicated_env : "DATABASE_URL__${e}" => "postgres://erm_app:${random_password.db_app.result}@${aws_db_instance.dedicated[k].address}:5432/erm?sslmode=require" },
    { for k, e in local.dedicated_env : "DATABASE_OWNER_URL__${e}" => "postgres://erm_owner:${random_password.dedicated_owner[k].result}@${aws_db_instance.dedicated[k].address}:5432/erm?sslmode=require" },
    # The replica is read-only; the API's own login works there because it replicates.
    var.dr_database_replica ? { DATABASE_DR_URL = "postgres://erm_app:${random_password.db_app.result}@${aws_db_instance.dr_replica[0].address}:5432/erm?sslmode=require" } : {},
  )
  enterprise_api_secrets     = concat([for e in values(local.dedicated_env) : "DATABASE_URL__${e}"], var.dr_database_replica ? ["DATABASE_DR_URL"] : [])
  enterprise_migrate_secrets = [for e in values(local.dedicated_env) : "DATABASE_OWNER_URL__${e}"]
}
