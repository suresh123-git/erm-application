# Cross-region replication of evidence and anchors to the DR region (still in India). Replicas keep
# their Object Lock retention, so a regional outage or a compromised primary bucket loses nothing.

resource "aws_kms_key" "dr" {
  provider                = aws.dr
  description             = "${local.name} DR replicas"
  enable_key_rotation     = true
  rotation_period_in_days = 365
  deletion_window_in_days = 30
  policy                  = data.aws_iam_policy_document.platform_key.json
}

resource "aws_s3_bucket" "dr" {
  #checkov:skip=CKV2_AWS_62:replica bucket; no consumer for events
  #checkov:skip=CKV_AWS_144:this is the replica
  #checkov:skip=CKV_AWS_18:replica of buckets whose access is logged in the primary region
  #checkov:skip=CKV2_AWS_61:replicas expire with their sources; Object Lock keeps anchor replicas
  #checkov:skip=CKV2_AWS_6:public access block is aws_s3_bucket_public_access_block.dr below (for_each, which the scanner cannot link)
  #checkov:skip=CKV_AWS_21:versioning is aws_s3_bucket_versioning.dr below
  #checkov:skip=CKV_AWS_145:KMS encryption is aws_s3_bucket_server_side_encryption_configuration.dr below
  for_each            = toset(["evidence", "anchors"])
  provider            = aws.dr
  bucket              = "${local.name}-${each.key}-dr-${local.account_id}"
  object_lock_enabled = each.key == "anchors"
}

resource "aws_s3_bucket_versioning" "dr" {
  for_each = aws_s3_bucket.dr
  provider = aws.dr
  bucket   = each.value.id
  versioning_configuration { status = "Enabled" }
}

resource "aws_s3_bucket_server_side_encryption_configuration" "dr" {
  for_each = aws_s3_bucket.dr
  provider = aws.dr
  bucket   = each.value.id
  rule {
    apply_server_side_encryption_by_default {
      sse_algorithm     = "aws:kms"
      kms_master_key_id = aws_kms_key.dr.arn
    }
    bucket_key_enabled = true
  }
}

resource "aws_s3_bucket_public_access_block" "dr" {
  for_each                = aws_s3_bucket.dr
  provider                = aws.dr
  bucket                  = each.value.id
  block_public_acls       = true
  block_public_policy     = true
  ignore_public_acls      = true
  restrict_public_buckets = true
}

data "aws_iam_policy_document" "replication_assume" {
  statement {
    actions = ["sts:AssumeRole"]
    principals {
      type        = "Service"
      identifiers = ["s3.amazonaws.com"]
    }
  }
}

resource "aws_iam_role" "replication" {
  name               = "${local.name}-replication"
  assume_role_policy = data.aws_iam_policy_document.replication_assume.json
}

data "aws_iam_policy_document" "replication" {
  statement {
    actions   = ["s3:GetReplicationConfiguration", "s3:ListBucket"]
    resources = [aws_s3_bucket.evidence.arn, aws_s3_bucket.anchors.arn]
  }
  statement {
    actions   = ["s3:GetObjectVersionForReplication", "s3:GetObjectVersionAcl", "s3:GetObjectVersionTagging", "s3:GetObjectRetention", "s3:GetObjectLegalHold"]
    resources = ["${aws_s3_bucket.evidence.arn}/*", "${aws_s3_bucket.anchors.arn}/*"]
  }
  statement {
    actions   = ["s3:ReplicateObject", "s3:ReplicateDelete", "s3:ReplicateTags", "s3:ObjectOwnerOverrideToBucketOwner"]
    resources = [for b in aws_s3_bucket.dr : "${b.arn}/*"]
  }
  statement {
    actions   = ["kms:Decrypt"]
    resources = concat([aws_kms_key.platform.arn], [for k in aws_kms_key.tenant : k.arn])
  }
  statement {
    actions   = ["kms:Encrypt", "kms:GenerateDataKey"]
    resources = [aws_kms_key.dr.arn]
  }
}

resource "aws_iam_role_policy" "replication" {
  role   = aws_iam_role.replication.id
  policy = data.aws_iam_policy_document.replication.json
}

resource "aws_s3_bucket_replication_configuration" "primary" {
  for_each   = { evidence = aws_s3_bucket.evidence.id, anchors = aws_s3_bucket.anchors.id }
  bucket     = each.value
  role       = aws_iam_role.replication.arn
  depends_on = [aws_s3_bucket_versioning.evidence, aws_s3_bucket_versioning.anchors, aws_s3_bucket_versioning.dr]
  rule {
    id     = "dr"
    status = "Enabled"
    filter {}
    delete_marker_replication { status = "Disabled" }
    source_selection_criteria {
      sse_kms_encrypted_objects { status = "Enabled" }
    }
    destination {
      bucket        = aws_s3_bucket.dr[each.key].arn
      storage_class = "STANDARD_IA"
      encryption_configuration { replica_kms_key_id = aws_kms_key.dr.arn }
    }
  }
}
