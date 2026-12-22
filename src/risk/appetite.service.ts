import { Injectable } from '@nestjs/common';
import { z } from 'zod';
import { AuditService } from '../audit/audit.service.js';
import { badRequest, conflict, notFound } from '../common/errors.js';
import { newId } from '../common/ids.js';
import type { Tx } from '../database/db.service.js';
import { assertDifferentActors, AuthzService, coversOrg } from '../iam/authz.service.js';
import { NotificationService } from '../notifications/notifications.js';

export const appetiteCreate = z.object({
  orgUnitId: z.string().uuid(),
  categoryId: z.string().uuid().nullable().default(null),
  statement: z.string().trim().min(10).max(4000),
  toleranceScore: z.number().min(0),
  validFrom: z.iso.date().optional(),
  validTo: z.iso.date().nullable().optional(),
  // KRI limits that are part of this appetite (APP-02): breached when a captured value goes past the limit.
  kriLimits: z.array(z.object({ indicatorId: z.string().uuid(), limit: z.number().finite() })).max(50).default([]),
});

interface Appetite { id: string; orgUnitId: string; categoryId: string | null; toleranceScore: string; status: string; createdBy: string }
const COLS = 'id, org_unit_id, category_id, statement, tolerance_score, status, valid_from, valid_to, approved_by, approved_at, version, created_by';

/**
 * Appetite is set per org unit and, optionally, per risk category. For a risk, the applicable
 * statement is the most specific approved one: nearest org unit up the tree, then nearest category
 * up the taxonomy, with a category-specific statement beating a general one at the same unit.
 */
@Injectable()
export class AppetiteService {
  constructor(
    private readonly audit: AuditService,
    private readonly authz: AuthzService,
    private readonly notifications: NotificationService,
  ) {}

  /**
   * A statement is visible to a user whose scope covers its org unit, or covers any unit below it
   * (a group-level statement applies to every unit underneath). A sibling unit's statement is not.
   */
  private visible(alias: string, unitAlias: string) {
    return `(${coversOrg('APPETITE', 'DISPLAY', `${alias}.org_unit_id`, '$1')}
      OR EXISTS (SELECT 1 FROM org_unit cu WHERE cu.tenant_id = ${unitAlias}.tenant_id AND cu.path LIKE ${unitAlias}.path || '%' AND ${coversOrg('APPETITE', 'DISPLAY', 'cu.id', '$1')}))`;
  }

  list(q: Tx, user: string) {
    return q.query(
      `SELECT ${COLS.split(', ').map((c) => `a.${c}`).join(', ')} FROM risk_appetite a JOIN org_unit au ON au.tenant_id = a.tenant_id AND au.id = a.org_unit_id
        WHERE ${this.visible('a', 'au')} ORDER BY a.created_at`,
      [user],
    );
  }

  async create(q: Tx, actor: string, input: z.infer<typeof appetiteCreate>) {
    await this.authz.assert(q, actor, 'APPETITE', 'CHANGE', { orgUnitId: input.orgUnitId });
    const id = newId();
    const row = (await q.one(
      `INSERT INTO risk_appetite (tenant_id, id, org_unit_id, category_id, statement, tolerance_score, valid_from, valid_to, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, coalesce($7::date, current_date), $8, $9) RETURNING ${COLS}`,
      [q.tenantId, id, input.orgUnitId, input.categoryId, input.statement, input.toleranceScore, input.validFrom ?? null, input.validTo ?? null, actor],
    ))!;
    for (const k of input.kriLimits) {
      if (!(await q.one('SELECT 1 FROM indicator WHERE id = $1', [k.indicatorId]))) throw badRequest('invalid_indicator', 'An indicator in kriLimits does not exist');
      await q.query('INSERT INTO appetite_kri_limit (tenant_id, appetite_id, indicator_id, limit_value) VALUES ($1, $2, $3, $4) ON CONFLICT (tenant_id, appetite_id, indicator_id) DO UPDATE SET limit_value = EXCLUDED.limit_value', [q.tenantId, id, k.indicatorId, k.limit]);
    }
    await this.audit.record(q, { objectType: 'RISK_APPETITE', objectId: id, action: 'create', after: { ...row, kriLimits: input.kriLimits.map((k) => `${k.indicatorId}:${k.limit}`).join(',') } });
    return { ...row, kriLimits: await this.kriLimits(q, id) };
  }

  kriLimits(q: Tx, appetiteId: string) {
    return q.query('SELECT l.indicator_id, i.code, i.name, i.direction, l.limit_value FROM appetite_kri_limit l JOIN indicator i ON i.tenant_id = l.tenant_id AND i.id = l.indicator_id WHERE l.appetite_id = $1 ORDER BY i.code', [appetiteId]);
  }

  /**
   * KRI against the approved appetite limit (APP-02). The newest approved statement carrying a limit
   * for the indicator applies. Opens, updates or resolves the indicator's breach and alerts risk
   * managers covering the indicator and its owner when a breach opens.
   */
  async evaluateKri(q: Tx, indicatorId: string, value: number): Promise<'breach' | 'within' | 'no_limit'> {
    const l = await q.one<{ appetiteId: string; limitValue: string; direction: string; code: string; orgUnitId: string; ownerId: string }>(
      `SELECT l.appetite_id, l.limit_value, i.direction, i.code, i.org_unit_id, i.owner_id FROM appetite_kri_limit l
         JOIN risk_appetite a ON a.tenant_id = l.tenant_id AND a.id = l.appetite_id AND a.status = 'approved'
              AND current_date >= a.valid_from AND (a.valid_to IS NULL OR current_date <= a.valid_to)
         JOIN indicator i ON i.tenant_id = l.tenant_id AND i.id = l.indicator_id
        WHERE l.indicator_id = $1 ORDER BY a.approved_at DESC LIMIT 1`,
      [indicatorId],
    );
    const open = await q.one<{ id: string }>("SELECT id FROM appetite_breach WHERE indicator_id = $1 AND status = 'open'", [indicatorId]);
    const limit = l ? Number(l.limitValue) : null;
    const beyond = l && limit !== null && (l.direction === 'higher_is_worse' ? value > limit : value < limit);
    if (!beyond) {
      if (open) await q.query("UPDATE appetite_breach SET status = 'resolved', resolved_at = now(), value = $2 WHERE id = $1", [open.id, value]);
      return l ? 'within' : 'no_limit';
    }
    if (open) {
      await q.query('UPDATE appetite_breach SET value = $2, appetite_id = $3 WHERE id = $1', [open.id, value, l.appetiteId]);
      return 'breach';
    }
    await q.query('INSERT INTO appetite_breach (tenant_id, id, indicator_id, appetite_id, value) VALUES ($1, $2, $3, $4, $5)', [q.tenantId, newId(), indicatorId, l.appetiteId, value]);
    const role = await q.one<{ id: string }>("SELECT id FROM role WHERE code = 'RISK_MANAGER'");
    const managers = role ? await this.authz.roleHolders(q, role.id, l.orgUnitId) : [];
    await this.notifications.notify(q, [...managers, l.ownerId], 'appetite.breach', { indicatorId, indicatorCode: l.code, value, limit });
    return 'breach';
  }

  /** A different person from the drafter approves (segregation of duties); approval supersedes the previous statement. */
  async approve(q: Tx, actor: string, id: string) {
    const a = await q.one<Appetite>(`SELECT ${COLS} FROM risk_appetite WHERE id = $1 FOR UPDATE`, [id]);
    if (!a) throw notFound('Appetite statement');
    if (a.status !== 'draft') throw conflict('invalid_status', 'Only draft statements can be approved');
    assertDifferentActors(a.createdBy, actor, 'you cannot approve an appetite statement you drafted');
    await this.authz.assert(q, actor, 'APPETITE', 'APPROVE', { orgUnitId: a.orgUnitId });
    const superseded = await q.query<{ id: string }>(
      `UPDATE risk_appetite SET status = 'retired', valid_to = current_date, version = version + 1, updated_at = now()
        WHERE status = 'approved' AND org_unit_id = $1 AND category_id IS NOT DISTINCT FROM $2 RETURNING id`,
      [a.orgUnitId, a.categoryId],
    );
    const row = (await q.one(
      `UPDATE risk_appetite SET status = 'approved', approved_by = $2, approved_at = now(), version = version + 1, updated_at = now() WHERE id = $1 RETURNING ${COLS}`,
      [id, actor],
    ))!;
    await this.audit.record(q, { objectType: 'RISK_APPETITE', objectId: id, action: 'update', before: { status: 'draft' }, after: { status: 'approved', supersedes: superseded.map((s) => s.id) } });
    // A new or tighter statement applies at once to risks already scored, not only to the next assessment.
    const scored = await q.query<{ riskId: string; score: string; bandCode: string }>(
      `SELECT c.risk_id, c.score, c.band_code FROM risk_score_current c JOIN risk r ON r.tenant_id = c.tenant_id AND r.id = c.risk_id
         JOIN org_unit ou ON ou.tenant_id = r.tenant_id AND ou.id = r.org_unit_id
        WHERE c.score_type = 'residual' AND r.status = 'active' AND ou.path LIKE (SELECT path FROM org_unit WHERE id = $1) || '%'`,
      [a.orgUnitId],
    );
    for (const s of scored) await this.evaluate(q, s.riskId, Number(s.score), s.bandCode);
    // KRI limits apply at once to each indicator's latest value.
    const latest = await q.query<{ indicatorId: string; value: string }>(
      `SELECT l.indicator_id, (SELECT v.value FROM indicator_value v WHERE v.tenant_id = l.tenant_id AND v.indicator_id = l.indicator_id ORDER BY v.period_end DESC LIMIT 1) AS value
         FROM appetite_kri_limit l WHERE l.appetite_id = $1`,
      [id],
    );
    for (const k of latest) if (k.value !== null) await this.evaluateKri(q, k.indicatorId, Number(k.value));
    return row;
  }

  /** The approved statement that applies to a risk, or undefined. */
  applicable(q: Tx, riskId: string) {
    return q.one<{ id: string; toleranceScore: string }>(
      `WITH RECURSIVE cat AS (
         SELECT c.id, c.parent_id, 0 AS d FROM risk_category c JOIN risk r ON r.tenant_id = c.tenant_id AND r.category_id = c.id WHERE r.id = $1
         UNION ALL SELECT p.id, p.parent_id, cat.d + 1 FROM risk_category p JOIN cat ON p.id = cat.parent_id)
       SELECT a.id, a.tolerance_score
         FROM risk r
         JOIN org_unit ro ON ro.tenant_id = r.tenant_id AND ro.id = r.org_unit_id
         JOIN risk_appetite a ON a.status = 'approved' AND current_date >= a.valid_from AND (a.valid_to IS NULL OR current_date <= a.valid_to)
         JOIN org_unit ao ON ao.tenant_id = a.tenant_id AND ao.id = a.org_unit_id AND ro.path LIKE ao.path || '%'
         LEFT JOIN cat ON cat.id = a.category_id
        WHERE r.id = $1 AND (a.category_id IS NULL OR cat.id IS NOT NULL)
        ORDER BY length(ao.path) DESC, coalesce(cat.d, 1000) ASC
        LIMIT 1`,
      [riskId],
    );
  }

  /**
   * Called when a residual score is approved. Opens a breach (and tells risk managers covering the
   * risk) when the score exceeds tolerance; resolves the open breach when it no longer does.
   */
  async evaluate(q: Tx, riskId: string, score: number, band: string): Promise<'breach' | 'within' | 'no_appetite'> {
    const a = await this.applicable(q, riskId);
    const open = await q.one<{ id: string }>("SELECT id FROM appetite_breach WHERE risk_id = $1 AND status = 'open'", [riskId]);
    if (!a || score <= Number(a.toleranceScore)) {
      if (open) await q.query("UPDATE appetite_breach SET status = 'resolved', resolved_at = now() WHERE id = $1", [open.id]);
      return a ? 'within' : 'no_appetite';
    }
    if (open) {
      await q.query('UPDATE appetite_breach SET score = $2, band_code = $3, appetite_id = $4 WHERE id = $1', [open.id, score, band, a.id]);
    } else {
      await q.query('INSERT INTO appetite_breach (tenant_id, id, risk_id, appetite_id, score, band_code) VALUES ($1, $2, $3, $4, $5, $6)', [
        q.tenantId, newId(), riskId, a.id, score, band,
      ]);
      const risk = (await q.one<{ orgUnitId: string; ownerId: string; riskNo: string }>('SELECT org_unit_id, owner_id, risk_no FROM risk WHERE id = $1', [riskId]))!;
      const role = await q.one<{ id: string }>("SELECT id FROM role WHERE code = 'RISK_MANAGER'");
      const managers = role ? await this.authz.roleHolders(q, role.id, risk.orgUnitId) : [];
      await this.notifications.notify(q, [...managers, risk.ownerId], 'appetite.breach', { riskId, riskNo: risk.riskNo, score, band, tolerance: Number(a.toleranceScore) });
    }
    return 'breach';
  }

  /** Appetite against actual: per statement, risks in scope, worst residual and open breaches. */
  status(q: Tx, user: string) {
    return q.query(`
      SELECT a.id, a.org_unit_id, ou.name AS org_unit_name, a.category_id, c.code AS category_code, a.tolerance_score, a.statement,
             count(DISTINCT b.risk_id) FILTER (WHERE b.status = 'open') AS open_breaches,
             count(DISTINCT b.indicator_id) FILTER (WHERE b.status = 'open') AS open_kri_breaches,
             (SELECT count(*) FROM appetite_kri_limit l WHERE l.tenant_id = a.tenant_id AND l.appetite_id = a.id) AS kri_limits,
             (SELECT max(s.score) FROM risk r JOIN org_unit ro ON ro.tenant_id = r.tenant_id AND ro.id = r.org_unit_id
                JOIN v_risk_current_score s ON s.risk_id = r.id AND s.score_type = 'residual'
               WHERE ro.path LIKE ou.path || '%' AND r.status = 'active') AS worst_residual
        FROM risk_appetite a
        JOIN org_unit ou ON ou.tenant_id = a.tenant_id AND ou.id = a.org_unit_id
        LEFT JOIN risk_category c ON c.tenant_id = a.tenant_id AND c.id = a.category_id
        LEFT JOIN appetite_breach b ON b.tenant_id = a.tenant_id AND b.appetite_id = a.id
       WHERE a.status = 'approved' AND ${this.visible('a', 'ou')}
       GROUP BY a.tenant_id, a.id, ou.name, ou.path, c.code
       ORDER BY ou.path, c.code NULLS FIRST`, [user]);
  }

  breaches(q: Tx, user: string, status: 'open' | 'resolved' = 'open') {
    return q.query(
      `SELECT b.id, b.risk_id, r.risk_no, r.title, b.indicator_id, i.code AS indicator_code, i.name AS indicator_name, b.value,
              b.appetite_id, b.score, b.band_code, b.status, b.detected_at, b.resolved_at
         FROM appetite_breach b
         LEFT JOIN risk r ON r.tenant_id = b.tenant_id AND r.id = b.risk_id
         LEFT JOIN indicator i ON i.tenant_id = b.tenant_id AND i.id = b.indicator_id
        WHERE b.status = $2 AND (${coversOrg('RISK', 'DISPLAY', 'r.org_unit_id', '$1')} OR ${coversOrg('INDICATOR', 'DISPLAY', 'i.org_unit_id', '$1')})
        ORDER BY b.detected_at DESC`,
      [user, status],
    );
  }
}
