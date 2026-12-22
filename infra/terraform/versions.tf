terraform {
  required_version = ">= 1.9.0"
  required_providers {
    aws    = { source = "hashicorp/aws", version = "~> 6.0" }
    random = { source = "hashicorp/random", version = "~> 3.6" }
  }
  # State lives in S3 with locking; each environment passes its own backend config at init:
  #   terraform init -backend-config=environments/production.backend.hcl
  backend "s3" {}
}

provider "aws" {
  region = var.region
  default_tags {
    tags = { app = "erm", environment = var.environment, managed_by = "terraform" }
  }
}

# Disaster-recovery copy of evidence and anchors.
provider "aws" {
  alias  = "dr"
  region = var.dr_region
  default_tags {
    tags = { app = "erm", environment = var.environment, managed_by = "terraform", role = "dr" }
  }
}

data "aws_caller_identity" "current" {}
data "aws_availability_zones" "available" {
  #checkov:skip=CKV_AWS_394:only the first three zones are used (slice below), so new zones change nothing
  state = "available"
}

locals {
  name       = "erm-${var.environment}"
  account_id = data.aws_caller_identity.current.account_id
  azs        = slice(data.aws_availability_zones.available.names, 0, 3)
}
