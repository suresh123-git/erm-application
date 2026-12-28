resource "aws_ecs_cluster" "main" {
  name = local.name
  setting {
    name  = "containerInsights"
    value = "enhanced"
  }
}

resource "aws_service_discovery_private_dns_namespace" "main" {
  name = "${local.name}.internal"
  vpc  = aws_vpc.main.id
}

locals {
  internal = aws_service_discovery_private_dns_namespace.main.name
  api_env = {
    NODE_ENV              = "production"
    PORT                  = "3000"
    AUTH_MODE             = "oidc"
    OIDC_ISSUER           = var.oidc_issuer
    OIDC_AUDIENCE         = var.oidc_audience
    WEB_OIDC_CLIENT_ID    = var.web_oidc_client_id
    WEB_PRODUCT_NAME      = var.web_product_name
    APP_BASE_URL          = var.app_base_url
    PUBLIC_API_URL        = "https://${var.domain_name}"
    CORS_ORIGINS          = var.app_base_url
    STORAGE_DRIVER        = "s3"
    S3_REGION             = var.region
    EVIDENCE_BUCKET       = aws_s3_bucket.evidence.bucket
    ANCHOR_BUCKET         = aws_s3_bucket.anchors.bucket
    ANCHOR_RETENTION_DAYS = tostring(var.anchor_retention_days)
    SCANNER               = "clamav"
    CLAMAV_HOST           = "clamav.${local.internal}"
    PREVIEW_DRIVER        = "gotenberg"
    GOTENBERG_URL         = "http://gotenberg.${local.internal}:3000"
    MAIL_TRANSPORT        = var.mail_enabled ? "smtp" : "log"
    OTEL_SERVICE_NAME     = "erm-api"
    DB_POOL_MAX           = "20"
    LOG_LEVEL             = "log"
    AI_PROVIDER           = var.ai_enabled ? "bedrock" : "off"
    AI_BEDROCK_REGION     = var.region
    AI_ALLOWED_REGIONS    = "ap-south-1,ap-south-2"
    AI_MODEL_STANDARD     = var.ai_model_standard
    AI_MODEL_FAST         = var.ai_model_fast
    # Enterprise tier (B10)
    DB_CLUSTERS         = join(",", keys(var.dedicated_databases))
    KMS_DRIVER          = "aws"
    KMS_ALLOWED_REGIONS = "ap-south-1,ap-south-2"
    API_ROLE_ARN        = aws_iam_role.api_task.arn
    PUSH_PROVIDER       = var.push_enabled ? "live" : "off"
    APNS_KEY_ID         = var.apns_key_id
    APNS_TEAM_ID        = var.apns_team_id
    APNS_BUNDLE_ID      = var.apns_bundle_id
    # Operators sign in as themselves (F11, ADR-128)
    OPERATOR_OIDC_ISSUER    = var.operator_oidc_issuer
    OPERATOR_OIDC_AUDIENCE  = var.operator_oidc_audience
    OPERATOR_MFA_ACR_VALUES = var.operator_mfa_acr_values
    WEB_OPERATOR_CLIENT_ID  = var.web_operator_client_id
    PLATFORM_KEY_ENABLED    = tostring(var.platform_key_enabled)
  }
  log_config = {
    logDriver = "awslogs"
    options = {
      awslogs-group         = aws_cloudwatch_log_group.app.name
      awslogs-region        = var.region
      awslogs-stream-prefix = "ecs"
    }
  }
}

# ---------- API ----------
resource "aws_ecs_task_definition" "api" {
  family                   = "${local.name}-api"
  requires_compatibilities = ["FARGATE"]
  network_mode             = "awsvpc"
  cpu                      = var.api_cpu
  memory                   = var.api_memory
  execution_role_arn       = aws_iam_role.execution.arn
  task_role_arn            = aws_iam_role.api_task.arn
  runtime_platform {
    operating_system_family = "LINUX"
    cpu_architecture        = "ARM64"
  }
  container_definitions = jsonencode([{
    name                   = "api"
    image                  = var.image
    essential              = true
    readonlyRootFilesystem = true
    user                   = "erm"
    portMappings           = [{ containerPort = 3000, protocol = "tcp" }]
    environment            = [for k, v in local.api_env : { name = k, value = v }]
    secrets                = [for k in local.api_secrets : { name = k, valueFrom = aws_secretsmanager_secret.app[k].arn }]
    mountPoints            = [{ sourceVolume = "tmp", containerPath = "/tmp" }]
    healthCheck = {
      command     = ["CMD-SHELL", "node -e \"fetch('http://127.0.0.1:3000/health/live').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))\""]
      interval    = 15
      timeout     = 5
      retries     = 3
      startPeriod = 30
    }
    stopTimeout      = 30
    logConfiguration = local.log_config
  }])
  volume { name = "tmp" }
}

resource "aws_ecs_service" "api" {
  name                               = "api"
  cluster                            = aws_ecs_cluster.main.id
  task_definition                    = aws_ecs_task_definition.api.arn
  desired_count                      = var.api_desired_count
  launch_type                        = "FARGATE"
  deployment_minimum_healthy_percent = 100
  deployment_maximum_percent         = 200
  health_check_grace_period_seconds  = 60
  enable_execute_command             = false
  deployment_circuit_breaker {
    enable   = true
    rollback = true
  }
  network_configuration {
    subnets          = aws_subnet.private[*].id
    security_groups  = [aws_security_group.api.id]
    assign_public_ip = false
  }
  load_balancer {
    target_group_arn = aws_lb_target_group.api.arn
    container_name   = "api"
    container_port   = 3000
  }
  depends_on = [aws_lb_listener.https]
}

resource "aws_appautoscaling_target" "api" {
  service_namespace  = "ecs"
  resource_id        = "service/${aws_ecs_cluster.main.name}/${aws_ecs_service.api.name}"
  scalable_dimension = "ecs:service:DesiredCount"
  min_capacity       = var.api_desired_count
  max_capacity       = var.api_desired_count * 4
}

resource "aws_appautoscaling_policy" "api_cpu" {
  name               = "${local.name}-api-cpu"
  service_namespace  = aws_appautoscaling_target.api.service_namespace
  resource_id        = aws_appautoscaling_target.api.resource_id
  scalable_dimension = aws_appautoscaling_target.api.scalable_dimension
  policy_type        = "TargetTrackingScaling"
  target_tracking_scaling_policy_configuration {
    target_value = 60
    predefined_metric_specification { predefined_metric_type = "ECSServiceAverageCPUUtilization" }
  }
}

# ---------- migrations: a one-off task run by the deploy pipeline before the new API version ----------
resource "aws_ecs_task_definition" "migrate" {
  family                   = "${local.name}-migrate"
  requires_compatibilities = ["FARGATE"]
  network_mode             = "awsvpc"
  cpu                      = 256
  memory                   = 512
  execution_role_arn       = aws_iam_role.execution.arn
  task_role_arn            = aws_iam_role.migrate_task.arn
  runtime_platform {
    operating_system_family = "LINUX"
    cpu_architecture        = "ARM64"
  }
  container_definitions = jsonencode([{
    name                   = "migrate"
    image                  = var.image
    essential              = true
    command                = ["node", "--experimental-strip-types", "--no-warnings", "scripts/migrate.ts"]
    readonlyRootFilesystem = true
    # Dedicated databases are migrated in the same run; tenant moves use this task with another command.
    environment      = [{ name = "DB_CLUSTERS", value = join(",", keys(var.dedicated_databases)) }]
    secrets          = [for k in local.migrate_secrets : { name = k, valueFrom = aws_secretsmanager_secret.app[k].arn }]
    logConfiguration = local.log_config
  }])
}

# ---------- ClamAV and Gotenberg, private, reached by name ----------
resource "aws_service_discovery_service" "helper" {
  for_each = toset(["clamav", "gotenberg"])
  name     = each.key
  dns_config {
    namespace_id = aws_service_discovery_private_dns_namespace.main.id
    dns_records {
      type = "A"
      ttl  = 10
    }
  }
}

resource "aws_ecs_task_definition" "clamav" {
  #checkov:skip=CKV_AWS_336:clamd writes its signature database and freshclam updates to the root filesystem
  family                   = "${local.name}-clamav"
  requires_compatibilities = ["FARGATE"]
  network_mode             = "awsvpc"
  cpu                      = 1024
  memory                   = 4096 # signature database needs ~3 GB while reloading
  execution_role_arn       = aws_iam_role.execution.arn
  container_definitions = jsonencode([{
    name             = "clamav"
    image            = "clamav/clamav:1.4"
    essential        = true
    portMappings     = [{ containerPort = 3310, protocol = "tcp" }]
    logConfiguration = local.log_config
  }])
}

resource "aws_ecs_task_definition" "gotenberg" {
  family                   = "${local.name}-gotenberg"
  requires_compatibilities = ["FARGATE"]
  network_mode             = "awsvpc"
  cpu                      = 1024
  memory                   = 2048
  execution_role_arn       = aws_iam_role.execution.arn
  container_definitions = jsonencode([{
    name      = "gotenberg"
    image     = "gotenberg/gotenberg:8"
    essential = true
    # No Chromium (only LibreOffice is used) and no outbound fetching of remote content.
    command                = ["gotenberg", "--chromium-auto-start=false", "--api-timeout=60s", "--libreoffice-disable-routes=false", "--chromium-disable-routes=true", "--webhook-disable=true"]
    portMappings           = [{ containerPort = 3000, protocol = "tcp" }]
    user                   = "gotenberg"
    readonlyRootFilesystem = true
    mountPoints            = [{ sourceVolume = "tmp", containerPath = "/tmp" }]
    logConfiguration       = local.log_config
  }])
  volume { name = "tmp" }
}

resource "aws_ecs_service" "helper" {
  for_each        = { clamav = aws_ecs_task_definition.clamav.arn, gotenberg = aws_ecs_task_definition.gotenberg.arn }
  name            = each.key
  cluster         = aws_ecs_cluster.main.id
  task_definition = each.value
  desired_count   = 2
  launch_type     = "FARGATE"
  network_configuration {
    subnets          = aws_subnet.private[*].id
    security_groups  = [aws_security_group.helpers.id]
    assign_public_ip = false
  }
  service_registries { registry_arn = aws_service_discovery_service.helper[each.key].arn }
}

# ---------- load balancer ----------
resource "aws_lb" "api" {
  #checkov:skip=CKV_AWS_150:deletion protection on in production; staging can be torn down
  #checkov:skip=CKV2_AWS_76:KnownBadInputsRuleSet (which covers Log4j) is attached in the web ACL below
  name                       = local.name
  load_balancer_type         = "application"
  internal                   = false
  subnets                    = aws_subnet.public[*].id
  security_groups            = [aws_security_group.alb.id]
  drop_invalid_header_fields = true
  enable_deletion_protection = var.environment == "production"
  access_logs {
    bucket  = aws_s3_bucket.access_logs.id
    prefix  = "alb"
    enabled = true
  }
}

resource "aws_lb_target_group" "api" {
  name                 = "${local.name}-api"
  port                 = 3000
  protocol             = "HTTP"
  target_type          = "ip"
  vpc_id               = aws_vpc.main.id
  deregistration_delay = 30
  health_check {
    path                = "/health/ready"
    healthy_threshold   = 2
    unhealthy_threshold = 3
    interval            = 10
    matcher             = "200"
  }
}

resource "aws_lb_listener" "https" {
  load_balancer_arn = aws_lb.api.arn
  port              = 443
  protocol          = "HTTPS"
  ssl_policy        = "ELBSecurityPolicy-TLS13-1-2-2021-06"
  certificate_arn   = var.certificate_arn
  default_action {
    type             = "forward"
    target_group_arn = aws_lb_target_group.api.arn
  }
}

# /metrics is for Prometheus inside the VPC, never the internet.
resource "aws_lb_listener_rule" "block_metrics" {
  listener_arn = aws_lb_listener.https.arn
  priority     = 1
  condition {
    path_pattern { values = ["/metrics", "/metrics/*"] }
  }
  action {
    type = "fixed-response"
    fixed_response {
      content_type = "text/plain"
      message_body = "Not found"
      status_code  = "404"
    }
  }
}

resource "aws_wafv2_web_acl" "api" {
  name  = local.name
  scope = "REGIONAL"
  default_action {
    allow {}
  }
  rule {
    name     = "aws-common"
    priority = 1
    override_action {
      none {}
    }
    statement {
      managed_rule_group_statement {
        vendor_name = "AWS"
        name        = "AWSManagedRulesCommonRuleSet"
        # Evidence uploads are larger than the rule set's 8 KB body limit.
        rule_action_override {
          name = "SizeRestrictions_BODY"
          action_to_use {
            count {}
          }
        }
      }
    }
    visibility_config {
      cloudwatch_metrics_enabled = true
      metric_name                = "aws-common"
      sampled_requests_enabled   = true
    }
  }
  rule {
    name     = "known-bad-inputs"
    priority = 2
    override_action {
      none {}
    }
    statement {
      managed_rule_group_statement {
        vendor_name = "AWS"
        name        = "AWSManagedRulesKnownBadInputsRuleSet"
      }
    }
    visibility_config {
      cloudwatch_metrics_enabled = true
      metric_name                = "known-bad-inputs"
      sampled_requests_enabled   = true
    }
  }
  rule {
    name     = "rate-limit-per-ip"
    priority = 3
    action {
      block {}
    }
    statement {
      rate_based_statement {
        limit              = 3000
        aggregate_key_type = "IP"
      }
    }
    visibility_config {
      cloudwatch_metrics_enabled = true
      metric_name                = "rate-limit"
      sampled_requests_enabled   = true
    }
  }
  visibility_config {
    cloudwatch_metrics_enabled = true
    metric_name                = local.name
    sampled_requests_enabled   = true
  }
}

resource "aws_cloudwatch_log_group" "waf" {
  name              = "aws-waf-logs-${local.name}" # WAF requires this prefix
  retention_in_days = 400
  kms_key_id        = aws_kms_key.platform.arn
}

resource "aws_wafv2_web_acl_logging_configuration" "api" {
  resource_arn            = aws_wafv2_web_acl.api.arn
  log_destination_configs = [aws_cloudwatch_log_group.waf.arn]
  redacted_fields {
    single_header { name = "authorization" }
  }
}

resource "aws_wafv2_web_acl_association" "api" {
  resource_arn = aws_lb.api.arn
  web_acl_arn  = aws_wafv2_web_acl.api.arn
}
