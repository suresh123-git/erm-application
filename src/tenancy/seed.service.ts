import { Injectable } from '@nestjs/common';
import { AuditService } from '../audit/audit.service.js';
import { newId } from '../common/ids.js';
import type { Tx } from '../database/db.service.js';
import { SYSTEM_ROLES } from '../iam/permissions.js';
import { DEFAULT_PROFILE } from '../risk/scoring.js';

/** Level 1 enterprise categories; operational risk uses the seven public Basel II event types. */
const TAXONOMY: { code: string; name: string; parent?: string }[] = [
  { code: 'STRATEGIC', name: 'Strategic' },
  { code: 'FINANCIAL', name: 'Financial' },
  { code: 'OPERATIONAL', name: 'Operational' },
  { code: 'COMPLIANCE', name: 'Compliance and regulatory' },
  { code: 'TECHNOLOGY', name: 'Technology and cyber' },
  { code: 'THIRD_PARTY', name: 'Third party' },
  { code: 'ESG', name: 'Environmental, social and governance' },
  { code: 'OP_INTERNAL_FRAUD', name: 'Internal fraud', parent: 'OPERATIONAL' },
  { code: 'OP_EXTERNAL_FRAUD', name: 'External fraud', parent: 'OPERATIONAL' },
  { code: 'OP_EMPLOYMENT', name: 'Employment practices and workplace safety', parent: 'OPERATIONAL' },
  { code: 'OP_CLIENTS', name: 'Clients, products and business practices', parent: 'OPERATIONAL' },
  { code: 'OP_PHYSICAL_ASSETS', name: 'Damage to physical assets', parent: 'OPERATIONAL' },
  { code: 'OP_DISRUPTION', name: 'Business disruption and system failures', parent: 'OPERATIONAL' },
  { code: 'OP_EXECUTION', name: 'Execution, delivery and process management', parent: 'OPERATIONAL' },
];
const DRIVERS = [
  ['PEOPLE', 'People'], ['PROCESS', 'Process'], ['SYSTEMS', 'Systems'], ['EXTERNAL', 'External events'], ['THIRD_PARTY', 'Third parties'],
];
const IMPACTS: [string, string, string][] = [
  ['FINANCIAL', 'Financial loss', 'currency'], ['REPUTATION', 'Reputation', 'rating'], ['REGULATORY', 'Regulatory', 'rating'],
  ['CUSTOMER', 'Customer harm', 'count'], ['OPERATIONS', 'Operational disruption', 'days'], ['SAFETY', 'Health and safety', 'rating'],
];
const RANGES: [string, string][] = [['RISK', 'R-'], ['ACTION', 'A-'], ['CONTROL', 'C-'], ['CONTROL_TEST', 'CT-'], ['ISSUE', 'I-']];
/** Starting retention for evidence; tenants set their own per regulator. */
const RETENTION: [string, number, string][] = [
  ['DEFAULT', 8, 'Starting value: Companies Act 2013 s.128(5) keeps books of account 8 years. Adjust per regulator.'],
];

/**
 * Idempotent tenant seed: system roles kept in step with code, starter taxonomy, default scoring
 * profile and number ranges. Runs at tenant creation and again after upgrades; never overwrites a
 * tenant's own changes to taxonomy, profiles or ranges.
 */
@Injectable()
export class TenantSeedService {
  constructor(private readonly audit: AuditService) {}

  async seed(q: Tx): Promise<{ rolesSynced: number }> {
    let rolesSynced = 0;
    for (const r of SYSTEM_ROLES) {
      await q.query(
        `INSERT INTO role (tenant_id, id, code, name, is_system) VALUES ($1, $2, $3, $4, true)
         ON CONFLICT (tenant_id, code) DO UPDATE SET name = EXCLUDED.name, is_system = true`,
        [q.tenantId, newId(), r.code, r.name],
      );
      const role = (await q.one<{ id: string }>('SELECT id FROM role WHERE code = $1', [r.code]))!;
      await q.query('DELETE FROM role_permission WHERE role_id = $1', [role.id]);
      await q.query(
        `INSERT INTO role_permission (tenant_id, role_id, permission_id)
         SELECT $1, $2, p.id FROM permission p JOIN unnest($3::text[], $4::text[]) AS w(o, a) ON w.o = p.object_code AND w.a = p.activity`,
        [q.tenantId, role.id, r.permissions.map((x) => x[0]), r.permissions.map((x) => x[1])],
      );
      rolesSynced++;
    }
    for (const c of TAXONOMY) {
      await q.query(
        `INSERT INTO risk_category (tenant_id, id, parent_id, code, name, source)
         VALUES ($1, $2, (SELECT id FROM risk_category WHERE code = $3), $4, $5, 'seed')
         ON CONFLICT (tenant_id, code) DO NOTHING`,
        [q.tenantId, newId(), c.parent ?? null, c.code, c.name],
      );
    }
    for (const [code, name] of DRIVERS) {
      await q.query('INSERT INTO driver_category (tenant_id, id, code, name) VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING', [q.tenantId, newId(), code, name]);
    }
    for (const [code, name, unit] of IMPACTS) {
      await q.query('INSERT INTO impact_category (tenant_id, id, code, name, unit) VALUES ($1, $2, $3, $4, $5) ON CONFLICT DO NOTHING', [
        q.tenantId, newId(), code, name, unit,
      ]);
    }
    if (!(await q.one('SELECT 1 FROM scoring_profile LIMIT 1'))) {
      await q.query(
        `INSERT INTO scoring_profile (tenant_id, id, code, version, name, status, definition, effective_from, activated_at)
         VALUES ($1, $2, 'DEFAULT', 1, 'Default 5 x 5 likelihood and impact', 'active', $3, current_date, now())`,
        [q.tenantId, newId(), JSON.stringify(DEFAULT_PROFILE)],
      );
    }
    for (const [type, prefix] of RANGES) {
      await q.query('INSERT INTO number_range (tenant_id, object_type, prefix) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING', [q.tenantId, type, prefix]);
    }
    for (const [type, years, basis] of RETENTION) {
      await q.query('INSERT INTO retention_rule (tenant_id, object_type, years, basis) VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING', [q.tenantId, type, years, basis]);
    }
    await this.audit.record(q, {
      objectType: 'TENANT_SEED',
      objectId: q.tenantId!,
      action: 'update',
      before: null,
      after: { systemRoles: SYSTEM_ROLES.map((r) => `${r.code}:${r.permissions.length}`), categories: TAXONOMY.length, ranges: RANGES.map((r) => r[0]) },
    });
    return { rolesSynced };
  }
}
