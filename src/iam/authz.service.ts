import { Injectable } from '@nestjs/common';
import { forbidden } from '../common/errors.js';
import type { Tx } from '../database/db.service.js';
import type { ScopeRequirement } from './permissions.js';

/** SQL condition: assignment `ur` (scope org `s`) is valid today and covers target org `t`. */
export const COVERS = `
  current_date >= ur.valid_from AND (ur.valid_to IS NULL OR current_date <= ur.valid_to)
  AND (t.path = s.path OR (ur.include_children AND t.path LIKE s.path || '%'))`;

/**
 * SQL predicate: the user (parameter $userParam) holds object/activity through an assignment that
 * covers the org unit in `orgColumn`. Used to filter lists to what a user may see.
 */
export function coversOrg(object: string, activity: string, orgColumn: string, userParam: string): string {
  if (!/^[A-Z_]+$/.test(object) || !/^[A-Z_]+$/.test(activity) || !/^[a-z_.]+$/.test(orgColumn) || !/^\$\d+$/.test(userParam)) {
    throw new Error('coversOrg: unsafe identifier');
  }
  // Uncorrelated on purpose: Postgres computes the user's visible org units once (a hashed subplan)
  // instead of re-checking the assignment for every row. At 10k rows this is ~10x faster (docs/performance.md).
  return `${orgColumn} IN (
    SELECT t.id FROM user_role ur
      JOIN role_permission rp ON rp.tenant_id = ur.tenant_id AND rp.role_id = ur.role_id
      JOIN permission p ON p.id = rp.permission_id AND p.object_code = '${object}' AND p.activity = '${activity}'
      JOIN org_unit s ON s.tenant_id = ur.tenant_id AND s.id = ur.scope_org_id
      JOIN org_unit t ON t.tenant_id = ur.tenant_id
     WHERE ur.user_id = ${userParam} AND ${COVERS})`;
}

export interface EffectivePermission {
  object: string;
  activity: string;
  scopeOrgId: string;
  includeChildren: boolean;
  tenantWide: boolean;
}

@Injectable()
export class AuthzService {
  /**
   * Checks object + activity for a user. With orgUnitId, the assignment must cover that org unit
   * (its own scope, or an ancestor scope that includes children).
   */
  async has(
    q: Tx,
    userId: string,
    object: string,
    activity: string,
    opts: { orgUnitId?: string; scope?: ScopeRequirement } = {},
  ): Promise<boolean> {
    const scope = opts.scope ?? 'any';
    const params: unknown[] = [userId, object, activity];
    let target = '';
    if (opts.orgUnitId) {
      params.push(opts.orgUnitId);
      target = `JOIN org_unit t ON t.tenant_id = ur.tenant_id AND t.id = $4 AND ${COVERS}`;
    } else {
      target = `AND current_date >= ur.valid_from AND (ur.valid_to IS NULL OR current_date <= ur.valid_to)`;
      if (scope === 'tenant') target += ' AND s.parent_id IS NULL AND ur.include_children';
    }
    const row = await q.one(
      `SELECT 1 FROM user_role ur
         JOIN role_permission rp ON rp.tenant_id = ur.tenant_id AND rp.role_id = ur.role_id
         JOIN permission p ON p.id = rp.permission_id AND p.object_code = $2 AND p.activity = $3
         JOIN org_unit s ON s.tenant_id = ur.tenant_id AND s.id = ur.scope_org_id
         ${target}
        WHERE ur.user_id = $1
        LIMIT 1`,
      params,
    );
    return !!row;
  }

  async assert(q: Tx, userId: string, object: string, activity: string, opts: { orgUnitId?: string; scope?: ScopeRequirement } = {}) {
    if (!(await this.has(q, userId, object, activity, opts))) throw forbidden(`Missing permission ${object}/${activity}`);
  }

  async effective(q: Tx, userId: string): Promise<EffectivePermission[]> {
    return q.query<EffectivePermission>(
      `SELECT DISTINCT p.object_code AS object, p.activity, ur.scope_org_id, ur.include_children,
              (s.parent_id IS NULL AND ur.include_children) AS tenant_wide
         FROM user_role ur
         JOIN role_permission rp ON rp.tenant_id = ur.tenant_id AND rp.role_id = ur.role_id
         JOIN permission p ON p.id = rp.permission_id
         JOIN org_unit s ON s.tenant_id = ur.tenant_id AND s.id = ur.scope_org_id
        WHERE ur.user_id = $1
          AND current_date >= ur.valid_from AND (ur.valid_to IS NULL OR current_date <= ur.valid_to)
        ORDER BY 1, 2`,
      [userId],
    );
  }

  /** Active users holding a role whose assignment covers an org unit (approvers, escalation targets). */
  async roleHolders(q: Tx, roleId: string, orgUnitId: string): Promise<string[]> {
    const rows = await q.query<{ userId: string }>(
      `SELECT DISTINCT ur.user_id
         FROM user_role ur
         JOIN org_unit s ON s.tenant_id = ur.tenant_id AND s.id = ur.scope_org_id
         JOIN org_unit t ON t.tenant_id = ur.tenant_id AND t.id = $2
         JOIN app_user u ON u.tenant_id = ur.tenant_id AND u.id = ur.user_id AND u.status = 'active'
        WHERE ur.role_id = $1 AND ${COVERS}`,
      [roleId, orgUnitId],
    );
    return rows.map((r) => r.userId);
  }

  /** Active users holding object + activity with a scope that covers the org unit. */
  async holders(q: Tx, object: string, activity: string, orgUnitId: string): Promise<string[]> {
    const rows = await q.query<{ userId: string }>(
      `SELECT DISTINCT ur.user_id
         FROM user_role ur
         JOIN role_permission rp ON rp.tenant_id = ur.tenant_id AND rp.role_id = ur.role_id
         JOIN permission p ON p.id = rp.permission_id AND p.object_code = $1 AND p.activity = $2
         JOIN org_unit s ON s.tenant_id = ur.tenant_id AND s.id = ur.scope_org_id
         JOIN org_unit t ON t.tenant_id = ur.tenant_id AND t.id = $3
         JOIN app_user u ON u.tenant_id = ur.tenant_id AND u.id = ur.user_id AND u.status = 'active'
        WHERE ${COVERS}`,
      [object, activity, orgUnitId],
    );
    return rows.map((r) => r.userId);
  }
}

/** Segregation of duties: the person who makes a change may not also check it. */
export function assertDifferentActors(a: string | null | undefined, b: string, detail: string): void {
  if (a && a === b) throw forbidden(`Segregation of duties: ${detail}`);
}
