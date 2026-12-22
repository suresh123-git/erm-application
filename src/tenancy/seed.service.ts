import { Injectable } from '@nestjs/common';
import { AuditService } from '../audit/audit.service.js';
import { newId } from '../common/ids.js';
import type { Tx } from '../database/db.service.js';
import { SYSTEM_ROLES } from '../iam/permissions.js';
import { DEFAULT_PROFILE } from '../risk/scoring.js';
import { ESG_CATEGORIES, ESG_METRICS } from '../esg/catalog.js';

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
  ...ESG_CATEGORIES.map((c) => ({ ...c, parent: 'ESG' })),
];
const DRIVERS = [
  ['PEOPLE', 'People'], ['PROCESS', 'Process'], ['SYSTEMS', 'Systems'], ['EXTERNAL', 'External events'], ['THIRD_PARTY', 'Third parties'],
];
const IMPACTS: [string, string, string][] = [
  ['FINANCIAL', 'Financial loss', 'currency'], ['REPUTATION', 'Reputation', 'rating'], ['REGULATORY', 'Regulatory', 'rating'],
  ['CUSTOMER', 'Customer harm', 'count'], ['OPERATIONS', 'Operational disruption', 'days'], ['SAFETY', 'Health and safety', 'rating'],
];
/**
 * Regulator feeds every tenant starts with (RCM-01). RBI and SEBI publish RSS; IRDAI, CERT-In and
 * MeitY publish listing pages or email alerts, so those start disabled or manual until the tenant
 * checks the page and link pattern (pages change without notice).
 */
export const REG_FEEDS: { regulator: string; name: string; kind: 'rss' | 'html_links' | 'manual'; url?: string; linkPattern?: string; enabled: boolean; note?: string }[] = [
  { regulator: 'RBI', name: 'Notifications', kind: 'rss', url: 'https://rbi.org.in/notifications_rss.xml', enabled: true },
  { regulator: 'RBI', name: 'Press releases', kind: 'rss', url: 'https://rbi.org.in/pressreleases_rss.xml', enabled: true },
  { regulator: 'SEBI', name: 'Circulars, press releases and orders', kind: 'rss', url: 'https://www.sebi.gov.in/sebirss.xml', enabled: true },
  { regulator: 'IRDAI', name: 'Circulars', kind: 'html_links', url: 'https://policyholder.gov.in/web/guest/circulars', linkPattern: '/documents/', enabled: false, note: 'No RSS. Check the listing page and link pattern before enabling, or post items from IRDAI email alerts.' },
  { regulator: 'CERT-In', name: 'Advisories', kind: 'manual', enabled: true, note: 'No RSS found. Post advisories through the intake API (for example from the CERT-In mailing list).' },
  { regulator: 'MeitY', name: 'Notifications', kind: 'manual', enabled: true, note: 'No RSS found. Post notifications through the intake API.' },
];

const RANGES: [string, string][] = [['PROGRAM', 'PGM-'], ['PROJECT', 'PRJ-'], ['PROJECT_RISK', 'PR-'], ['PROJECT_ESCALATION', 'ESC-'], ['CONFIG_PROMOTION', 'CP-'],['RISK', 'R-'], ['ACTION', 'A-'], ['CONTROL', 'C-'], ['CONTROL_TEST', 'CT-'], ['ISSUE', 'I-'], ['INCIDENT', 'INC-'],
  ['VENDOR', 'V-'], ['VENDOR_ASSESSMENT', 'VA-'], ['CONTRACT', 'CTR-'], ['PROCESS', 'BP-'], ['CONTINUITY_PLAN', 'PLN-'], ['EXERCISE', 'EX-'], ['ASSET', 'AS-'], ['SECURITY_FINDING', 'SF-'],
  ['AUDIT_ENTITY', 'AU-'], ['ENGAGEMENT', 'AE-'], ['AUDIT_FINDING', 'AF-'], ['POLICY', 'POL-'], ['ATTESTATION_CAMPAIGN', 'AC-'], ['QUANT_SCENARIO', 'QS-'],
  ['REG_CHANGE', 'RC-'], ['EMERGING_RISK', 'ER-'], ['AI_SYSTEM', 'AIS-']];
/**
 * Starting regulator clocks. Hours and triggers come from the compliance research and are pending
 * legal review; tenants adjust them. A rule fires when the incident matches its flags and the
 * incident's org unit (or an ancestor) carries one of its entity types.
 */
const REGULATOR_RULES: { code: string; regulator: string; description: string; hours: number; cyber?: boolean; personal?: boolean; entityTypes: string[]; ref: string }[] = [
  { code: 'CERTIN_6H', regulator: 'CERT-In', description: 'Report specified cyber incidents within 6 hours of noticing them (CERT-In directions, 28 Apr 2022)', hours: 6, cyber: true, entityTypes: ['india_body_corporate'], ref: 'IN_CERTIN_2022:CERTIN-1' },
  { code: 'RBI_CYBER_6H', regulator: 'RBI', description: 'Report cyber incidents to RBI on DAKSH within 6 hours of detection (RBI Cybersecurity, Technology: Risk, Resilience and Assurance Framework Directions 2026, Ch V-Z)', hours: 6, cyber: true, entityTypes: ['rbi_regulated_entity'], ref: 'IN_RBI_CYBER_2026:CTRRA-V-Z' },
  { code: 'SEBI_CYBER_6H', regulator: 'SEBI', description: 'Email SEBI within 6 hours of detecting a cyber incident, then file details on the incident portal within 24 hours (CSCRF; circular of 24 Aug 2026)', hours: 6, cyber: true, entityTypes: ['sebi_regulated_entity'], ref: 'IN_SEBI_CSCRF_2024:CSCRF-RS' },
  { code: 'IRDAI_CYBER_6H', regulator: 'IRDAI', description: 'Report cyber incidents to IRDAI within 6 hours of noticing them (IRDAI circulars of 2023 and 2025; confirm in the 2026 guidelines)', hours: 6, cyber: true, entityTypes: ['insurer'], ref: 'IN_IRDAI_ICS_2026:ICS26-INC' },
  { code: 'DPDP_72H', regulator: 'Data Protection Board of India', description: 'Detailed personal data breach report within 72 hours (DPDP Rules 2025, Rule 7)', hours: 72, personal: true, entityTypes: ['data_fiduciary'], ref: 'IN_DPDP_2023:DPDP-R7' },
  { code: 'GDPR_72H', regulator: 'EU supervisory authority', description: 'Notify a personal data breach within 72 hours where feasible (GDPR Art. 33)', hours: 72, personal: true, entityTypes: ['eu_personal_data'], ref: 'EU_GDPR:ART33' },
];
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
    await q.query('INSERT INTO an_cursor (tenant_id) VALUES ($1) ON CONFLICT DO NOTHING', [q.tenantId]);
    for (const f of REG_FEEDS) {
      await q.query(
        'INSERT INTO reg_feed (tenant_id, id, regulator, name, kind, url, link_pattern, enabled, note) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) ON CONFLICT (tenant_id, regulator, name) DO NOTHING',
        [q.tenantId, newId(), f.regulator, f.name, f.kind, f.url ?? null, f.linkPattern ?? null, f.enabled, f.note ?? null],
      );
    }
    for (const r of REGULATOR_RULES) {
      await q.query(
        `INSERT INTO regulator_rule (tenant_id, id, code, regulator, description, hours, when_cyber, when_personal, entity_types, requirement_ref)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) ON CONFLICT DO NOTHING`,
        [q.tenantId, newId(), r.code, r.regulator, r.description, r.hours, !!r.cyber, !!r.personal, r.entityTypes, r.ref],
      );
    }
    for (const m of ESG_METRICS) {
      await q.query(
        `INSERT INTO esg_metric (tenant_id, id, code, name, pillar, topic, unit, kind, aggregation, formula, decimals, higher_is_better, brsr_attribute, brsr_ref, ghg_scope, source)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, 'seed') ON CONFLICT (tenant_id, code) DO NOTHING`,
        [q.tenantId, newId(), m.code, m.name, m.pillar, m.topic, m.unit, m.formula ? 'derived' : 'input', m.aggregation ?? null, m.formula ? JSON.stringify(m.formula) : null, m.decimals ?? 2,
          m.higherIsBetter ?? null, m.brsrAttribute ?? null, m.brsrRef ?? null, m.ghgScope ?? null],
      );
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
