import { Injectable } from '@nestjs/common';
import { z } from 'zod';
import { SecurityEventService } from '../audit/security-event.service.js';
import { badRequest, conflict, notFound } from '../common/errors.js';
import { newId } from '../common/ids.js';
import { Db } from '../database/db.service.js';
import { AssignmentService } from '../iam/assignments.js';
import { OrgUnitService } from '../iam/org-units.js';
import { RoleService } from '../iam/roles.js';
import { UserService } from '../iam/users.js';
import { TenantSeedService } from './seed.service.js';

export const createTenantSchema = z.object({
  code: z.string().regex(/^[a-z0-9][a-z0-9-]{1,39}$/, 'Use lower case letters, digits and hyphens'),
  name: z.string().trim().min(1).max(200),
  region: z.string().regex(/^[a-z]{2}$/).default('in'),
  // Defaults follow the region: India gets Asia/Kolkata and an April fiscal year.
  timeZone: z.string().min(1).max(64).optional(),
  fiscalYearStartMonth: z.number().int().min(1).max(12).optional(),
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
    private readonly seeder: TenantSeedService,
  ) {}

  /** Creates a tenant with its root org unit, system roles and first administrator, atomically. */
  async create(input: CreateTenant, opts: { sandboxOf?: string } = {}) {
    const id = newId();
    const exists = await this.db.global((q) => q.one('SELECT 1 FROM tenant WHERE code = $1', [input.code]));
    if (exists) throw conflict('tenant_exists', 'A tenant with this code already exists');
    return this.db.global(async (g) => {
      const tz = input.timeZone ?? (input.region === 'in' ? 'Asia/Kolkata' : 'UTC');
      if (!(await g.one('SELECT 1 FROM pg_timezone_names WHERE name = $1', [tz]))) throw badRequest('invalid_time_zone', 'Use an IANA time zone name such as Asia/Kolkata');
      const fy = input.fiscalYearStartMonth ?? (input.region === 'in' ? 4 : 1);
      await g.query('INSERT INTO tenant (id, code, name, region, data_residency, time_zone, fiscal_year_start_month, kind, parent_tenant_id) VALUES ($1, $2, $3, $4, $4, $5, $6, $7, $8)', [
        id, input.code, input.name, input.region, tz, fy, opts.sandboxOf ? 'sandbox' : 'production', opts.sandboxOf ?? null,
      ]);
      // The bootstrap runs in the same transaction, now bound to the new tenant.
      const q = await g.bindTenant(id);
      const root = await this.orgUnits.createRoot(q, input.name);
      await this.seeder.seed(q);
      const adminRole = (await this.roles.getByCode(q, 'TENANT_ADMIN'))!;
      const admin = await this.users.create(q, null, { ...input.admin, orgUnitId: root.id });
      await this.assignments.assign(
        q,
        null,
        { userId: admin.id, roleId: adminRole.id, scopeOrgId: root.id, includeChildren: true },
        true,
      );
      await this.events.record(q, 'tenant.created', { code: input.code });
      return { tenant: { id, code: input.code, name: input.name, region: input.region, timeZone: tz, fiscalYearStartMonth: fy }, rootOrgUnitId: root.id, adminUserId: admin.id };
    });
  }

  /** Re-runs the idempotent seed for one tenant, e.g. after an upgrade adds roles or permissions. */
  async reseed(id: string) {
    const exists = await this.db.global((q) => q.one('SELECT 1 FROM tenant WHERE id = $1', [id]));
    if (!exists) throw notFound('Tenant');
    return this.db.txAs(id, null, (q) => this.seeder.seed(q));
  }

  list() {
    return this.db.global((q) => q.query('SELECT id, code, name, region, tier, db_cluster, move_state, kind, parent_tenant_id, status, status_reason, time_zone, fiscal_year_start_month, limits, created_at FROM tenant ORDER BY code'));
  }
}
