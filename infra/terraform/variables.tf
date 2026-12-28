variable "environment" {
  description = "staging or production"
  type        = string
  validation {
    condition     = contains(["staging", "production"], var.environment)
    error_message = "environment must be staging or production"
  }
}

variable "region" {
  description = "AWS region. ap-south-1 (Mumbai) keeps data in India for DPDP and RBI data-localisation expectations."
  type        = string
  default     = "ap-south-1"
}

variable "vpc_cidr" {
  type    = string
  default = "10.40.0.0/16"
}

variable "domain_name" {
  description = "Public API host name, e.g. api.erm.example.com"
  type        = string
}

variable "certificate_arn" {
  description = "ACM certificate for domain_name, in the same region"
  type        = string
}

variable "app_base_url" {
  description = "The web app's address (links in emails; allowed SAML return addresses)"
  type        = string
}

variable "image" {
  description = "API container image, e.g. <account>.dkr.ecr.ap-south-1.amazonaws.com/erm-api:<git-sha>"
  type        = string
}

variable "oidc_issuer" {
  description = "OIDC issuer of the identity provider"
  type        = string
}

variable "oidc_audience" {
  type    = string
  default = "erm-api"
}

# Operators sign in as themselves (ADR-128): their own audience and client; the issuer defaults to oidc_issuer.
variable "operator_oidc_issuer" {
  type    = string
  default = ""
}

variable "operator_oidc_audience" {
  type    = string
  default = "erm-operator"
}

variable "operator_mfa_acr_values" {
  description = "acr values that count as a second factor for operators, comma-separated"
  type        = string
  default     = ""
}

variable "web_operator_client_id" {
  type    = string
  default = "erm-operator-console"
}

variable "platform_key_enabled" {
  description = "Keep the shared platform key for automation; set false once every operator has an account"
  type        = bool
  default     = true
}

variable "web_oidc_client_id" {
  description = "Client id of the web app at the identity provider (public client, code flow with PKCE)"
  type        = string
  default     = "erm-web"
}

variable "web_product_name" {
  description = "Name shown in the web app"
  type        = string
  default     = "Meridian"
}

variable "api_desired_count" {
  type    = number
  default = 2
}

variable "api_cpu" {
  type    = number
  default = 1024
}

variable "api_memory" {
  type    = number
  default = 2048
}

variable "db_instance_class" {
  type    = string
  default = "db.r7g.large"
}

variable "db_allocated_storage_gb" {
  type    = number
  default = 100
}

variable "anchor_retention_days" {
  description = "Object Lock (compliance mode) retention for audit anchors. 2557 days = 7 years."
  type        = number
  default     = 2557
}

variable "tenant_keys" {
  description = "Tenants that get their own KMS key, by tenant code => tenant id. Set the key ARN on the tenant with PUT /v1/tenant/security."
  type        = map(string)
  default     = {}
}

variable "alarm_email" {
  description = "Where CloudWatch alarms are sent"
  type        = string
}

variable "mail_enabled" {
  description = "Send email through SMTP. Set the SMTP_URL secret first."
  type        = bool
  default     = false
}

variable "dr_region" {
  description = "Second region for replicated evidence and anchors. ap-south-2 (Hyderabad) keeps the copy in India."
  type        = string
  default     = "ap-south-2"
}

variable "ai_enabled" {
  description = "Turn on the AI gateway (Amazon Bedrock). Tenants still switch AI on for themselves."
  type        = bool
  default     = false
}

variable "ai_model_standard" {
  description = "Bedrock model id for standard tasks: an India inference profile (\"in.\" prefix) or an in-region model id."
  type        = string
  default     = ""
  validation {
    condition     = var.ai_model_standard == "" || !can(regex("^(global|us|eu|apac|jp|au|ca|us-gov)\\.", var.ai_model_standard))
    error_message = "Use an India (\"in.\") profile or an in-region model id; cross-region profiles can process data outside India."
  }
}

variable "ai_model_fast" {
  description = "Bedrock model id for quick tasks, under the same residency rule."
  type        = string
  default     = ""
  validation {
    condition     = var.ai_model_fast == "" || !can(regex("^(global|us|eu|apac|jp|au|ca|us-gov)\\.", var.ai_model_fast))
    error_message = "Use an India (\"in.\") profile or an in-region model id; cross-region profiles can process data outside India."
  }
}

variable "dedicated_databases" {
  description = "Dedicated PostgreSQL instances for enterprise tenants (ENT-01), by name. Move a tenant in with `npm run tenant:move`. customer_kms_key_arn encrypts the instance with the customer's own key (ENT-02): their key policy must allow RDS in this account."
  type = map(object({
    instance_class       = string
    allocated_storage_gb = number
    customer_kms_key_arn = optional(string)
  }))
  default = {}
  validation {
    condition     = alltrue([for k, _ in var.dedicated_databases : can(regex("^[a-z][a-z0-9-]{1,30}$", k)) && k != "shared"])
    error_message = "Database names are lower case letters, digits and hyphens (2-31 characters), and not \"shared\"."
  }
  validation {
    condition     = alltrue([for _, v in var.dedicated_databases : v.customer_kms_key_arn == null || can(regex("^arn:aws:kms:ap-south-1:[0-9]{12}:key/[A-Za-z0-9-]+$", v.customer_kms_key_arn))])
    error_message = "A customer key must be a key ARN (not an alias) in ap-south-1, the region of the database."
  }
}

variable "dr_database_replica" {
  description = "Keep a cross-region read replica of the main database in the DR region (ENT-03)."
  type        = bool
  default     = true
}

variable "dr_vpc_cidr" {
  description = "Address range of the DR region's VPC; must not overlap vpc_cidr (the two are peered)."
  type        = string
  default     = "10.41.0.0/16"
}

variable "push_enabled" {
  description = "Send mobile push notifications (MOB-01). Enter the Firebase service account JSON and the APNs key in Secrets Manager first."
  type        = bool
  default     = false
}

variable "apns_key_id" {
  type    = string
  default = ""
}

variable "apns_team_id" {
  type    = string
  default = ""
}

variable "apns_bundle_id" {
  type    = string
  default = ""
}
