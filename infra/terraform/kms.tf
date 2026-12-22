# Platform key: database, secrets, logs and the default for evidence. Tenant keys: one per tenant that
# asks for it (crypto-shredding at off-boarding). Every key rotates yearly.

data "aws_iam_policy_document" "platform_key" {
  #checkov:skip=CKV_AWS_109:a key policy's "*" resource means this key only
  #checkov:skip=CKV_AWS_111:a key policy's "*" resource means this key only
  #checkov:skip=CKV_AWS_356:a key policy's "*" resource means this key only
  statement {
    sid       = "AccountAdministers"
    actions   = ["kms:*"]
    resources = ["*"]
    principals {
      type        = "AWS"
      identifiers = ["arn:aws:iam::${local.account_id}:root"]
    }
  }
  statement {
    sid       = "CloudWatchLogs"
    actions   = ["kms:Encrypt", "kms:Decrypt", "kms:ReEncrypt*", "kms:GenerateDataKey*", "kms:DescribeKey"]
    resources = ["*"]
    principals {
      type        = "Service"
      identifiers = ["logs.${var.region}.amazonaws.com"]
    }
  }
}

resource "aws_kms_key" "platform" {
  description             = "${local.name} platform data"
  enable_key_rotation     = true
  rotation_period_in_days = 365
  deletion_window_in_days = 30
  policy                  = data.aws_iam_policy_document.platform_key.json
}

resource "aws_kms_alias" "platform" {
  name          = "alias/${local.name}-platform"
  target_key_id = aws_kms_key.platform.key_id
}

# A tenant key can be used by the API only with that tenant in the encryption context, so a bug or a
# stolen task role cannot decrypt one tenant's files under another tenant's request.
data "aws_iam_policy_document" "tenant_key" {
  #checkov:skip=CKV_AWS_109:a key policy's "*" resource means this key only
  #checkov:skip=CKV_AWS_111:a key policy's "*" resource means this key only
  #checkov:skip=CKV_AWS_356:a key policy's "*" resource means this key only
  for_each = var.tenant_keys
  statement {
    sid       = "AccountAdministers"
    actions   = ["kms:*"]
    resources = ["*"]
    principals {
      type        = "AWS"
      identifiers = ["arn:aws:iam::${local.account_id}:root"]
    }
  }
  statement {
    sid       = "ApiUsesForThisTenantOnly"
    actions   = ["kms:Encrypt", "kms:Decrypt", "kms:GenerateDataKey*", "kms:DescribeKey"]
    resources = ["*"]
    principals {
      type        = "AWS"
      identifiers = [aws_iam_role.api_task.arn]
    }
    condition {
      test     = "StringEquals"
      variable = "kms:EncryptionContext:tenant"
      values   = [each.value]
    }
  }
}

resource "aws_kms_key" "tenant" {
  for_each                = var.tenant_keys
  description             = "${local.name} tenant ${each.key}"
  enable_key_rotation     = true
  rotation_period_in_days = 365
  deletion_window_in_days = 30
  policy                  = data.aws_iam_policy_document.tenant_key[each.key].json
  tags                    = { tenant = each.key, tenant_id = each.value }
}

resource "aws_kms_alias" "tenant" {
  for_each      = var.tenant_keys
  name          = "alias/${local.name}-tenant-${each.key}"
  target_key_id = aws_kms_key.tenant[each.key].key_id
}
