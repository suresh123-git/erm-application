import { Injectable } from '@nestjs/common';
import { z } from 'zod';
import { AuditService } from '../audit/audit.service.js';
import { conflict, notFound } from '../common/errors.js';
import { newId } from '../common/ids.js';
import type { Tx } from '../database/db.service.js';
import { assertDifferentActors, AuthzService } from '../iam/authz.service.js';
import { NotificationService } from '../notifications/notifications.js';

export const appetiteCreate = z.object({
  orgUnitId: z.string().uuid(),
  categoryId: z.string().uuid().nullable().default(null),
  statement: z.string().trim().min(10).max(4000),
  toleranceScore: z.number().min(0),
  validFrom: z.iso.date().optional(),
  validTo: z.iso.date().nullable().optional(),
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

  list(q: Tx) {
    return q.query(`SELECT ${COLS} FROM risk_appetite ORDER BY created_at`);
  }

  async create(q: Tx, actor: string, input: z.infer<typeof appetiteCreate>) {
    await this.authz.assert(q, actor, 'APPETITE', 'CHANGE', { orgUnitId: input.orgUnitId });
    const id = newId();
    const row = (await q.one(
      `INSERT INTO risk_appetite (tenant_id, id, org_unit_id, category_id, statement, tolerance_score, valid_from, valid_to, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, coalesce($7::date, current_date), $8, $9) RETURNING ${COLS}`,
      [q.tenantId, id, input.orgUnitId, input.categoryId, input.statement, input.toleranceScore, input.validFrom ?? null, input.validTo ?? null, actor],
    ))!;
    await this.audit.record(q, { objectType: 'RISK_APPETITE', objectId: id, action: 'create', after: { ...row } });
    return row;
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
  status(q: Tx) {
    return q.query(`
      SELECT a.id, a.org_unit_id, ou.name AS org_unit_name, a.category_id, c.code AS category_code, a.tolerance_score, a.statement,
             count(DISTINCT b.risk_id) FILTER (WHERE b.status = 'open') AS open_breaches,
             (SELECT max(s.score) FROM risk r JOIN org_unit ro ON ro.tenant_id = r.tenant_id AND ro.id = r.org_unit_id
                JOIN v_risk_current_score s ON s.risk_id = r.id AND s.score_type = 'residual'
               WHERE ro.path LIKE ou.path || '%' AND r.status = 'active') AS worst_residual
        FROM risk_appetite a
        JOIN org_unit ou ON ou.tenant_id = a.tenant_id AND ou.id = a.org_unit_id
        LEFT JOIN risk_category c ON c.tenant_id = a.tenant_id AND c.id = a.category_id
        LEFT JOIN appetite_breach b ON b.tenant_id = a.tenant_id AND b.appetite_id = a.id
       WHERE a.status = 'approved'
       GROUP BY a.tenant_id, a.id, ou.name, ou.path, c.code
       ORDER BY ou.path, c.code NULLS FIRST`);
  }

  breaches(q: Tx, status: 'open' | 'resolved' = 'open') {
    return q.query(
      `SELECT b.id, b.risk_id, r.risk_no, r.title, b.appetite_id, b.score, b.band_code, b.status, b.detected_at, b.resolved_at
         FROM appetite_breach b JOIN risk r ON r.tenant_id = b.tenant_id AND r.id = b.risk_id WHERE b.status = $1 ORDER BY b.detected_at DESC`,
      [status],
    );
  }
}
