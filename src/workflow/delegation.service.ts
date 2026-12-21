import { Injectable } from '@nestjs/common';
import { z } from 'zod';
import { AuditService } from '../audit/audit.service.js';
import { SecurityEventService } from '../audit/security-event.service.js';
import { badRequest, conflict, notFound } from '../common/errors.js';
import { newId } from '../common/ids.js';
import { Tx } from '../database/db.service.js';
import { AuthzService } from '../iam/authz.service.js';
import { NotificationService } from '../notifications/notifications.js';

export const delegationCreate = z
  .object({
    delegatorId: z.string().uuid().optional(), // default: yourself (out-of-office)
    delegateId: z.string().uuid(),
    roleId: z.string().uuid().optional(),
    validFrom: z.iso.datetime({ offset: true }).optional(),
    validTo: z.iso.datetime({ offset: true }),
    reason: z.string().trim().min(3).max(500),
  })
  .refine((d) => !d.validFrom || d.validFrom < d.validTo, { message: 'validTo must be after validFrom', path: ['validTo'] });

/**
 * Approval delegation (out-of-office). A delegate may decide steps the delegator could decide, for a
 * bounded period (at most 180 days), optionally for one approver role only. Delegation does not
 * chain, and it never lets anyone approve a request started by themselves or by the person they
 * stand in for.
 */
@Injectable()
export class DelegationService {
  constructor(
    private readonly audit: AuditService,
    private readonly events: SecurityEventService,
    private readonly authz: AuthzService,
    private readonly notifications: NotificationService,
  ) {}

  async create(q: Tx, actor: string, input: z.infer<typeof delegationCreate>) {
    const delegator = input.delegatorId ?? actor;
    if (delegator !== actor) await this.authz.assert(q, actor, 'DELEGATION', 'CHANGE');
    if (delegator === input.delegateId) throw badRequest('validation_failed', 'You cannot delegate to yourself');
    const people = await q.query<{ id: string; name: string; status: string }>('SELECT id, name, status FROM app_user WHERE id = ANY($1::uuid[])', [[delegator, input.delegateId]]);
    const delegate = people.find((p) => p.id === input.delegateId);
    if (!delegate || delegate.status !== 'active') throw badRequest('invalid_delegate', 'The delegate must be an active user');
    if (input.roleId && !(await q.one('SELECT 1 FROM user_role WHERE user_id = $1 AND role_id = $2', [delegator, input.roleId]))) {
      throw badRequest('invalid_role', 'The delegator does not hold that role');
    }
    const from = input.validFrom ?? new Date().toISOString();
    if (Date.parse(input.validTo) - Date.parse(from) > 180 * 86_400_000) throw badRequest('validation_failed', 'A delegation can last at most 180 days');
    const overlap = await q.one(
      `SELECT 1 FROM approval_delegation WHERE delegator_id = $1 AND revoked_at IS NULL AND role_id IS NOT DISTINCT FROM $2
          AND tstzrange(valid_from, valid_to) && tstzrange($3::timestamptz, $4::timestamptz)`,
      [delegator, input.roleId ?? null, from, input.validTo],
    );
    if (overlap) throw conflict('delegation_overlaps', 'A delegation for this period already exists; revoke it first');
    const id = newId();
    await q.query(
      'INSERT INTO approval_delegation (tenant_id, id, delegator_id, delegate_id, role_id, valid_from, valid_to, reason, created_by) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)',
      [q.tenantId, id, delegator, input.delegateId, input.roleId ?? null, from, input.validTo, input.reason, actor],
    );
    await this.audit.record(q, { objectType: 'DELEGATION', objectId: id, action: 'create', after: { delegator, delegate: input.delegateId, roleId: input.roleId ?? 'all', validFrom: from, validTo: input.validTo, reason: input.reason } });
    await this.events.record(q, 'delegation.created', { delegationId: id, delegator, delegate: input.delegateId });
    const delegatorName = people.find((p) => p.id === delegator)?.name;
    await this.notifications.notify(q, [input.delegateId], 'delegation.started', { delegationId: id, delegatorName, validTo: input.validTo });
    return this.get(q, id);
  }

  async get(q: Tx, id: string) {
    const d = await q.one('SELECT id, delegator_id, delegate_id, role_id, valid_from, valid_to, reason, created_by, created_at, revoked_at FROM approval_delegation WHERE id = $1', [id]);
    if (!d) throw notFound('Delegation');
    return d;
  }

  mine(q: Tx, user: string) {
    return q.query(
      `SELECT id, delegator_id, delegate_id, role_id, valid_from, valid_to, reason, revoked_at,
              (revoked_at IS NULL AND now() BETWEEN valid_from AND valid_to) AS active
         FROM approval_delegation WHERE delegator_id = $1 OR delegate_id = $1 ORDER BY valid_from DESC LIMIT 200`,
      [user],
    );
  }

  async revoke(q: Tx, actor: string, id: string) {
    const d = await q.one<{ delegatorId: string; delegateId: string; revokedAt: Date | null }>('SELECT delegator_id, delegate_id, revoked_at FROM approval_delegation WHERE id = $1 FOR UPDATE', [id]);
    if (!d) throw notFound('Delegation');
    if (d.delegatorId !== actor) await this.authz.assert(q, actor, 'DELEGATION', 'CHANGE');
    if (d.revokedAt) throw conflict('already_revoked', 'This delegation is already revoked');
    await q.query('UPDATE approval_delegation SET revoked_at = now() WHERE id = $1', [id]);
    await this.audit.record(q, { objectType: 'DELEGATION', objectId: id, action: 'update', before: { revoked: false }, after: { revoked: true } });
    await this.events.record(q, 'delegation.revoked', { delegationId: id });
    return this.get(q, id);
  }

  /** Who `actor` may stand in for on a step of this role, among the role's holders. */
  async onBehalfOf(q: Tx, actor: string, roleId: string, holders: string[]): Promise<string[]> {
    if (!holders.length) return [];
    const rows = await q.query<{ delegatorId: string }>(
      `SELECT DISTINCT delegator_id FROM approval_delegation
        WHERE delegate_id = $1 AND revoked_at IS NULL AND now() BETWEEN valid_from AND valid_to
          AND (role_id IS NULL OR role_id = $2) AND delegator_id = ANY($3::uuid[])`,
      [actor, roleId, holders],
    );
    return rows.map((r) => r.delegatorId);
  }

  /** Active delegates of the given users (to copy them on approval requests). */
  async delegatesOf(q: Tx, userIds: string[], roleId: string): Promise<string[]> {
    if (!userIds.length) return [];
    const rows = await q.query<{ delegateId: string }>(
      `SELECT DISTINCT d.delegate_id FROM approval_delegation d JOIN app_user u ON u.tenant_id = d.tenant_id AND u.id = d.delegate_id AND u.status = 'active'
        WHERE d.delegator_id = ANY($1::uuid[]) AND d.revoked_at IS NULL AND now() BETWEEN d.valid_from AND d.valid_to AND (d.role_id IS NULL OR d.role_id = $2)`,
      [userIds, roleId],
    );
    return rows.map((r) => r.delegateId);
  }
}
