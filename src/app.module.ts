import { MiddlewareConsumer, Module, NestModule } from '@nestjs/common';
import { APP_FILTER, APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { ScheduleModule } from '@nestjs/schedule';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import { AuditModule } from './audit/audit.module.js';
import { APP_CONFIG, AppConfig } from './common/config.js';
import { IdempotencyInterceptor } from './common/idempotency.interceptor.js';
import { ProblemFilter } from './common/problem.filter.js';
import { RequestContextMiddleware } from './common/request-context.middleware.js';
import { CustomizingModule } from './customizing/customizing.js';
import { DatabaseModule } from './database/database.module.js';
import { HttpMetricsMiddleware } from './ops/http-metrics.middleware.js';
import { OpsModule } from './ops/ops.module.js';
import { WorkModule } from './work/work.module.js';
import { ScimModule } from './scim/scim.module.js';
import { TransportModule } from './transport/transport.module.js';
import { EnterpriseModule } from './enterprise/enterprise.module.js';
import { ProjectsModule } from './projects/projects.module.js';
import { EsgModule } from './esg/esg.module.js';
import { MobileModule } from './mobile/mobile.module.js';
import { TprmModule } from './tprm/tprm.module.js';
import { BcmModule } from './bcm/bcm.module.js';
import { CyberModule } from './cyber/cyber.module.js';
import { InternalAuditModule } from './internal-audit/internal-audit.module.js';
import { PolicyModule } from './policy/policy.module.js';
import { QuantModule } from './quant/quant.module.js';
import { RiskGraphModule } from './risk-graph/risk-graph.module.js';
import { AnalyticsModule } from './analytics/analytics.module.js';
import { AiModule } from './ai/ai.module.js';
import { RateLimitInterceptor } from './ops/rate-limit.interceptor.js';
import { IamModule } from './iam/iam.module.js';
import { NotificationsModule } from './notifications/notifications.js';
import { RiskModule } from './risk/risk.module.js';
import { IncidentsModule } from './incidents/incidents.module.js';
import { ReportingModule } from './reporting/reporting.module.js';
import { IntegrationModule } from './integration/integration.module.js';
import { ImportsModule } from './imports/imports.module.js';
import { ControlsModule } from './controls/controls.module.js';
import { EvidenceModule } from './evidence/evidence.module.js';
import { IssuesModule } from './issues/issues.js';
import { TenancyModule } from './tenancy/tenancy.module.js';
import { OperatorModule } from './tenancy/operator.controller.js';
import { WorkflowModule } from './workflow/workflow.module.js';

@Module({})
export class AppModule implements NestModule {
  static forRoot(config: AppConfig, opts: { schedule?: boolean } = {}) {
    return {
      module: AppModule,
      global: true,
      imports: [
        ThrottlerModule.forRoot([{ ttl: 60_000, limit: config.RATE_LIMIT_IP_PER_MIN }]),
        ...(opts.schedule === false ? [] : [ScheduleModule.forRoot()]),
        DatabaseModule,
        OpsModule,
        AuditModule,
        IamModule,
        OperatorModule,
        TenancyModule,
        CustomizingModule,
        NotificationsModule,
        WorkflowModule,
        RiskModule,
        IssuesModule,
        EvidenceModule,
        ControlsModule, IncidentsModule, ReportingModule, IntegrationModule, ImportsModule, WorkModule, ScimModule, TransportModule, TprmModule, BcmModule, CyberModule, InternalAuditModule, PolicyModule, QuantModule, RiskGraphModule, AnalyticsModule, AiModule, EnterpriseModule, ProjectsModule, EsgModule, MobileModule,
      ],
      providers: [
        { provide: APP_CONFIG, useValue: config },
        // Throttling runs before authentication (the auth guard is registered by IamModule).
        { provide: APP_GUARD, useClass: ThrottlerGuard },
        { provide: APP_FILTER, useClass: ProblemFilter },
        // Rate limits run before idempotency, so replays of a stored response still count.
        { provide: APP_INTERCEPTOR, useClass: RateLimitInterceptor },
        { provide: APP_INTERCEPTOR, useClass: IdempotencyInterceptor },
      ],
      exports: [APP_CONFIG],
    };
  }

  configure(consumer: MiddlewareConsumer): void {
    consumer.apply(RequestContextMiddleware, HttpMetricsMiddleware).forRoutes('*path');
  }
}
