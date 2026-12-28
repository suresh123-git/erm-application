import { Inject, Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { JobRunner } from '../ops/jobs.js';
import { AuditService } from '../audit/audit.service.js';
import { badRequest, conflict, forbidden, notFound } from '../common/errors.js';
import { newId } from '../common/ids.js';
import { Db, Tx } from '../database/db.service.js';
import { assertDifferentActors, AuthzService, COVERS } from '../iam/authz.service.js';
import { NotificationService } from '../notifications/notifications.js';
import { Decision, findTransition, WorkflowDefinition } from './definition.js';
import { WorkflowRegistry } from './registry.js';
import { DelegationService } from './delegation.service.js';

interface Instance {
  id: string;
  definitionId: string;
  objectType: string;
  objectId: string;
  orgUnitId: string;
  state: string;
  startedBy: string;
  completedAt: Date | null;
  version: number;
}
interface Step {
  id: string;
  instanceId: string;
  stepCode: string;
  approverRoleId: string;
  decision: string | null;
  slaDueAt: Date | null;
}
const ICOLS = 'id, definition_id, object_type, object_id, org_unit_id, state, started_by, completed_at, version';

@Injectable()
export class WorkflowService {
  @Inject(JobRunner) private readonly jobs!: JobRunner;
  private readonly log = new Logger(WorkflowService.name);

  constructor(
    private readonly db: Db,
    private readonly registry: WorkflowRegistry,
    private readonly authz: AuthzService,
    private readonly audit: AuditService,
    private readonly notifications: NotificationService,
    private readonly delegations: DelegationService,
  ) {}

  /** Starts a workflow for a business object. Only one open instance per object is allowed. */
  async start(q: Tx, actor: string, input: { objectType: string; objectId: string; orgUnitId: string }): Promise<Instance> {
    const def = this.definition(input.objectType);
    const defId = await this.ensureDefinition(q, def);
    if (await q.one('SELECT 1 FROM workflow_instance WHERE object_type = $1 AND object_id = $2 AND completed_at IS NULL', [input.objectType, input.objectId])) {
      throw conflict('workflow_open', 'This record already has an open workflow');
    }
    const id = newId();
    const inst = (await q.one<Instance>(
      `INSERT INTO workflow_instance (tenant_id, id, definition_id, object_type, object_id, org_unit_id, state, started_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING ${ICOLS}`,
      [q.tenantId, id, defId, input.objectType, input.objectId, input.orgUnitId, def.initial, actor],
    ))!;
    await this.audit.record(q, { objectType: 'WORKFLOW_INSTANCE', objectId: id, action: 'create', after: { state: inst.state, objectType: inst.objectType, objectId: inst.objectId } });
    await this.enterState(q, def, inst, actor, null);
    return inst;
  }

  /** A requester's own action, such as submit or withdraw. Approvals go through decide(). */
  async act(q: Tx, actor: string, instanceId: string, action: string, comment?: string): Promise<Instance> {
    const inst = await this.lockInstance(q, instanceId);
    if (inst.startedBy !== actor) throw forbidden('Only the requester can perform this action');
    if (action === 'approve' || action === 'reject') throw badRequest('use_decision', 'Approve or reject through the approval step');
    const def = this.definition(inst.objectType);
    if (def.states[inst.state]?.approval) {
      await q.query(
        "UPDATE approval_step SET decision = 'cancelled', decided_by = $2, decided_at = now(), comment = $3 WHERE instance_id = $1 AND decision IS NULL",
        [inst.id, actor, comment ?? null],
      );
    }
    return this.transition(q, def, inst, action, actor);
  }

  /** An approver decides an open step. The requester can never approve their own request. */
  async decide(q: Tx, actor: string, stepId: string, decision: Decision, comment?: string): Promise<Instance> {
    const step = await q.one<Step>(
      'SELECT id, instance_id, step_code, approver_role_id, decision, sla_due_at FROM approval_step WHERE id = $1 FOR UPDATE',
      [stepId],
    );
    if (!step) throw notFound('Approval step');
    if (step.decision) throw conflict('step_decided', 'This step has already been decided');
    const inst = await this.lockInstance(q, step.instanceId);
    assertDifferentActors(inst.startedBy, actor, 'you cannot approve your own request');
    const holders = await this.authz.roleHolders(q, step.approverRoleId, inst.orgUnitId);
    let onBehalfOf: string | null = null;
    if (!holders.includes(actor)) {
      // A delegate may decide for an absent holder, but never for the requester themselves.
      const covering = (await this.delegations.onBehalfOf(q, actor, step.approverRoleId, holders)).filter((d) => d !== inst.startedBy);
      if (!covering.length) throw forbidden('You do not hold the approver role for this org unit');
      onBehalfOf = covering[0]!;
    }
    await q.query('UPDATE approval_step SET decision = $2, decided_by = $3, decided_at = now(), comment = $4, on_behalf_of = $5 WHERE id = $1', [
      step.id,
      decision,
      actor,
      comment ?? null,
      onBehalfOf,
    ]);
    if (onBehalfOf) {
      await this.audit.record(q, { objectType: 'WORKFLOW_INSTANCE', objectId: inst.id, action: 'update', before: null, after: { stepId: step.id, decidedBy: actor, onBehalfOf } });
    }
    const next = await this.transition(q, this.definition(inst.objectType), inst, decision, actor);
    await this.notifications.notify(q, [inst.startedBy], 'approval.decided', {
      instanceId: inst.id, objectType: inst.objectType, objectId: inst.objectId, decision, state: next.state,
    });
    return next;
  }

  async get(q: Tx, id: string) {
    const inst = await q.one<Instance>(`SELECT ${ICOLS} FROM workflow_instance WHERE id = $1`, [id]);
    if (!inst) throw notFound('Workflow instance');
    const steps = await q.query(
      `SELECT s.id, s.step_code, r.code AS approver_role, s.decision, s.decided_by, s.decided_at, s.comment, s.sla_due_at, s.escalated_at, s.created_at
         FROM approval_step s JOIN role r ON r.tenant_id = s.tenant_id AND r.id = s.approver_role_id
        WHERE s.instance_id = $1 ORDER BY s.created_at`,
      [id],
    );
    return { ...inst, steps };
  }

  /** Steps waiting for this user, plus the user's own open requests. */
  async inbox(q: Tx, userId: string) {
    const approvals = await q.query(
      `SELECT st.id AS step_id, st.step_code, st.sla_due_at, st.escalated_at, st.created_at,
              wi.id AS instance_id, wi.object_type, wi.object_id, wi.state, wi.org_unit_id, wi.started_by,
              (SELECT d.delegator_id FROM approval_delegation d
                WHERE d.delegate_id = $1 AND d.revoked_at IS NULL AND now() BETWEEN d.valid_from AND d.valid_to
                  AND (d.role_id IS NULL OR d.role_id = st.approver_role_id) AND d.delegator_id <> wi.started_by
                  AND NOT EXISTS (SELECT 1 FROM user_role ur JOIN org_unit s ON s.tenant_id = ur.tenant_id AND s.id = ur.scope_org_id
                                    JOIN org_unit t ON t.tenant_id = ur.tenant_id AND t.id = wi.org_unit_id
                                   WHERE ur.user_id = $1 AND ur.role_id = st.approver_role_id AND ${COVERS})
                  AND EXISTS (SELECT 1 FROM user_role ur JOIN org_unit s ON s.tenant_id = ur.tenant_id AND s.id = ur.scope_org_id
                                JOIN org_unit t ON t.tenant_id = ur.tenant_id AND t.id = wi.org_unit_id
                               WHERE ur.user_id = d.delegator_id AND ur.role_id = st.approver_role_id AND ${COVERS})
                LIMIT 1) AS on_behalf_of,
              sub.risk_id AS subject_risk_id,
              COALESCE((SELECT r.title FROM risk r WHERE r.tenant_id = wi.tenant_id AND r.id = sub.risk_id),
                       (SELECT b.period FROM report_snapshot b WHERE b.tenant_id = wi.tenant_id AND b.id = wi.object_id)) AS object_title
         FROM approval_step st
         JOIN workflow_instance wi ON wi.tenant_id = st.tenant_id AND wi.id = st.instance_id
         -- the risk a step is about, so approvers see which record they are deciding on
         LEFT JOIN LATERAL (SELECT CASE wi.object_type
                                     WHEN 'RISK' THEN wi.object_id
                                     WHEN 'RISK_ASSESSMENT' THEN (SELECT a.risk_id FROM assessment a WHERE a.tenant_id = wi.tenant_id AND a.id = wi.object_id)
                                     WHEN 'RISK_TREATMENT' THEN (SELECT t.risk_id FROM risk_treatment t WHERE t.tenant_id = wi.tenant_id AND t.id = wi.object_id)
                                   END AS risk_id) sub ON true
        WHERE st.decision IS NULL AND wi.started_by <> $1
          AND (EXISTS (SELECT 1 FROM user_role ur
                        JOIN org_unit s ON s.tenant_id = ur.tenant_id AND s.id = ur.scope_org_id
                        JOIN org_unit t ON t.tenant_id = ur.tenant_id AND t.id = wi.org_unit_id
                       WHERE ur.user_id = $1 AND ur.role_id = st.approver_role_id AND ${COVERS})
            -- or as a delegate of a holder, unless that holder started the request
            OR EXISTS (SELECT 1 FROM approval_delegation d
                         JOIN user_role ur ON ur.tenant_id = d.tenant_id AND ur.user_id = d.delegator_id AND ur.role_id = st.approver_role_id
                         JOIN org_unit s ON s.tenant_id = ur.tenant_id AND s.id = ur.scope_org_id
                         JOIN org_unit t ON t.tenant_id = ur.tenant_id AND t.id = wi.org_unit_id
                        WHERE d.delegate_id = $1 AND d.revoked_at IS NULL AND now() BETWEEN d.valid_from AND d.valid_to
                          AND (d.role_id IS NULL OR d.role_id = st.approver_role_id) AND d.delegator_id <> wi.started_by AND ${COVERS}))
        ORDER BY st.sla_due_at NULLS LAST, st.created_at`,
      [userId],
    );
    const myRequests = await q.query(
      `SELECT ${ICOLS}, started_at FROM workflow_instance WHERE started_by = $1 AND completed_at IS NULL ORDER BY started_at DESC`,
      [userId],
    );
    return { approvals, myRequests };
  }

  /** Scheduled entry point: runs on one server per slot (JobRunner). */
  @Cron(process.env.SLA_SWEEP_CRON ?? '*/5 * * * *', { name: 'workflow-sla-sweep' })
  cron_sweepOverdue() {
    return this.jobs.run('workflow-sla-sweep', () => this.sweepOverdue(), { leaseSeconds: 900 });
  }

  /** Marks overdue steps as escalated and tells approvers and requester. Runs on a schedule. */
  async sweepOverdue(): Promise<number> {
    const tenants = await this.db.global((q) => q.query<{ id: string }>("SELECT id FROM tenant WHERE status = 'active' AND move_state IS NULL"));
    let escalated = 0;
    for (const t of tenants) {
      try {
        escalated += await this.db.txAs(t.id, null, async (q) => {
          const due = await q.query<Step & { orgUnitId: string; startedBy: string; objectType: string; objectId: string }>(
            `SELECT st.id, st.instance_id, st.step_code, st.approver_role_id, wi.org_unit_id, wi.started_by, wi.object_type, wi.object_id
               FROM approval_step st JOIN workflow_instance wi ON wi.tenant_id = st.tenant_id AND wi.id = st.instance_id
              WHERE st.decision IS NULL AND st.escalated_at IS NULL AND st.sla_due_at < now()
              FOR UPDATE OF st SKIP LOCKED`,
          );
          for (const s of due) {
            await q.query('UPDATE approval_step SET escalated_at = now() WHERE id = $1', [s.id]);
            const holders = await this.authz.roleHolders(q, s.approverRoleId, s.orgUnitId);
            await this.notifications.notify(q, [...holders, s.startedBy], 'approval.overdue', {
              stepId: s.id, instanceId: s.instanceId, objectType: s.objectType, objectId: s.objectId,
            });
          }
          return due.length;
        });
      } catch (err) {
        this.log.error({ msg: 'sla sweep failed', tenantId: t.id, err: (err as Error).message });
      }
    }
    return escalated;
  }

  private definition(objectType: string): WorkflowDefinition {
    const def = this.registry.get(objectType);
    if (!def) throw badRequest('workflow_undefined', `No workflow is defined for ${objectType}`);
    return def;
  }

  private async ensureDefinition(q: Tx, def: WorkflowDefinition): Promise<string> {
    await q.query(
      `INSERT INTO workflow_def (tenant_id, id, object_type, version, definition_json) VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (tenant_id, object_type, version) DO NOTHING`,
      [q.tenantId, newId(), def.objectType, def.version, def],
    );
    return (await q.one<{ id: string }>('SELECT id FROM workflow_def WHERE object_type = $1 AND version = $2', [def.objectType, def.version]))!.id;
  }

  private async lockInstance(q: Tx, id: string): Promise<Instance> {
    const inst = await q.one<Instance>(`SELECT ${ICOLS} FROM workflow_instance WHERE id = $1 FOR UPDATE`, [id]);
    if (!inst) throw notFound('Workflow instance');
    if (inst.completedAt) throw conflict('workflow_completed', 'This workflow has already finished');
    return inst;
  }

  /** Open workflow for a business object, if any. */
  openFor(q: Tx, objectType: string, objectId: string) {
    return q.one<Instance>(`SELECT ${ICOLS} FROM workflow_instance WHERE object_type = $1 AND object_id = $2 AND completed_at IS NULL`, [objectType, objectId]);
  }

  private async transition(q: Tx, def: WorkflowDefinition, inst: Instance, action: string, actor: string): Promise<Instance> {
    const t = findTransition(def, inst.state, action);
    if (!t) throw conflict('invalid_transition', `Action ${action} is not allowed in state ${inst.state}`);
    const final = !!def.states[t.to]?.final;
    const next = (await q.one<Instance>(
      `UPDATE workflow_instance SET state = $2, version = version + 1, completed_at = CASE WHEN $3 THEN now() END
        WHERE id = $1 RETURNING ${ICOLS}`,
      [inst.id, t.to, final],
    ))!;
    await this.audit.record(q, { objectType: 'WORKFLOW_INSTANCE', objectId: inst.id, action: 'transition', before: { state: inst.state }, after: { state: next.state, lastAction: action } });
    await this.enterState(q, def, next, actor, action);
    return next;
  }

  private async enterState(q: Tx, def: WorkflowDefinition, inst: Instance, actor: string | null, action: string | null): Promise<void> {
    for (const hook of this.registry.hooksFor(inst.objectType, inst.state)) {
      await hook(q, {
        instanceId: inst.id, objectType: inst.objectType, objectId: inst.objectId, orgUnitId: inst.orgUnitId,
        state: inst.state, startedBy: inst.startedBy, actorId: actor, action,
      });
    }
    const approval = def.states[inst.state]?.approval;
    if (!approval) return;
    const role = await q.one<{ id: string }>('SELECT id FROM role WHERE code = $1', [approval.approverRole]);
    if (!role) throw badRequest('approver_role_missing', `Role ${approval.approverRole} is not configured in this tenant`);
    const stepId = newId();
    await q.query(
      `INSERT INTO approval_step (tenant_id, id, instance_id, step_code, approver_role_id, sla_due_at)
       VALUES ($1, $2, $3, $4, $5, now() + make_interval(hours => $6))`,
      [q.tenantId, stepId, inst.id, approval.stepCode, role.id, approval.slaHours],
    );
    const holders = (await this.authz.roleHolders(q, role.id, inst.orgUnitId)).filter((u) => u !== inst.startedBy);
    const delegates = (await this.delegations.delegatesOf(q, holders, role.id)).filter((u) => u !== inst.startedBy);
    await this.notifications.notify(q, [...holders, ...delegates], 'approval.requested', {
      stepId, instanceId: inst.id, objectType: inst.objectType, objectId: inst.objectId,
    });
  }
}
