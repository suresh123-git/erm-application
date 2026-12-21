import { Injectable } from '@nestjs/common';
import { z } from 'zod';
import { SecurityEventService } from '../audit/security-event.service.js';
import { conflict } from '../common/errors.js';
import { newId } from '../common/ids.js';
import { Db } from '../database/db.service.js';
import { AssignmentService } from '../iam/assignments.js';
import { OrgUnitService } from '../iam/org-units.js';
import { SYSTEM_ROLES } from '../iam/permissions.js';
import { RoleService } from '../iam/roles.js';
import { UserService } from '../iam/users.js';

export const createTenantSchema = z.object({
  code: z.string().regex(/^[a-z0-9][a-z0-9-]{1,39}$/, 'Use lower case letters, digits and hyphens'),
  name: z.string().trim().min(1).max(200),
  region: z.string().regex(/^[a-z]{2}$/).default('in'),
  admin: z.object({
    idpSubject: z.string().trim().min(1).max(200),
    email: z.string().trim().toLowerCase().email(),
    name: z.string().trim().min(1).max(200),
  }),
});
export type CreateTenant = z.infer<typeof createTenantSchema>;

@Injectable()
export class TenantService {
  constructor(
    private readonly db: Db,
    private readonly orgUnits: OrgUnitService,
    private readonly roles: RoleService,
    private readonly users: UserService,
    private readonly assignments: AssignmentService,
    private readonly events: SecurityEventService,
  ) {}

  /** Creates a tenant with its root org unit, system roles and first administrator, atomically. */
  async create(input: CreateTenant) {
    const id = newId();
    const exists = await this.db.global((q) => q.one('SELECT 1 FROM tenant WHERE code = $1', [input.code]));
    if (exists) throw conflict('tenant_exists', 'A tenant with this code already exists');
    return this.db.global(async (g) => {
      await g.query('INSERT INTO tenant (id, code, name, region, data_residency) VALUES ($1, $2, $3, $4, $4)', [
        id,
        input.code,
        input.name,
        input.region,
      ]);
      // The bootstrap runs in the same transaction, now bound to the new tenant.
      const q = await g.bindTenant(id);
      const root = await this.orgUnits.createRoot(q, input.name);
      const roles: Record<string, string> = {};
      for (const r of SYSTEM_ROLES) {
        const role = await this.roles.create(
          q,
          null,
          { code: r.code, name: r.name, permissions: r.permissions.map(([object, activity]) => ({ object, activity })) },
          true,
        );
        roles[r.code] = role.id;
      }
      const admin = await this.users.create(q, null, { ...input.admin, orgUnitId: root.id });
      await this.assignments.assign(
        q,
        null,
        { userId: admin.id, roleId: roles.TENANT_ADMIN!, scopeOrgId: root.id, includeChildren: true },
        true,
      );
      await this.events.record(q, 'tenant.created', { code: input.code });
      return { tenant: { id, code: input.code, name: input.name, region: input.region }, rootOrgUnitId: root.id, adminUserId: admin.id };
    });
  }

  list() {
    return this.db.global((q) => q.query('SELECT id, code, name, region, tier, status, created_at FROM tenant ORDER BY code'));
  }
}
