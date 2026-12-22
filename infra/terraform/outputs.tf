output "api_url" {
  value = "https://${var.domain_name}"
}
output "load_balancer_dns" {
  description = "Point domain_name at this (CNAME or alias)"
  value       = aws_lb.api.dns_name
}
output "evidence_bucket" {
  value = aws_s3_bucket.evidence.bucket
}
output "anchor_bucket" {
  value = aws_s3_bucket.anchors.bucket
}
output "tenant_key_arns" {
  description = "Set each on its tenant: PUT /v1/tenant/security {\"kmsKeyArn\": ...}"
  value       = { for k, v in aws_kms_key.tenant : k => v.arn }
}
output "migrate_task_definition" {
  description = "Run this once per deploy before updating the API service"
  value       = aws_ecs_task_definition.migrate.arn
}
output "cluster" {
  value = aws_ecs_cluster.main.name
}
