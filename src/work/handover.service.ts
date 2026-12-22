import { Injectable } from '@nestjs/common';
import { z } from 'zod';
import { AuditService } from '../audit/audit.service.js';
import { SecurityEventService } from '../audit/security-event.service.js';
import { badRequest, conflict, notFound } from '../common/errors.js';
import { Tx } from '../database/db.service.js';
import { AuthzService } from '../iam/authz.service.js';
import { NotificationService } from '../notifications/notifications.js';

/**
 * Every kind of open work a person can hold. `org` gives the org unit used to check the recipient can
 * see the item; `need` is the permission the recipient must hold there.
 */
interface Kind {
  type: string; table: string; column: string; label: string; open: string; org: string; no: string; title: string; need: [string, string];
}
const KINDS: Kind[] = [
  { type: 'RISK', table: 'risk', column: 'owner_id', label: 'risk owner', open: "x.status <> 'retired'", org: 'x.org_unit_id', no: 'x.risk_no', title: 'x.title', need: ['RISK', 'DISPLAY'] },
  { type: 'CONTROL', table: 'control', column: 'owner_id', label: 'control owner', open: "x.status <> 'retired'", org: 'x.org_unit_id', no: 'x.control_no', title: 'x.title', need: ['CONTROL', 'DISPLAY'] },
  { type: 'ACTION_PLAN', table: 'action_plan', column: 'owner_id', label: 'action owner', open: "x.status IN ('open', 'in_progress')", org: 'x.org_unit_id', no: 'x.action_no', title: 'x.title', need: ['ACTION_PLAN', 'DISPLAY'] },
  { type: 'ISSUE', table: 'issue', column: 'owner_id', label: 'issue owner', open: "x.status <> 'closed'", org: 'x.org_unit_id', no: 'x.issue_no', title: 'x.title', need: ['ISSUE', 'DISPLAY'] },
  { type: 'INDICATOR', table: 'indicator', column: 'owner_id', label: 'indicator owner', open: 'x.active', org: 'x.org_unit_id', no: 'x.code', title: 'x.name', need: ['INDICATOR', 'CAPTURE'] },
  { type: 'OBJECTIVE', table: 'objective', column: 'owner_id', label: 'objective owner', open: "x.status <> 'retired'", org: 'x.org_unit_id', no: 'x.code', title: 'x.name', need: ['OBJECTIVE', 'DISPLAY'] },
  { type: 'INCIDENT', table: 'incident', column: 'handler_id', label: 'incident handler', open: "x.status <> 'closed'", org: 'x.org_unit_id', no: 'x.incident_no', title: 'x.title', need: ['INCIDENT', 'CHANGE'] },
  { type: 'CONTROL_TEST', table: 'control_test', column: 'tester_id', label: 'control tester', open: "x.status IN ('planned', 'in_progress')", org: '(SELECT c.org_unit_id FROM control c WHERE c.tenant_id = x.tenant_id AND c.id = x.control_id)', no: 'x.test_no', title: 'x.period', need: ['CONTROL_TEST', 'EXECUTE'] },
  { type: 'RISK_ASSESSMENT', table: 'assessment', column: 'assessor_id', label: 'assessor', open: "x.status = 'draft'", org: '(SELECT r.org_unit_id FROM risk r WHERE r.tenant_id = x.tenant_id AND r.id = x.risk_id)', no: "'assessment'", title: 'x.kind', need: ['RISK_ASSESSMENT', 'CREATE'] },
  { type: 'EVIDENCE_REQUEST', table: 'evidence_request', column: 'assignee_id', label: 'evidence assignee', open: "x.status IN ('open', 'rejected')", org: 'x.org_unit_id', no: "'request'", title: 'x.title', need: ['EVIDENCE', 'UPLOAD'] },
];
export const WORK_TYPES = KINDS.map((k) => k.type);
export const handoverInput = z.object({
  toUserId: z.string().uuid(),
  types: z.array(z.enum(WORK_TYPES as [string, ...string[]])).min(1).optional(),
  dryRun: z.boolean().default(true),
});

interface Item { type: string; id: string; no: string; title: string; orgUnitId: string | null }

/** Finding and reassigning a person's open work: for leavers, long absences and role changes. */
@Injectable()
export class HandoverService {
  constructor(
    private readonly audit: AuditService,
    private readonly events: SecurityEventService,
    private readonly authz: AuthzService,
    private readonly notifications: NotificationService,
  ) {}

  async work(q: Tx, userId: string, types?: string[]): Promise<Item[]> {
    const out: Item[] = [];
    for (const k of KINDS.filter((k) => !types || types.includes(k.type))) {
      const rows = await q.query<Omit<Item, 'type'>>(
        `SELECT x.id, ${k.no}::text AS no, ${k.title}::text AS title, ${k.org} AS org_unit_id FROM ${k.table} x WHERE x.${k.column} = $1 AND ${k.open} ORDER BY 2 LIMIT 5000`,
        [userId],
      );
      out.push(...rows.map((r) => ({ type: k.type, ...r })));
    }
    return out;
  }

  async summary(q: Tx, userId: string) {
    const u = await q.one('SELECT id, name, status FROM app_user WHERE id = $1', [userId]);
    if (!u) throw notFound('User');
    const items = await this.work(q, userId);
    const counts = Object.fromEntries(KINDS.map((k) => [k.type, items.filter((i) => i.type === k.type).length]));
    return { user: u, total: items.length, counts, items: items.slice(0, 500) };
  }

  /** Open work still held by inactive people: what a tenant admin should hand over. */
  async orphaned(q: Tx) {
    const users = await q.query<{ id: string; name: string; email: string }>("SELECT id, name, email FROM app_user WHERE status = 'inactive'");
    const out = [];
    for (const u of users) {
      const items = await this.work(q, u.id);
      if (items.length) out.push({ user: u, total: items.length, counts: Object.fromEntries(KINDS.map((k) => [k.type, items.filter((i) => i.type === k.type).length]).filter(([, n]) => n)) });
    }
    return out;
  }

  /**
   * Moves open work from one person to another. Items the recipient could not see or work on are
   * skipped with a reason, and so is a control test the recipient would be testing their own control
   * in (segregation of duties). Dry run by default; the real run audits every change.
   */
  async handover(q: Tx, actor: string, fromUserId: string, input: z.infer<typeof handoverInput>) {
    await this.authz.assert(q, actor, 'IAM_USER', 'HANDOVER');
    if (fromUserId === input.toUserId) throw badRequest('validation_failed', 'Choose a different recipient');
    const users = await q.query<{ id: string; name: string; status: string }>('SELECT id, name, status FROM app_user WHERE id = ANY($1::uuid[])', [[fromUserId, input.toUserId]]);
    const from = users.find((u) => u.id === fromUserId);
    const to = users.find((u) => u.id === input.toUserId);
    if (!from) throw notFound('User');
    if (!to || to.status !== 'active') throw badRequest('invalid_recipient', 'The recipient must be an active user');
    const items = await this.work(q, fromUserId, input.types);
    const moved: Item[] = [];
    const skipped: (Item & { reason: string })[] = [];
    for (const i of items) {
      const k = KINDS.find((x) => x.type === i.type)!;
      if (!(await this.authz.has(q, to.id, k.need[0], k.need[1], i.orgUnitId ? { orgUnitId: i.orgUnitId } : {}))) {
        skipped.push({ ...i, reason: `${to.name} has no ${k.need[0]} ${k.need[1]} permission for this org unit` });
        continue;
      }
      if (i.type === 'CONTROL_TEST' && (await q.one('SELECT 1 FROM control_test t JOIN control c ON c.tenant_id = t.tenant_id AND c.id = t.control_id WHERE t.id = $1 AND c.owner_id = $2', [i.id, to.id]))) {
        skipped.push({ ...i, reason: 'segregation of duties: the recipient owns the control under test' });
        continue;
      }
      moved.push(i);
    }
    if (!input.dryRun) {
      if (!moved.length && items.length) throw conflict('nothing_to_move', 'None of the items can go to this recipient; see the dry run for reasons');
      for (const i of moved) {
        const k = KINDS.find((x) => x.type === i.type)!;
        await q.query(`UPDATE ${k.table} SET ${k.column} = $2 WHERE id = $1`, [i.id, to.id]);
        await this.audit.record(q, { objectType: i.type, objectId: i.id, action: 'update', before: { [k.column]: fromUserId }, after: { [k.column]: to.id, reason: 'handover' } });
      }
      // The leaver's own delegations as a delegate end too.
      await q.query('UPDATE approval_delegation SET revoked_at = now() WHERE delegate_id = $1 AND revoked_at IS NULL', [fromUserId]);
      await this.events.record(q, 'user.handover', { from: fromUserId, to: to.id, moved: moved.length, skipped: skipped.length });
      if (moved.length) await this.notifications.notify(q, [to.id], 'work.handed_over', { count: moved.length, fromName: from.name });
    }
    return { dryRun: input.dryRun, from: { id: from.id, name: from.name }, to: { id: to.id, name: to.name }, moved: moved.length, skipped, items: moved };
  }
}
