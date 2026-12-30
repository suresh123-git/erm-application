import { Controller, Get, HttpStatus } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Context } from '../common/context.js';
import { ApiError } from '../common/errors.js';
import { Db } from '../database/db.service.js';
import { AuthzService } from './authz.service.js';

/** Each fact, and the permission that opens the matching Administration section. */
const FACTS = {
  members: [['IAM_USER', 'DISPLAY']],
  roles: [['IAM_ROLE', 'DISPLAY']],
  riskCategories: [['CONFIG', 'DISPLAY']],
  scoring: [['CONFIG', 'DISPLAY']],
  workflows: [['WORKFLOW', 'DISPLAY']],
  orgUnits: [
    ['ORG_UNIT', 'CREATE'],
    ['ORG_UNIT', 'CHANGE'],
  ],
  objectives: [['OBJECTIVE', 'CHANGE']],
} as const satisfies Record<string, readonly (readonly [string, string])[]>;

type Fact = keyof typeof FACTS;

/** Who may open Administration at all: the same list the web navigation uses (web/src/shell/nav.ts). */
const ADMIN_GATE = [
  ['IAM_USER', 'DISPLAY'],
  ['IAM_ROLE', 'DISPLAY'],
  ['CONFIG', 'CHANGE'],
  ['ORG_UNIT', 'CHANGE'],
  ['TENANT', 'SECURITY'],
  ['TENANT', 'EXPORT'],
  ['INTEGRATION', 'DISPLAY'],
  ['SECURITY_EVENT', 'DISPLAY'],
  ['AI', 'CONFIGURE'],
  ['AI', 'LOGS'],
  ['TENANT_KEY', 'DISPLAY'],
] as const;

/**
 * Counts for the Administration overview in one call (R1). Read only. A fact the person can't
 * open is null rather than counted, so the page never shows what the section would refuse.
 */
@ApiTags('Administration')
@ApiBearerAuth()
@Controller('admin')
export class AdminSummaryController {
  constructor(
    private readonly db: Db,
    private readonly authz: AuthzService,
  ) {}

  @Get('summary')
  summary() {
    const userId = Context.require().userId!;
    return this.db.tx(async (q) => {
      let admin = false;
      for (const [o, a] of ADMIN_GATE) if (!admin) admin = await this.authz.has(q, userId, o, a, { scope: 'any' });
      if (!admin) throw new ApiError(HttpStatus.FORBIDDEN, 'forbidden', 'Administration needs an administrative permission');
      const allowed = {} as Record<Fact, boolean>;
      for (const [fact, perms] of Object.entries(FACTS) as [Fact, readonly (readonly [string, string])[]][]) {
        let ok = false;
        for (const [o, a] of perms) if (!ok) ok = await this.authz.has(q, userId, o, a, { scope: 'any' });
        allowed[fact] = ok;
      }
      const count = async (sql: string) => (await q.one<{ n: number }>(sql))!.n;
      const [members, roles, riskCategories, scoring, workflows, orgUnits, objectives] = await Promise.all([
        allowed.members ? q.one<{ active: number; total: number }>(`SELECT count(*) FILTER (WHERE status = 'active')::int AS active, count(*)::int AS total FROM app_user`) : null,
        allowed.roles ? count('SELECT count(*)::int AS n FROM role') : null,
        allowed.riskCategories
          ? q.one<{ total: number; topLevel: number }>(`SELECT count(*)::int AS total, count(*) FILTER (WHERE parent_id IS NULL)::int AS top_level FROM risk_category WHERE active`)
          : null,
        allowed.scoring
          ? q.one<{ name: string; version: number; effectiveFrom: string | null }>(
              `SELECT name, version, effective_from::text AS effective_from FROM scoring_profile WHERE status = 'active' ORDER BY version DESC LIMIT 1`,
            )
          : null,
        allowed.workflows ? count(`SELECT count(*)::int AS n FROM workflow_def WHERE status = 'active'`) : null,
        allowed.orgUnits ? count('SELECT count(*)::int AS n FROM org_unit') : null,
        allowed.objectives ? count('SELECT count(*)::int AS n FROM objective') : null,
      ]);
      // visible says which facts the person may see, so a missing scoring profile isn't mistaken for a hidden one.
      const visible = (Object.keys(allowed) as Fact[]).filter((f) => allowed[f]);
      return { visible, members, roles, riskCategories, scoring: scoring ?? null, workflows, orgUnits, objectives };
    });
  }
}
