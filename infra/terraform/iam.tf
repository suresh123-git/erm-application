data "aws_iam_policy_document" "ecs_assume" {
  statement {
    actions = ["sts:AssumeRole"]
    principals {
      type        = "Service"
      identifiers = ["ecs-tasks.amazonaws.com"]
    }
  }
}

# ---------- execution role: pull the image, write logs, read the task's secrets ----------
resource "aws_iam_role" "execution" {
  name               = "${local.name}-execution"
  assume_role_policy = data.aws_iam_policy_document.ecs_assume.json
}

resource "aws_iam_role_policy_attachment" "execution" {
  role       = aws_iam_role.execution.name
  policy_arn = "arn:aws:iam::aws:policy/service-role/AmazonECSTaskExecutionRolePolicy"
}

data "aws_iam_policy_document" "execution_secrets" {
  statement {
    actions   = ["secretsmanager:GetSecretValue"]
    resources = [for s in aws_secretsmanager_secret.app : s.arn]
  }
  statement {
    actions   = ["kms:Decrypt"]
    resources = [aws_kms_key.platform.arn]
  }
}

resource "aws_iam_role_policy" "execution_secrets" {
  role   = aws_iam_role.execution.id
  policy = data.aws_iam_policy_document.execution_secrets.json
}

# ---------- API task role: least privilege ----------
data "aws_iam_policy_document" "api_task" {
  statement {
    sid       = "EvidenceReadWrite"
    actions   = ["s3:PutObject", "s3:GetObject", "s3:GetObjectVersion", "s3:GetObjectAttributes"]
    resources = ["${aws_s3_bucket.evidence.arn}/*"]
  }
  statement {
    sid       = "EvidenceRetentionPurge"
    actions   = ["s3:DeleteObject", "s3:DeleteObjectVersion", "s3:ListBucketVersions", "s3:ListBucket"]
    resources = [aws_s3_bucket.evidence.arn, "${aws_s3_bucket.evidence.arn}/*"]
  }
  statement {
    # Write and read anchors. No delete, no retention change, no bypass of governance.
    sid       = "AnchorsWriteOnce"
    actions   = ["s3:PutObject", "s3:PutObjectRetention", "s3:GetObject", "s3:GetObjectRetention"]
    resources = ["${aws_s3_bucket.anchors.arn}/*"]
  }
  statement {
    sid       = "PlatformKey"
    actions   = ["kms:Encrypt", "kms:Decrypt", "kms:GenerateDataKey*", "kms:DescribeKey"]
    resources = [aws_kms_key.platform.arn]
  }
  statement {
    # Tenant keys also restrict use to the matching encryption context in their key policies.
    sid       = "TenantKeys"
    actions   = ["kms:Encrypt", "kms:Decrypt", "kms:GenerateDataKey*", "kms:DescribeKey"]
    resources = length(var.tenant_keys) > 0 ? [for k in aws_kms_key.tenant : k.arn] : [aws_kms_key.platform.arn]
  }
  statement {
    # Customer-managed keys (ENT-02) live in the customers' own AWS accounts, in India only. Each key's
    # policy grants this role use for one tenant's encryption context; here the role may use any key in
    # Mumbai or Hyderabad, but only with a tenant context, so it cannot use one for anything else.
    sid     = "CustomerKeysWithTenantContext"
    actions = ["kms:Encrypt", "kms:Decrypt", "kms:ReEncrypt*", "kms:GenerateDataKey*"]
    resources = [
      "arn:aws:kms:ap-south-1:*:key/*",
      "arn:aws:kms:ap-south-2:*:key/*",
    ]
    condition {
      test     = "ForAnyValue:StringEquals"
      variable = "kms:EncryptionContextKeys"
      values   = ["tenant"]
    }
  }
  statement {
    sid     = "CustomerKeysDescribe"
    actions = ["kms:DescribeKey"]
    resources = [
      "arn:aws:kms:ap-south-1:*:key/*",
      "arn:aws:kms:ap-south-2:*:key/*",
    ]
  }
  statement {
    sid       = "CopyEvidenceInPlaceForRekey"
    actions   = ["s3:GetObjectTagging", "s3:PutObjectTagging"]
    resources = ["${aws_s3_bucket.evidence.arn}/*"]
  }
  dynamic "statement" {
    # Bedrock calls only in the India regions. India inference profiles route between Mumbai and
    # Hyderabad, so both regions' models are allowed; any other region is denied below.
    for_each = var.ai_enabled ? [1] : []
    content {
      sid     = "BedrockInIndia"
      actions = ["bedrock:InvokeModel", "bedrock:InvokeModelWithResponseStream", "bedrock:Converse", "bedrock:ConverseStream"]
      resources = [
        "arn:aws:bedrock:ap-south-1::foundation-model/*",
        "arn:aws:bedrock:ap-south-2::foundation-model/*",
        "arn:aws:bedrock:ap-south-1:${data.aws_caller_identity.current.account_id}:inference-profile/in.*",
        "arn:aws:bedrock:ap-south-2:${data.aws_caller_identity.current.account_id}:inference-profile/in.*",
      ]
    }
  }
  statement {
    sid       = "BedrockNowhereElse"
    effect    = "Deny"
    actions   = ["bedrock:*"]
    resources = ["*"]
    condition {
      test     = "StringNotEquals"
      variable = "aws:RequestedRegion"
      values   = ["ap-south-1", "ap-south-2"]
    }
  }
  statement {
    sid       = "ExplicitNoAnchorDelete"
    effect    = "Deny"
    actions   = ["s3:DeleteObject", "s3:DeleteObjectVersion", "s3:BypassGovernanceRetention", "s3:PutObjectLegalHold", "s3:PutBucketObjectLockConfiguration"]
    resources = [aws_s3_bucket.anchors.arn, "${aws_s3_bucket.anchors.arn}/*"]
  }
}

resource "aws_iam_role" "api_task" {
  name               = "${local.name}-api"
  assume_role_policy = data.aws_iam_policy_document.ecs_assume.json
}

resource "aws_iam_role_policy" "api_task" {
  role   = aws_iam_role.api_task.id
  policy = data.aws_iam_policy_document.api_task.json
}

# The migration task only talks to the database.
resource "aws_iam_role" "migrate_task" {
  name               = "${local.name}-migrate"
  assume_role_policy = data.aws_iam_policy_document.ecs_assume.json
}

# ---------- RDS enhanced monitoring and VPC flow logs ----------
data "aws_iam_policy_document" "rds_monitoring_assume" {
  statement {
    actions = ["sts:AssumeRole"]
    principals {
      type        = "Service"
      identifiers = ["monitoring.rds.amazonaws.com"]
    }
  }
}

resource "aws_iam_role" "rds_monitoring" {
  name               = "${local.name}-rds-monitoring"
  assume_role_policy = data.aws_iam_policy_document.rds_monitoring_assume.json
}

resource "aws_iam_role_policy_attachment" "rds_monitoring" {
  role       = aws_iam_role.rds_monitoring.name
  policy_arn = "arn:aws:iam::aws:policy/service-role/AmazonRDSEnhancedMonitoringRole"
}

data "aws_iam_policy_document" "flow_assume" {
  statement {
    actions = ["sts:AssumeRole"]
    principals {
      type        = "Service"
      identifiers = ["vpc-flow-logs.amazonaws.com"]
    }
  }
}

resource "aws_iam_role" "flow_logs" {
  name               = "${local.name}-flow-logs"
  assume_role_policy = data.aws_iam_policy_document.flow_assume.json
}

data "aws_iam_policy_document" "flow_logs" {
  statement {
    actions   = ["logs:CreateLogStream", "logs:PutLogEvents", "logs:DescribeLogStreams"]
    resources = ["${aws_cloudwatch_log_group.flow.arn}:*"]
  }
}

resource "aws_iam_role_policy" "flow_logs" {
  role   = aws_iam_role.flow_logs.id
  policy = data.aws_iam_policy_document.flow_logs.json
}
