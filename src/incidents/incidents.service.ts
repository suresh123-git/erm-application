import { Inject, Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { JobRunner } from '../ops/jobs.js';
import { z } from 'zod';
import { AuditService } from '../audit/audit.service.js';
import { SecurityEventService } from '../audit/security-event.service.js';
import { badRequest, conflict, notFound, preconditionFailed } from '../common/errors.js';
import { newId } from '../common/ids.js';
import { Db, Tx } from '../database/db.service.js';
import { NumberRangeService } from '../customizing/customizing.js';
import { AuthzService, coversOrg } from '../iam/authz.service.js';
import { IssueService } from '../issues/issues.js';
import { NotificationService } from '../notifications/notifications.js';

const severity = z.enum(['low', 'medium', 'high', 'critical']);
const SEV_RANK = { low: 0, medium: 1, high: 2, critical: 3 } as const;
const notFuture = (v: string) => Date.parse(v) <= Date.now() + 60_000;

export const intakeInput = z
  .object({
    title: z.string().trim().min(3).max(300),
    description: z.string().max(8000).optional(),
    orgUnitId: z.string().uuid().optional(),
    occurredAt: z.iso.datetime({ offset: true }).refine(notFuture, 'Cannot be in the future').optional(),
    detectedAt: z.iso.datetime({ offset: true }).refine(notFuture, 'Cannot be in the future').optional(),
    awareAt: z.iso.datetime({ offset: true }).refine(notFuture, 'Cannot be in the future').optional(),
    cyber: z.boolean().default(false),
    personalDataInvolved: z.boolean().default(false),
  })
  .refine((i) => !i.occurredAt || !i.detectedAt || i.occurredAt <= i.detectedAt, { message: 'occurredAt must not be after detectedAt', path: ['occurredAt'] });
export const triageInput = z.object({
  severity: severity.optional(),
  categoryId: z.string().uuid().optional(),
  cyber: z.boolean().optional(),
  personalDataInvolved: z.boolean().optional(),
  handlerId: z.string().uuid().optional(),
  status: z.enum(['triaged', 'investigating']).optional(),
  rootCause: z.string().trim().max(8000).optional(),
  rootCauseCategory: z.enum(['people', 'process', 'systems', 'external']).optional(),
});
export const linkInput = z.object({ linkedType: z.enum(['risk', 'control']), linkedId: z.string().uuid(), role: z.enum(['realised', 'failed', 'related']) });
export const lossInput = z.object({
  entryType: z.enum(['gross_loss', 'recovery', 'insurance_recovery', 'provision', 'provision_release']),
  amount: z.number().positive().max(1e15),
  currency: z.string().regex(/^[A-Z]{3}$/),
  bookedOn: z.iso.date(),
  glRef: z.string().max(100).optional(),
  note: z.string().max(2000).optional(),
});
export const clockSubmit = z.object({ submittedAt: z.iso.datetime({ offset: true }).optional(), submissionRef: z.string().trim().min(1).max(200) });
export const clockNotRequired = z.object({ reason: z.string().trim().min(10).max(2000) });

interface Incident {
  id: string; incidentNo: string; title: string; orgUnitId: string; reportedBy: string; handlerId: string | null; severity: keyof typeof SEV_RANK;
  cyber: boolean; personalDataInvolved: boolean; status: string; awareAt: Date; rootCause: string | null; version: number;
}
const COLS = 'i.id, i.incident_no, i.title, i.description, i.occurred_at, i.detected_at, i.aware_at, i.reported_by, i.org_unit_id, i.category_id, i.severity, i.cyber, i.personal_data_involved, i.status, i.handler_id, i.root_cause, i.root_cause_category, i.closed_at, i.version';

@Injectable()
export class IncidentService {
  @Inject(JobRunner) private readonly jobs!: JobRunner;
  private readonly log = new Logger(IncidentService.name);
  constructor(
    private readonly db: Db,
    private readonly audit: AuditService,
    private readonly events: SecurityEventService,
    private readonly authz: AuthzService,
    private readonly ranges: NumberRangeService,
    private readonly issues: IssueService,
    private readonly notifications: NotificationService,
  ) {}

  /** Users who handle incidents for an org unit: risk managers and compliance officers covering it. */
  private async responders(q: Tx, orgUnitId: string): Promise<string[]> {
    const roles = await q.query<{ id: string }>("SELECT id FROM role WHERE code IN ('RISK_MANAGER', 'COMPLIANCE_OFFICER', 'CRO')");
    const out = new Set<string>();
    for (const r of roles) for (const u of await this.authz.roleHolders(q, r.id, orgUnitId)) out.add(u);
    return [...out];
  }

  /**
   * Intake for any employee. Awareness defaults to now, so regulator clocks start the moment the
   * organisation knows, not when someone gets round to triage.
   */
  async intake(q: Tx, actor: string, input: z.infer<typeof intakeInput>) {
    await this.authz.assert(q, actor, 'INCIDENT', 'CREATE');
    const orgUnitId = input.orgUnitId ?? (await q.one<{ orgUnitId: string }>('SELECT org_unit_id FROM app_user WHERE id = $1', [actor]))!.orgUnitId;
    if (!(await q.one('SELECT 1 FROM org_unit WHERE id = $1', [orgUnitId]))) throw badRequest('invalid_org_unit', 'The org unit does not exist');
    const now = new Date().toISOString();
    const aware = input.awareAt ?? now;
    const detected = input.detectedAt ?? aware;
    if (detected > aware) throw badRequest('validation_failed', 'detectedAt must not be after awareAt');
    const id = newId();
    const no = await this.ranges.next(q, 'INCIDENT');
    await q.query(
      `INSERT INTO incident (tenant_id, id, incident_no, title, description, occurred_at, detected_at, aware_at, reported_by, org_unit_id, cyber, personal_data_involved)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
      [q.tenantId, id, no, input.title, input.description ?? null, input.occurredAt ?? null, detected, aware, actor, orgUnitId, input.cyber, input.personalDataInvolved],
    );
    const inc = (await q.one<Incident>(`SELECT ${COLS} FROM incident i WHERE i.id = $1`, [id]))!;
    await this.audit.record(q, { objectType: 'INCIDENT', objectId: id, action: 'create', after: { ...inc } });
    const clocks = await this.startClocks(q, inc);
    await this.notifications.notify(q, (await this.responders(q, orgUnitId)).filter((u) => u !== actor), 'incident.reported', {
      incidentId: id, incidentNo: no, title: input.title, cyber: input.cyber, personalDataInvolved: input.personalDataInvolved, clocks: clocks.length,
    });
    return { id, incidentNo: no, status: 'reported', awareAt: inc.awareAt, regulatoryClocks: clocks };
  }

  /** A reporter's own incidents, with only the fields a reporter needs. */
  /** Loss event register: each incident with booked losses, per currency, for incidents the user can see. */
  losses(q: Tx, user: string, f: { from?: string; to?: string }) {
    return q.query(
      `SELECT v.id, v.incident_no, i.title, v.org_unit_id, v.category_id, v.severity, v.status, v.detected_at, v.currency,
              coalesce(v.gross, 0) AS gross, coalesce(v.recovered, 0) AS recovered, v.net, v.open_provision,
              (SELECT max(l.booked_on) FROM loss_entry l WHERE l.tenant_id = v.tenant_id AND l.incident_id = v.id) AS last_booked_on
         FROM v_comp_incident_loss v JOIN incident i ON i.tenant_id = v.tenant_id AND i.id = v.id
        WHERE ${coversOrg('INCIDENT', 'DISPLAY', 'v.org_unit_id', '$1')}
          AND ($2::date IS NULL OR v.detected_at >= $2::date) AND ($3::date IS NULL OR v.detected_at < $3::date + 1)
        ORDER BY v.detected_at DESC, v.incident_no, v.currency LIMIT 2000`,
      [user, f.from ?? null, f.to ?? null],
    );
  }

  mine(q: Tx, actor: string) {
    return q.query('SELECT id, incident_no, title, status, severity, detected_at, aware_at FROM incident WHERE reported_by = $1 ORDER BY aware_at DESC', [actor]);
  }

  async get(q: Tx, user: string, id: string): Promise<Incident> {
    const i = await q.one<Incident>(`SELECT ${COLS} FROM incident i WHERE i.id = $1 AND ${coversOrg('INCIDENT', 'DISPLAY', 'i.org_unit_id', '$2')}`, [id, user]);
    if (!i) throw notFound('Incident');
    return i;
  }

  async detail(q: Tx, user: string, id: string) {
    const incident = await this.get(q, user, id);
    const links = await q.query('SELECT linked_type, linked_id, link_role FROM incident_link WHERE incident_id = $1', [id]);
    const clocks = await this.clocks(q, id);
    const losses = await q.query('SELECT id, entry_type, amount, currency, booked_on, gl_ref, note, created_by, created_at FROM loss_entry WHERE incident_id = $1 ORDER BY booked_on, created_at', [id]);
    const totals = await q.query('SELECT currency, gross, recovered, net, open_provision FROM v_comp_incident_loss WHERE id = $1 ORDER BY currency', [id]);
    return { incident, links, clocks, losses, totals };
  }

  list(q: Tx, user: string, f: { status?: string; open?: boolean }) {
    return q.query(
      `SELECT ${COLS},
              (SELECT min(c.due_at) FROM regulatory_clock c WHERE c.tenant_id = i.tenant_id AND c.incident_id = i.id AND c.status = 'pending') AS next_due_at
         FROM incident i WHERE ${coversOrg('INCIDENT', 'DISPLAY', 'i.org_unit_id', '$1')}
          AND ($2::text IS NULL OR i.status = $2) AND (NOT $3 OR i.status <> 'closed')
        ORDER BY i.aware_at DESC LIMIT 500`,
      [user, f.status ?? null, f.open ?? false],
    );
  }

  async triage(q: Tx, actor: string, id: string, version: number, input: z.infer<typeof triageInput>) {
    const before = await this.get(q, actor, id);
    await this.authz.assert(q, actor, 'INCIDENT', 'CHANGE', { orgUnitId: before.orgUnitId });
    if (before.status === 'closed') throw conflict('incident_closed', 'A closed incident cannot change');
    const row = await q.one(
      `UPDATE incident SET severity = coalesce($3, severity), category_id = coalesce($4, category_id), cyber = coalesce($5, cyber),
              personal_data_involved = coalesce($6, personal_data_involved), handler_id = coalesce($7, handler_id),
              status = coalesce($8, CASE WHEN status = 'reported' THEN 'triaged' ELSE status END),
              root_cause = coalesce($9, root_cause), root_cause_category = coalesce($10, root_cause_category), version = version + 1, updated_at = now()
        WHERE id = $1 AND version = $2 RETURNING id`,
      [id, version, input.severity ?? null, input.categoryId ?? null, input.cyber ?? null, input.personalDataInvolved ?? null, input.handlerId ?? null, input.status ?? null, input.rootCause ?? null, input.rootCauseCategory ?? null],
    );
    if (!row) throw preconditionFailed();
    const after = await this.get(q, actor, id);
    await this.audit.record(q, { objectType: 'INCIDENT', objectId: id, action: 'update', before: { ...before }, after: { ...after } });
    // New facts (cyber, personal data, higher severity) can start more clocks; existing clocks never disappear.
    const added = await this.startClocks(q, after);
    if (input.handlerId && input.handlerId !== before.handlerId) await this.notifications.notify(q, [input.handlerId], 'incident.assigned', { incidentId: id, incidentNo: after.incidentNo });
    return { ...(await this.detail(q, actor, id)), newClocks: added };
  }

  async link(q: Tx, actor: string, id: string, input: z.infer<typeof linkInput>) {
    const inc = await this.get(q, actor, id);
    await this.authz.assert(q, actor, 'INCIDENT', 'CHANGE', { orgUnitId: inc.orgUnitId });
    const target = await q.one<{ ownerId: string; no: string }>(
      input.linkedType === 'risk' ? 'SELECT owner_id, risk_no AS no FROM risk WHERE id = $1' : 'SELECT owner_id, control_no AS no FROM control WHERE id = $1',
      [input.linkedId],
    );
    if (!target) throw notFound(input.linkedType);
    await q.query(
      `INSERT INTO incident_link (tenant_id, incident_id, linked_type, linked_id, link_role) VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (tenant_id, incident_id, linked_type, linked_id) DO UPDATE SET link_role = EXCLUDED.link_role`,
      [q.tenantId, id, input.linkedType, input.linkedId, input.role],
    );
    await this.audit.record(q, { objectType: 'INCIDENT', objectId: id, action: 'update', before: null, after: { [`${input.linkedType}:${target.no}`]: input.role } });
    await this.notifications.notify(q, [target.ownerId], `incident.linked_${input.linkedType}`, { incidentId: id, incidentNo: inc.incidentNo, role: input.role, [`${input.linkedType}No`]: target.no });
    return this.detail(q, actor, id);
  }

  async addLoss(q: Tx, actor: string, id: string, input: z.infer<typeof lossInput>) {
    const inc = await this.get(q, actor, id);
    await this.authz.assert(q, actor, 'INCIDENT', 'LOSS', { orgUnitId: inc.orgUnitId });
    const lid = newId();
    await q.query(
      `INSERT INTO loss_entry (tenant_id, id, incident_id, entry_type, amount, currency, booked_on, gl_ref, note, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
      [q.tenantId, lid, id, input.entryType, input.amount, input.currency, input.bookedOn, input.glRef ?? null, input.note ?? null, actor],
    );
    await this.audit.record(q, { objectType: 'INCIDENT', objectId: id, action: 'update', before: null, after: { [`loss:${lid}`]: `${input.entryType} ${input.amount} ${input.currency}` } });
    return this.detail(q, actor, id);
  }

  async raiseIssue(q: Tx, actor: string, id: string, input: { title: string; severity: z.infer<typeof severity>; ownerId: string }) {
    const inc = await this.get(q, actor, id);
    await this.authz.assert(q, actor, 'INCIDENT', 'CHANGE', { orgUnitId: inc.orgUnitId });
    return this.issues.raise(q, { sourceType: 'incident', sourceId: id, title: input.title, description: `Raised from ${inc.incidentNo}: ${inc.title}`, severity: input.severity, orgUnitId: inc.orgUnitId, ownerId: input.ownerId });
  }

  /** Closing needs a root cause and every regulator clock resolved (submitted or explicitly not required). */
  async close(q: Tx, actor: string, id: string) {
    const inc = await this.get(q, actor, id);
    await this.authz.assert(q, actor, 'INCIDENT', 'CHANGE', { orgUnitId: inc.orgUnitId });
    if (inc.status === 'closed') throw conflict('incident_closed', 'Already closed');
    if (!inc.rootCause) throw badRequest('root_cause_required', 'Record a root cause before closing');
    const pending = await q.query<{ ruleCode: string }>("SELECT rule_code FROM regulatory_clock WHERE incident_id = $1 AND status = 'pending'", [id]);
    if (pending.length) throw conflict('clocks_pending', `Resolve regulator reporting first: ${pending.map((p) => p.ruleCode).join(', ')}`);
    await q.query("UPDATE incident SET status = 'closed', closed_at = now(), version = version + 1, updated_at = now() WHERE id = $1", [id]);
    await this.audit.record(q, { objectType: 'INCIDENT', objectId: id, action: 'update', before: { status: inc.status }, after: { status: 'closed' } });
    return this.detail(q, actor, id);
  }

  // ---------- regulator clocks ----------
  /** Starts every applicable clock not already running, timed from awareness. Returns the new ones. */
  async startClocks(q: Tx, inc: Pick<Incident, 'id' | 'orgUnitId' | 'cyber' | 'personalDataInvolved' | 'severity' | 'awareAt'>) {
    const rules = await q.query<{ id: string; code: string; regulator: string; hours: number; whenCyber: boolean; whenPersonal: boolean; minSeverity: keyof typeof SEV_RANK | null; entityTypes: string[] }>(
      'SELECT id, code, regulator, hours, when_cyber, when_personal, min_severity, entity_types FROM regulator_rule WHERE active',
    );
    const types = new Set(
      (await q.query<{ t: string }>(
        `SELECT DISTINCT unnest(x.entity_types) AS t FROM org_unit x WHERE (SELECT path FROM org_unit WHERE id = $1) LIKE x.path || '%'`,
        [inc.orgUnitId],
      )).map((r) => r.t),
    );
    const started = [];
    for (const r of rules) {
      if (r.whenCyber && !inc.cyber) continue;
      if (r.whenPersonal && !inc.personalDataInvolved) continue;
      if (r.minSeverity && SEV_RANK[inc.severity] < SEV_RANK[r.minSeverity]) continue;
      if (r.entityTypes.length && !r.entityTypes.some((t) => types.has(t))) continue;
      const row = await q.one<{ id: string; dueAt: Date }>(
        `INSERT INTO regulatory_clock (tenant_id, id, incident_id, rule_id, regulator, rule_code, due_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7::timestamptz + make_interval(hours => $8)) ON CONFLICT (tenant_id, incident_id, rule_id) DO NOTHING RETURNING id, due_at`,
        [q.tenantId, newId(), inc.id, r.id, r.regulator, r.code, inc.awareAt, r.hours],
      );
      if (row) {
        started.push({ id: row.id, ruleCode: r.code, regulator: r.regulator, dueAt: row.dueAt });
        await this.audit.record(q, { objectType: 'INCIDENT', objectId: inc.id, action: 'update', before: null, after: { [`clock:${r.code}`]: new Date(row.dueAt).toISOString() } });
      }
    }
    return started;
  }

  clocks(q: Tx, incidentId: string) {
    return q.query(
      `SELECT c.id, c.regulator, c.rule_code, r.description, c.due_at, c.submitted_at, c.submission_ref, c.reason,
              CASE WHEN c.status = 'pending' AND c.due_at < now() THEN 'overdue' ELSE c.status END AS status,
              round(extract(epoch FROM (c.due_at - now())) / 3600.0, 2)::float AS hours_left
         FROM regulatory_clock c JOIN regulator_rule r ON r.tenant_id = c.tenant_id AND r.id = c.rule_id
        WHERE c.incident_id = $1 ORDER BY c.due_at`,
      [incidentId],
    );
  }

  private async clockFor(q: Tx, actor: string, clockId: string) {
    const c = await q.one<{ id: string; incidentId: string; status: string; ruleCode: string; dueAt: Date }>('SELECT id, incident_id, status, rule_code, due_at FROM regulatory_clock WHERE id = $1 FOR UPDATE', [clockId]);
    if (!c) throw notFound('Regulatory clock');
    const inc = await this.get(q, actor, c.incidentId);
    await this.authz.assert(q, actor, 'INCIDENT', 'REGULATORY', { orgUnitId: inc.orgUnitId });
    if (c.status !== 'pending') throw conflict('clock_resolved', 'This clock is already resolved');
    return c;
  }

  async submitClock(q: Tx, actor: string, clockId: string, input: z.infer<typeof clockSubmit>) {
    const c = await this.clockFor(q, actor, clockId);
    const at = input.submittedAt ?? new Date().toISOString();
    await q.query("UPDATE regulatory_clock SET status = 'submitted', submitted_at = $2, submission_ref = $3, decided_by = $4 WHERE id = $1", [clockId, at, input.submissionRef, actor]);
    const late = Date.parse(at) > new Date(c.dueAt).getTime();
    await this.audit.record(q, { objectType: 'INCIDENT', objectId: c.incidentId, action: 'update', before: { [`clock:${c.ruleCode}`]: 'pending' }, after: { [`clock:${c.ruleCode}`]: late ? 'submitted_late' : 'submitted', ref: input.submissionRef } });
    return { ...(await this.clocks(q, c.incidentId)).find((x) => (x as { id: string }).id === clockId), late };
  }

  async clockNotRequired(q: Tx, actor: string, clockId: string, reason: string) {
    const c = await this.clockFor(q, actor, clockId);
    await q.query("UPDATE regulatory_clock SET status = 'not_required', reason = $2, decided_by = $3 WHERE id = $1", [clockId, reason, actor]);
    await this.audit.record(q, { objectType: 'INCIDENT', objectId: c.incidentId, action: 'update', before: { [`clock:${c.ruleCode}`]: 'pending' }, after: { [`clock:${c.ruleCode}`]: 'not_required', reason } });
    return (await this.clocks(q, c.incidentId)).find((x) => (x as { id: string }).id === clockId);
  }

  /** Scheduled entry point: runs on one server per slot (JobRunner). */
  @Cron(process.env.REG_CLOCK_CRON ?? '*/10 * * * *', { name: 'regulatory-clocks' })
  cron_sweepClocks() {
    return this.jobs.run('regulatory-clocks', () => this.sweepClocks(), { leaseSeconds: 900 });
  }

  /** Every 10 minutes: warn an hour before a deadline, and flag deadlines that pass unreported. */
  async sweepClocks(): Promise<{ warned: number; overdue: number }> {
    const tenants = await this.db.global((q) => q.query<{ id: string }>("SELECT id FROM tenant WHERE status = 'active' AND move_state IS NULL"));
    let warned = 0;
    let overdue = 0;
    for (const t of tenants) {
      try {
        await this.db.txAs(t.id, null, async (q) => {
          const soon = await q.query<{ id: string; incidentId: string; ruleCode: string; regulator: string; dueAt: Date; orgUnitId: string; handlerId: string | null; incidentNo: string }>(
            `UPDATE regulatory_clock c SET warned_at = now() FROM incident i
              WHERE i.tenant_id = c.tenant_id AND i.id = c.incident_id AND c.status = 'pending' AND c.warned_at IS NULL
                AND c.due_at > now() AND c.due_at <= now() + interval '1 hour'
              RETURNING c.id, c.incident_id, c.rule_code, c.regulator, c.due_at, i.org_unit_id, i.handler_id, i.incident_no`,
          );
          for (const c of soon) {
            await this.notifications.notify(q, [...(await this.responders(q, c.orgUnitId)), ...(c.handlerId ? [c.handlerId] : [])], 'regulatory.due_soon', { ...c });
          }
          const late = await q.query<{ id: string; incidentId: string; ruleCode: string; regulator: string; dueAt: Date; orgUnitId: string; handlerId: string | null; incidentNo: string }>(
            `UPDATE regulatory_clock c SET overdue_at = now() FROM incident i
              WHERE i.tenant_id = c.tenant_id AND i.id = c.incident_id AND c.status = 'pending' AND c.overdue_at IS NULL AND c.due_at <= now()
              RETURNING c.id, c.incident_id, c.rule_code, c.regulator, c.due_at, i.org_unit_id, i.handler_id, i.incident_no`,
          );
          for (const c of late) {
            await this.notifications.notify(q, [...(await this.responders(q, c.orgUnitId)), ...(c.handlerId ? [c.handlerId] : [])], 'regulatory.overdue', { ...c });
            await this.events.record(q, 'regulatory.clock_overdue', { clockId: c.id, incidentNo: c.incidentNo, ruleCode: c.ruleCode });
          }
          warned += soon.length;
          overdue += late.length;
        });
      } catch (err) {
        this.log.error({ msg: 'regulatory clock sweep failed', tenantId: t.id, err: (err as Error).message });
      }
    }
    return { warned, overdue };
  }

  rules(q: Tx) {
    return q.query('SELECT id, code, regulator, description, hours, when_cyber, when_personal, min_severity, entity_types, requirement_ref, active FROM regulator_rule ORDER BY code');
  }

  async updateRule(q: Tx, id: string, input: { hours?: number; active?: boolean; entityTypes?: string[] }) {
    const before = await q.one('SELECT hours, active, entity_types FROM regulator_rule WHERE id = $1', [id]);
    if (!before) throw notFound('Regulator rule');
    await q.query('UPDATE regulator_rule SET hours = coalesce($2, hours), active = coalesce($3, active), entity_types = coalesce($4, entity_types) WHERE id = $1', [id, input.hours ?? null, input.active ?? null, input.entityTypes ?? null]);
    await this.audit.record(q, { objectType: 'REGULATOR_RULE', objectId: id, action: 'update', before, after: { ...before, ...input } });
    return (await this.rules(q)).find((r) => (r as { id: string }).id === id);
  }
}
