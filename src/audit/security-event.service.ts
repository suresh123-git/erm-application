import { Injectable } from '@nestjs/common';
import { Context } from '../common/context.js';
import { newId } from '../common/ids.js';
import type { Tx } from '../database/db.service.js';

export type SecurityEventType =
  | 'auth.permission_denied'
  | 'iam.role_assigned'
  | 'iam.role_revoked'
  | 'iam.role_permissions_changed'
  | 'iam.user_status_changed'
  | 'audit.chain_verified'
  | 'audit.chain_broken'
  | 'tenant.created'
  | 'evidence.malware_blocked'
  | 'evidence.integrity_failed'
  | 'evidence.legal_hold_placed'
  | 'evidence.legal_hold_lifted'
  | 'regulatory.clock_overdue'
  | 'report.exported'
  | 'board_pack.released'
  | 'auth.sign_in'
  | 'auth.refused_inactive'
  | 'tenant.exported'
  | 'tenant.export_downloaded'
  | 'tenant.status_changed'
  | 'tenant.limits_changed'
  | 'tenant.settings_changed'
  | 'user.handover'
  | 'user.erased'
  | 'delegation.created'
  | 'delegation.revoked'
  | 'scim.token_created'
  | 'scim.token_revoked'
  | 'scim.user_provisioned'
  | 'config.exported'
  | 'config.imported'
  | 'auth.mfa_required'
  | 'auth.saml_rejected'
  | 'tenant.security_changed'
  | 'tenant.moved'
  | 'tenant.key_registered'
  | 'tenant.key_verified'
  | 'tenant.key_activated'
  | 'tenant.key_released'
  | 'tenant.key_unavailable'
  | 'tenant.key_restored'
  | 'tenant.sandbox_created'
  | 'config.promotion_requested'
  | 'config.promotion_decided'
  | 'device.registered'
  | 'device.revoked';

@Injectable()
export class SecurityEventService {
  async record(q: Tx, type: SecurityEventType, detail: Record<string, unknown> = {}): Promise<void> {
    const ctx = Context.get();
    await q.query(
      `INSERT INTO security_event (tenant_id, id, event_type, actor_id, request_id, ip, user_agent, detail)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [q.tenantId, newId(), type, q.userId, ctx?.requestId ?? null, ctx?.ip ?? null, ctx?.userAgent?.slice(0, 300) ?? null, detail],
    );
  }

  list(q: Tx, before: string | null, limit: number) {
    return q.query<{ id: string }>(
      `SELECT id, event_type, actor_id, request_id, ip, detail, occurred_at FROM security_event
        WHERE ($1::uuid IS NULL OR id < $1) ORDER BY id DESC LIMIT $2`,
      [before, limit + 1],
    );
  }
}
