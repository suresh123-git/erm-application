import { Injectable, Module, OnModuleInit } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { Db } from '../database/db.service.js';
import { JobRunner } from '../ops/jobs.js';
import { CustomizingModule } from '../customizing/customizing.js';
import { EvidenceModule } from '../evidence/evidence.module.js';
import { IssuesModule } from '../issues/issues.js';
import { IamModule } from '../iam/iam.module.js';
import { NotificationsModule } from '../notifications/notifications.js';
import { WorkflowRegistry } from '../workflow/registry.js';
import { WorkflowModule } from '../workflow/workflow.module.js';
import { ActionService, TREATMENT_WORKFLOW } from './actions.service.js';
import { AppetiteService } from './appetite.service.js';
import { ASSESSMENT_WORKFLOW, AssessmentService } from './assessments.service.js';
import { IndicatorService } from './indicators.service.js';
import { RiskController } from './risk.controller.js';
import { RISK_WORKFLOW, RiskService } from './risks.service.js';
import { ObjectiveService, TaxonomyController, TaxonomyService } from './taxonomy.js';
import { SavedViewService, TemplateService } from './templates.service.js';

const review = (slaHours: number) => ({ approval: { stepCode: 'risk_manager_review', approverRole: 'RISK_MANAGER', slaHours } });

/** Applies date-effective configuration (CFG-01): scheduled scoring profiles, per tenant at local midnight. */
@Injectable()
class ConfigActivation {
  constructor(
    private readonly db: Db,
    private readonly jobs: JobRunner,
    private readonly assessments: AssessmentService,
  ) {}

  @Cron(process.env.CONFIG_ACTIVATION_CRON ?? '2 * * * *', { name: 'config-activation' })
  cron() {
    return this.jobs.run('config-activation', () => this.runAll());
  }

  async runAll() {
    const tenants = await this.db.global((q) => q.query<{ id: string }>("SELECT id FROM tenant WHERE status = 'active' AND move_state IS NULL"));
    let activated = 0;
    for (const t of tenants) activated += await this.db.txAs(t.id, null, (q) => this.assessments.activateDueProfiles(q));
    return { activated };
  }
}

@Module({
  imports: [IamModule, WorkflowModule, NotificationsModule, CustomizingModule, IssuesModule, EvidenceModule],
  controllers: [TaxonomyController, RiskController],
  providers: [ConfigActivation, TaxonomyService, ObjectiveService, RiskService, AssessmentService, AppetiteService, ActionService, IndicatorService, TemplateService, SavedViewService],
  exports: [RiskService, AssessmentService, AppetiteService],
})
export class RiskModule implements OnModuleInit {
  constructor(
    private readonly registry: WorkflowRegistry,
    private readonly risks: RiskService,
    private readonly assessments: AssessmentService,
    private readonly actions: ActionService,
  ) {}

  onModuleInit(): void {
    // New risks go live only after a risk manager covering their org unit approves them.
    this.registry.register({
      objectType: RISK_WORKFLOW,
      version: 1,
      initial: 'draft',
      states: { draft: {}, in_review: review(72), active: { final: true } },
      transitions: [
        { from: 'draft', action: 'submit', to: 'in_review' },
        { from: 'in_review', action: 'approve', to: 'active' },
        { from: 'in_review', action: 'reject', to: 'draft' },
        { from: 'in_review', action: 'withdraw', to: 'draft' },
      ],
    });
    for (const s of ['draft', 'in_review', 'active'] as const) {
      this.registry.onEnter(RISK_WORKFLOW, s, (q, e) => this.risks.setStatusFromWorkflow(q, e.objectId, s));
    }

    // Scores count only once approved; approval posts them to the ledger.
    this.registry.register({
      objectType: ASSESSMENT_WORKFLOW,
      version: 1,
      initial: 'draft',
      states: { draft: {}, in_review: review(72), approved: { final: true }, rejected: { final: true } },
      transitions: [
        { from: 'draft', action: 'submit', to: 'in_review' },
        { from: 'in_review', action: 'approve', to: 'approved' },
        { from: 'in_review', action: 'reject', to: 'rejected' },
        { from: 'in_review', action: 'withdraw', to: 'draft' },
      ],
    });
    this.registry.onEnter(ASSESSMENT_WORKFLOW, '*', (q, e) => this.assessments.onState(q, e.objectId, e.state));

    // Treatment decisions (especially "accept") need second-line approval.
    this.registry.register({
      objectType: TREATMENT_WORKFLOW,
      version: 1,
      initial: 'in_review',
      states: { in_review: review(120), approved: { final: true }, rejected: { final: true }, withdrawn: { final: true } },
      transitions: [
        { from: 'in_review', action: 'approve', to: 'approved' },
        { from: 'in_review', action: 'reject', to: 'rejected' },
        { from: 'in_review', action: 'withdraw', to: 'withdrawn' },
      ],
    });
    this.registry.onEnter(TREATMENT_WORKFLOW, '*', (q, e) => this.actions.onTreatmentState(q, e.objectId, e.state));
  }
}
