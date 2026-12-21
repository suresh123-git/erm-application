import { Injectable } from '@nestjs/common';
import { z } from 'zod';
import { AuditService } from '../audit/audit.service.js';
import { badRequest, conflict, forbidden, notFound } from '../common/errors.js';
import { newId } from '../common/ids.js';
import type { Tx } from '../database/db.service.js';
import { NumberRangeService } from '../customizing/customizing.js';
import { assertDifferentActors, AuthzService, coversOrg } from '../iam/authz.service.js';
import { IssueService } from '../issues/issues.js';
import { NotificationService } from '../notifications/notifications.js';
import { ControlService, period } from './controls.service.js';
import { SAMPLE_SIZE } from './effectiveness.js';

const method = z.enum(['inquiry', 'observation', 'inspection', 'reperformance']);
export const testPlan = z.object({
  period,
  scopeOrgId: z.string().uuid(),
  includeChildren: z.boolean().default(true),
  keyOnly: z.boolean().default(true),
  testerId: z.string().uuid(),
  dueDate: z.iso.date(),
});
export const testCreate = z.object({ controlId: z.string().uuid(), period, testerId: z.string().uuid(), dueDate: z.iso.date(), method: method.default('inspection'), sampleSize: z.number().int().min(0).max(1000).optional() });
export const testWork = z.object({
  method: method.optional(),
  populationSize: z.number().int().min(0).optional(),
  sampleSize: z.number().int().min(0).max(1000).optional(),
  steps: z.array(z.object({ description: z.string().trim().min(1).max(2000), result: z.enum(['pass', 'fail', 'not_applicable']).optional(), notes: z.string().max(2000).optional() })).max(100).optional(),
  samples: z.array(z.object({ reference: z.string().trim().min(1).max(200), result: z.enum(['pass', 'exception']), notes: z.string().max(2000).optional() })).max(1000).optional(),
  conclusion: z.string().trim().max(8000).optional(),
});
export const signOff = z.object({ decision: z.enum(['sign_off', 'return']), comment: z.string().max(4000).optional() });

interface Test { id: string; testNo: string; controlId: string; period: string; testerId: string; reviewerId: string | null; sampleSize: number; exceptions: number; result: string | null; conclusion: string | null; status: string; orgUnitId: string }
const TCOLS = 't.id, t.test_no, t.control_id, t.period, t.method, t.tester_id, t.reviewer_id, t.population_size, t.sample_size, t.exceptions, t.result, t.conclusion, t.status, t.due_date, t.submitted_at, t.signed_off_at, t.version';

@Injectable()
export class ControlTestService {
  constructor(
    private readonly audit: AuditService,
    private readonly authz: AuthzService,
    private readonly ranges: NumberRangeService,
    private readonly controls: ControlService,
    private readonly issues: IssueService,
    private readonly notifications: NotificationService,
  ) {}

  async get(q: Tx, user: string, id: string) {
    const t = await q.one<Test>(
      `SELECT ${TCOLS}, c.org_unit_id, c.control_no, c.title AS control_title, c.key_control, c.owner_id AS control_owner_id
         FROM control_test t JOIN control c ON c.tenant_id = t.tenant_id AND c.id = t.control_id
        WHERE t.id = $1 AND (t.tester_id = $2 OR ${coversOrg('CONTROL_TEST', 'DISPLAY', 'c.org_unit_id', '$2')})`,
      [id, user],
    );
    if (!t) throw notFound('Control test');
    const steps = await q.query('SELECT seq, description, result, notes FROM control_test_step WHERE test_id = $1 ORDER BY seq', [id]);
    const samples = await q.query('SELECT seq, reference, result, notes FROM control_test_sample WHERE test_id = $1 ORDER BY seq', [id]);
    return { ...t, steps, samples };
  }

  list(q: Tx, user: string, f: { period?: string; status?: string; controlId?: string }) {
    return q.query(
      `SELECT ${TCOLS}, c.control_no, c.title AS control_title FROM control_test t JOIN control c ON c.tenant_id = t.tenant_id AND c.id = t.control_id
        WHERE (t.tester_id = $1 OR ${coversOrg('CONTROL_TEST', 'DISPLAY', 'c.org_unit_id', '$1')})
          AND ($2::text IS NULL OR t.period = $2) AND ($3::text IS NULL OR t.status = $3) AND ($4::uuid IS NULL OR t.control_id = $4)
        ORDER BY t.due_date NULLS LAST, t.test_no LIMIT 1000`,
      [user, f.period ?? null, f.status ?? null, f.controlId ?? null],
    );
  }

  private async insert(q: Tx, actor: string, control: { id: string; frequency: string }, input: { period: string; testerId: string; dueDate: string; method?: string; sampleSize?: number }) {
    const id = newId();
    const no = await this.ranges.next(q, 'CONTROL_TEST');
    await q.query(
      `INSERT INTO control_test (tenant_id, id, test_no, control_id, period, method, tester_id, sample_size, due_date, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
      [q.tenantId, id, no, control.id, input.period, input.method ?? 'inspection', input.testerId, input.sampleSize ?? SAMPLE_SIZE[control.frequency] ?? 1, input.dueDate, actor],
    );
    await this.audit.record(q, { objectType: 'CONTROL_TEST', objectId: id, action: 'create', after: { testNo: no, controlId: control.id, ...input } });
    return id;
  }

  async create(q: Tx, actor: string, input: z.infer<typeof testCreate>) {
    const c = await this.controls.get(q, actor, input.controlId);
    await this.authz.assert(q, actor, 'CONTROL_TEST', 'PLAN', { orgUnitId: c.orgUnitId });
    await this.assertTester(q, input.testerId, c.orgUnitId, c.ownerId);
    if (await q.one('SELECT 1 FROM control_test WHERE control_id = $1 AND period = $2', [c.id, input.period])) throw conflict('test_exists', `A test for ${input.period} already exists`);
    const id = await this.insert(q, actor, c, input);
    await this.notifications.notify(q, [input.testerId], 'control_test.assigned', { testId: id, controlNo: c.controlNo, period: input.period });
    return this.get(q, actor, id);
  }

  /** Plans a test for every active (key) control in scope that has none for the period. */
  async plan(q: Tx, actor: string, input: z.infer<typeof testPlan>) {
    await this.authz.assert(q, actor, 'CONTROL_TEST', 'PLAN', { orgUnitId: input.scopeOrgId });
    const controls = await q.query<{ id: string; frequency: string; ownerId: string; orgUnitId: string }>(
      `SELECT c.id, c.frequency, c.owner_id, c.org_unit_id FROM control c
         JOIN org_unit ou ON ou.tenant_id = c.tenant_id AND ou.id = c.org_unit_id JOIN org_unit s ON s.tenant_id = c.tenant_id AND s.id = $1
        WHERE c.status = 'active' AND (NOT $3 OR c.key_control) AND (ou.id = s.id OR ($2 AND ou.path LIKE s.path || '%'))
          AND NOT EXISTS (SELECT 1 FROM control_test t WHERE t.control_id = c.id AND t.period = $4)
        ORDER BY c.control_no`,
      [input.scopeOrgId, input.includeChildren, input.keyOnly, input.period],
    );
    const skippedOwnControls = controls.filter((c) => c.ownerId === input.testerId).length;
    let planned = 0;
    for (const c of controls) {
      if (c.ownerId === input.testerId) continue;
      await this.insert(q, actor, c, input);
      planned++;
    }
    if (planned) await this.notifications.notify(q, [input.testerId], 'control_test.planned', { period: input.period, count: planned });
    return { planned, skippedOwnControls };
  }

  /** Testers must hold EXECUTE on the unit and cannot test controls they own (independence). */
  private async assertTester(q: Tx, testerId: string, orgUnitId: string, controlOwner: string) {
    if (testerId === controlOwner) throw forbidden('Segregation of duties: a control owner cannot test their own control');
    if (!(await this.authz.has(q, testerId, 'CONTROL_TEST', 'EXECUTE', { orgUnitId }))) throw badRequest('invalid_tester', 'The tester lacks CONTROL_TEST/EXECUTE for this org unit');
  }

  async work(q: Tx, actor: string, id: string, input: z.infer<typeof testWork>) {
    const t = await this.get(q, actor, id);
    if (t.testerId !== actor) throw forbidden('Only the assigned tester can record work');
    if (!['planned', 'in_progress'].includes(t.status)) throw conflict('invalid_status', 'This test is not open for work');
    if (input.steps) {
      await q.query('DELETE FROM control_test_step WHERE test_id = $1', [id]);
      for (const [i, s] of input.steps.entries()) {
        await q.query('INSERT INTO control_test_step (tenant_id, test_id, seq, description, result, notes) VALUES ($1, $2, $3, $4, $5, $6)', [q.tenantId, id, i + 1, s.description, s.result ?? null, s.notes ?? null]);
      }
    }
    if (input.samples) {
      await q.query('DELETE FROM control_test_sample WHERE test_id = $1', [id]);
      for (const [i, s] of input.samples.entries()) {
        await q.query('INSERT INTO control_test_sample (tenant_id, test_id, seq, reference, result, notes) VALUES ($1, $2, $3, $4, $5, $6)', [q.tenantId, id, i + 1, s.reference, s.result, s.notes ?? null]);
      }
    }
    await q.query(
      `UPDATE control_test SET method = coalesce($2, method), population_size = coalesce($3, population_size), sample_size = coalesce($4, sample_size),
              conclusion = coalesce($5, conclusion), status = 'in_progress', version = version + 1, updated_at = now(),
              exceptions = (SELECT count(*) FROM control_test_sample s WHERE s.test_id = $1 AND s.result = 'exception')
        WHERE id = $1`,
      [id, input.method ?? null, input.populationSize ?? null, input.sampleSize ?? null, input.conclusion ?? null],
    );
    const after = await this.get(q, actor, id);
    await this.audit.record(q, { objectType: 'CONTROL_TEST', objectId: id, action: 'update', before: { ...t }, after: { ...after } });
    return after;
  }

  /** Tester submits: all samples tested and a conclusion written. Any exception means ineffective. */
  async submit(q: Tx, actor: string, id: string) {
    const t = await this.get(q, actor, id);
    if (t.testerId !== actor) throw forbidden('Only the assigned tester can submit');
    if (t.status !== 'in_progress') throw conflict('invalid_status', 'Record test work before submitting');
    if (t.samples.length < t.sampleSize) throw badRequest('samples_incomplete', `Test ${t.sampleSize} samples before submitting (${t.samples.length} recorded)`);
    if (!t.conclusion) throw badRequest('conclusion_required', 'Write a conclusion before submitting');
    const result = t.exceptions > 0 ? 'ineffective' : 'effective';
    await q.query("UPDATE control_test SET status = 'in_review', result = $2, submitted_at = now(), version = version + 1 WHERE id = $1", [id, result]);
    await this.audit.record(q, { objectType: 'CONTROL_TEST', objectId: id, action: 'transition', before: { status: t.status }, after: { status: 'in_review', result } });
    return this.get(q, actor, id);
  }

  /**
   * A reviewer other than the tester signs off or returns the test. Signing off an ineffective test
   * raises an issue for the control owner and tells owners of the risks the control mitigates.
   */
  async review(q: Tx, actor: string, id: string, input: z.infer<typeof signOff>) {
    const t = (await this.get(q, actor, id)) as Awaited<ReturnType<ControlTestService['get']>> & { controlNo: string; controlTitle: string; keyControl: boolean; controlOwnerId: string };
    if (t.status !== 'in_review') throw conflict('invalid_status', 'This test is not awaiting review');
    assertDifferentActors(t.testerId, actor, 'you cannot review your own test');
    await this.authz.assert(q, actor, 'CONTROL_TEST', 'REVIEW', { orgUnitId: t.orgUnitId });
    if (input.decision === 'return') {
      await q.query("UPDATE control_test SET status = 'in_progress', result = NULL, version = version + 1 WHERE id = $1", [id]);
      await this.audit.record(q, { objectType: 'CONTROL_TEST', objectId: id, action: 'transition', before: { status: 'in_review' }, after: { status: 'in_progress', returned: input.comment ?? null } });
      await this.notifications.notify(q, [t.testerId], 'control_test.returned', { testId: id, comment: input.comment });
      return { test: await this.get(q, actor, id), issue: null };
    }
    await q.query("UPDATE control_test SET status = 'signed_off', reviewer_id = $2, signed_off_at = now(), version = version + 1 WHERE id = $1", [id, actor]);
    await this.audit.record(q, { objectType: 'CONTROL_TEST', objectId: id, action: 'transition', before: { status: 'in_review' }, after: { status: 'signed_off', result: t.result, reviewer: actor } });
    let issue = null;
    if (t.result === 'ineffective') {
      issue = await this.issues.raise(q, {
        sourceType: 'control_test', sourceId: id, title: `Control ${t.controlNo} failed testing for ${t.period}`,
        description: `${t.exceptions} exception(s) in ${t.sampleSize} samples. ${t.conclusion ?? ''}`.trim(),
        severity: t.keyControl ? 'high' : 'medium', orgUnitId: t.orgUnitId, ownerId: t.controlOwnerId,
      });
      const owners = await q.query<{ ownerId: string; riskNo: string }>(
        "SELECT DISTINCT r.owner_id, r.risk_no FROM risk_control rc JOIN risk r ON r.tenant_id = rc.tenant_id AND r.id = rc.risk_id WHERE rc.control_id = $1 AND r.status = 'active'",
        [t.controlId],
      );
      await this.notifications.notify(q, owners.map((o) => o.ownerId), 'control.ineffective', {
        controlId: t.controlId, controlNo: t.controlNo, period: t.period, risks: owners.map((o) => o.riskNo), note: 'Consider reassessing residual risk',
      });
    }
    return { test: await this.get(q, actor, id), issue };
  }
}
