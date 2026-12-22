import { Injectable } from '@nestjs/common';
import { z } from 'zod';
import { AuditService } from '../audit/audit.service.js';
import { badRequest, conflict, notFound } from '../common/errors.js';
import { newId } from '../common/ids.js';
import { Tx } from '../database/db.service.js';
import { AuthzService, coversOrg } from '../iam/authz.service.js';

export const relationInput = z.object({
  fromRiskId: z.string().uuid(),
  toRiskId: z.string().uuid(),
  kind: z.enum(['causes', 'amplifies', 'correlates']),
  strength: z.enum(['weak', 'moderate', 'strong']).default('moderate'),
  note: z.string().trim().max(2000).optional(),
});
export const relationKey = relationInput.pick({ fromRiskId: true, toRiskId: true, kind: true });
export const bowtieItemInput = z.object({
  side: z.enum(['cause', 'consequence']),
  title: z.string().trim().min(3).max(300),
  description: z.string().max(4000).optional(),
  sortOrder: z.number().int().min(0).max(1000).default(0),
  controlIds: z.array(z.string().uuid()).max(30).default([]),
});
export const bowtieItemUpdate = bowtieItemInput.omit({ side: true }).partial();

const STRENGTH = { weak: 1, moderate: 2, strong: 3 } as const;

@Injectable()
export class RiskGraphService {
  constructor(
    private readonly audit: AuditService,
    private readonly authz: AuthzService,
  ) {}

  private async risk(q: Tx, user: string, id: string) {
    const r = await q.one<{ id: string; riskNo: string; title: string; orgUnitId: string; status: string }>('SELECT id, risk_no, title, org_unit_id, status FROM risk WHERE id = $1', [id]);
    if (!r || !(await this.authz.has(q, user, 'RISK', 'DISPLAY', { orgUnitId: r.orgUnitId }))) throw notFound('Risk');
    return r;
  }

  // ---------- relations (COR-01) ----------

  /**
   * Causal chains must not loop: "A causes B causes A" is a modelling error. Amplification may be
   * mutual; correlation is symmetric and stored once.
   */
  async relate(q: Tx, actor: string, input: z.infer<typeof relationInput>) {
    if (input.fromRiskId === input.toRiskId) throw badRequest('self_relation', 'A risk cannot be related to itself');
    const a = await this.risk(q, actor, input.fromRiskId);
    const b = await this.risk(q, actor, input.toRiskId);
    await this.authz.assert(q, actor, 'RISK', 'CHANGE', { orgUnitId: a.orgUnitId });
    let [from, to] = [input.fromRiskId, input.toRiskId];
    if (input.kind === 'correlates' && from > to) [from, to] = [to, from];
    if (input.kind === 'causes') {
      const loop = await q.one(
        `WITH RECURSIVE down(id) AS (SELECT $1::uuid UNION SELECT r.to_risk_id FROM risk_relation r JOIN down ON r.from_risk_id = down.id WHERE r.kind = 'causes')
         SELECT 1 FROM down WHERE id = $2`,
        [to, from],
      );
      if (loop) throw conflict('causal_loop', `${b.riskNo} already leads to ${a.riskNo} through other causes; that would make a loop`);
    }
    await q.query(
      `INSERT INTO risk_relation (tenant_id, from_risk_id, to_risk_id, kind, strength, note, created_by) VALUES ($1, $2, $3, $4, $5, $6, $7)
       ON CONFLICT (tenant_id, from_risk_id, to_risk_id, kind) DO UPDATE SET strength = EXCLUDED.strength, note = EXCLUDED.note`,
      [q.tenantId, from, to, input.kind, input.strength, input.note ?? null, actor],
    );
    await this.audit.record(q, { objectType: 'RISK', objectId: from, action: 'update', before: null, after: { relation: { to, kind: input.kind, strength: input.strength } } });
    return this.graph(q, actor, input.fromRiskId, 1);
  }

  async unrelate(q: Tx, actor: string, input: z.infer<typeof relationKey>) {
    const a = await this.risk(q, actor, input.fromRiskId);
    await this.authz.assert(q, actor, 'RISK', 'CHANGE', { orgUnitId: a.orgUnitId });
    let [from, to] = [input.fromRiskId, input.toRiskId];
    if (input.kind === 'correlates' && from > to) [from, to] = [to, from];
    const r = await q.one('DELETE FROM risk_relation WHERE from_risk_id = $1 AND to_risk_id = $2 AND kind = $3 RETURNING 1', [from, to, input.kind]);
    if (!r) throw notFound('Relation');
    await this.audit.record(q, { objectType: 'RISK', objectId: from, action: 'update', before: { relation: { to, kind: input.kind } }, after: null });
    return { removed: true };
  }

  /**
   * The neighbourhood of a risk, up to `depth` steps in either direction, as nodes and edges.
   * Risks the user cannot see are left out, along with their edges.
   */
  async graph(q: Tx, user: string, riskId: string, depth: number) {
    await this.risk(q, user, riskId);
    const edges = await q.query<{ fromRiskId: string; toRiskId: string; kind: string; strength: keyof typeof STRENGTH; note: string | null }>(
      `WITH RECURSIVE hood(id, d) AS (
         SELECT $1::uuid, 0
         UNION
         SELECT CASE WHEN r.from_risk_id = h.id THEN r.to_risk_id ELSE r.from_risk_id END, h.d + 1
           FROM risk_relation r JOIN hood h ON (r.from_risk_id = h.id OR r.to_risk_id = h.id) WHERE h.d < $2)
       SELECT DISTINCT r.from_risk_id, r.to_risk_id, r.kind, r.strength, r.note FROM risk_relation r
        WHERE r.from_risk_id IN (SELECT id FROM hood) AND r.to_risk_id IN (SELECT id FROM hood)`,
      [riskId, depth],
    );
    return this.assemble(q, user, edges, riskId);
  }

  /** The whole visible graph, for the risk-network view. */
  async fullGraph(q: Tx, user: string) {
    const edges = await q.query<{ fromRiskId: string; toRiskId: string; kind: string; strength: keyof typeof STRENGTH; note: string | null }>(
      'SELECT from_risk_id, to_risk_id, kind, strength, note FROM risk_relation LIMIT 20000',
    );
    return this.assemble(q, user, edges, null);
  }

  private async assemble(q: Tx, user: string, edges: { fromRiskId: string; toRiskId: string; kind: string; strength: keyof typeof STRENGTH; note: string | null }[], centre: string | null) {
    const ids = [...new Set([...(centre ? [centre] : []), ...edges.flatMap((e) => [e.fromRiskId, e.toRiskId])])];
    const nodes = await q.query<{ id: string }>(
      `SELECT r.id, r.risk_no, r.title, r.status, r.org_unit_id, rc.band_code AS residual_band, rc.score::float8 AS residual_score
         FROM risk r LEFT JOIN risk_score_current rc ON rc.tenant_id = r.tenant_id AND rc.risk_id = r.id AND rc.score_type = 'residual'
        WHERE r.id = ANY($1) AND ${coversOrg('RISK', 'DISPLAY', 'r.org_unit_id', '$2')}`,
      [ids, user],
    );
    const visible = new Set(nodes.map((n) => n.id));
    const shown = edges.filter((e) => visible.has(e.fromRiskId) && visible.has(e.toRiskId));
    // Influence: how many risks each one causes or amplifies, weighted by strength.
    const out = new Map<string, number>();
    for (const e of shown) if (e.kind !== 'correlates') out.set(e.fromRiskId, (out.get(e.fromRiskId) ?? 0) + STRENGTH[e.strength]);
    return {
      centre,
      nodes: nodes.map((n) => ({ ...n, influence: out.get(n.id) ?? 0 })),
      edges: shown.map((e) => ({ ...e, directed: e.kind !== 'correlates' })),
      hiddenNodes: ids.length - visible.size,
    };
  }

  /** Risk pairs marked as correlated, for use as stated assumptions in quantification. */
  correlated(q: Tx, user: string) {
    return q.query(
      `SELECT r.from_risk_id, a.risk_no AS from_risk_no, r.to_risk_id, b.risk_no AS to_risk_no, r.strength, r.note FROM risk_relation r
         JOIN risk a ON a.tenant_id = r.tenant_id AND a.id = r.from_risk_id JOIN risk b ON b.tenant_id = r.tenant_id AND b.id = r.to_risk_id
        WHERE r.kind = 'correlates' AND ${coversOrg('RISK', 'DISPLAY', 'a.org_unit_id', '$1')} AND ${coversOrg('RISK', 'DISPLAY', 'b.org_unit_id', '$1')}`,
      [user],
    );
  }

  // ---------- bow-tie (COR-02) ----------

  private async checkControls(q: Tx, riskId: string, ids: string[]) {
    if (!ids.length) return;
    const n = (await q.one<{ n: number }>('SELECT count(*)::int AS n FROM risk_control WHERE risk_id = $1 AND control_id = ANY($2)', [riskId, ids]))!.n;
    if (n !== new Set(ids).size) throw badRequest('invalid_barrier', 'A barrier must be a control already linked to this risk');
  }

  async addItem(q: Tx, actor: string, riskId: string, input: z.infer<typeof bowtieItemInput>) {
    const r = await this.risk(q, actor, riskId);
    await this.authz.assert(q, actor, 'RISK', 'CHANGE', { orgUnitId: r.orgUnitId });
    await this.checkControls(q, riskId, input.controlIds);
    const id = newId();
    await q.query('INSERT INTO bowtie_item (tenant_id, id, risk_id, side, title, description, sort_order) VALUES ($1, $2, $3, $4, $5, $6, $7)', [
      q.tenantId, id, riskId, input.side, input.title, input.description ?? null, input.sortOrder,
    ]);
    for (const c of new Set(input.controlIds)) await q.query('INSERT INTO bowtie_barrier (tenant_id, item_id, control_id) VALUES ($1, $2, $3)', [q.tenantId, id, c]);
    await this.audit.record(q, { objectType: 'RISK', objectId: riskId, action: 'update', before: null, after: { bowtieItemAdded: { id, ...input } } });
    return this.bowtie(q, actor, riskId);
  }

  async updateItem(q: Tx, actor: string, itemId: string, input: z.infer<typeof bowtieItemUpdate>) {
    const it = await q.one<{ riskId: string }>('SELECT risk_id FROM bowtie_item WHERE id = $1', [itemId]);
    if (!it) throw notFound('Bow-tie item');
    const r = await this.risk(q, actor, it.riskId);
    await this.authz.assert(q, actor, 'RISK', 'CHANGE', { orgUnitId: r.orgUnitId });
    await q.query('UPDATE bowtie_item SET title = coalesce($2, title), description = coalesce($3, description), sort_order = coalesce($4, sort_order) WHERE id = $1', [
      itemId, input.title ?? null, input.description ?? null, input.sortOrder ?? null,
    ]);
    if (input.controlIds) {
      await this.checkControls(q, it.riskId, input.controlIds);
      await q.query('DELETE FROM bowtie_barrier WHERE item_id = $1', [itemId]);
      for (const c of new Set(input.controlIds)) await q.query('INSERT INTO bowtie_barrier (tenant_id, item_id, control_id) VALUES ($1, $2, $3)', [q.tenantId, itemId, c]);
    }
    await this.audit.record(q, { objectType: 'RISK', objectId: it.riskId, action: 'update', before: null, after: { bowtieItemChanged: { id: itemId, ...input } } });
    return this.bowtie(q, actor, it.riskId);
  }

  async removeItem(q: Tx, actor: string, itemId: string) {
    const it = await q.one<{ riskId: string; title: string }>('SELECT risk_id, title FROM bowtie_item WHERE id = $1', [itemId]);
    if (!it) throw notFound('Bow-tie item');
    const r = await this.risk(q, actor, it.riskId);
    await this.authz.assert(q, actor, 'RISK', 'CHANGE', { orgUnitId: r.orgUnitId });
    await q.query('DELETE FROM bowtie_barrier WHERE item_id = $1', [itemId]);
    await q.query('DELETE FROM bowtie_item WHERE id = $1', [itemId]);
    await this.audit.record(q, { objectType: 'RISK', objectId: it.riskId, action: 'update', before: { bowtieItem: it.title }, after: null });
    return this.bowtie(q, actor, it.riskId);
  }

  /**
   * The bow-tie: causes on the left with their preventive barriers, the risk in the middle, and
   * consequences on the right with their mitigating barriers. Upstream risks that cause this one
   * and downstream risks it causes are added as causes and consequences. Barriers carry their
   * latest test result, and gaps are listed (a cause or consequence with no barrier, or only
   * barriers that failed their last test).
   */
  async bowtie(q: Tx, user: string, riskId: string) {
    const r = await this.risk(q, user, riskId);
    const items = await q.query<{ id: string; side: string; title: string; description: string | null; sortOrder: number }>(
      'SELECT id, side, title, description, sort_order FROM bowtie_item WHERE risk_id = $1 ORDER BY side, sort_order, title',
      [riskId],
    );
    const barriers = await q.query<{ itemId: string; controlId: string; controlNo: string; title: string; type: string; lastResult: string | null; designRating: string }>(
      `SELECT b.item_id, c.id AS control_id, c.control_no, c.title, c.type, rc.design_rating,
              (SELECT ct.result FROM control_test ct WHERE ct.control_id = c.id AND ct.status = 'signed_off' AND ct.result IS NOT NULL ORDER BY ct.updated_at DESC LIMIT 1) AS last_result
         FROM bowtie_barrier b JOIN control c ON c.tenant_id = b.tenant_id AND c.id = b.control_id
         JOIN bowtie_item i ON i.tenant_id = b.tenant_id AND i.id = b.item_id
         LEFT JOIN risk_control rc ON rc.tenant_id = b.tenant_id AND rc.risk_id = i.risk_id AND rc.control_id = c.id
        WHERE i.risk_id = $1`,
      [riskId],
    );
    const related = await q.query<{ id: string; riskNo: string; title: string; direction: string; kind: string; strength: string; orgUnitId: string }>(
      `SELECT x.id, x.risk_no, x.title, x.org_unit_id, CASE WHEN r.to_risk_id = $1 THEN 'upstream' ELSE 'downstream' END AS direction, r.kind, r.strength
         FROM risk_relation r JOIN risk x ON x.tenant_id = r.tenant_id AND x.id = CASE WHEN r.to_risk_id = $1 THEN r.from_risk_id ELSE r.to_risk_id END
        WHERE (r.from_risk_id = $1 OR r.to_risk_id = $1) AND r.kind IN ('causes', 'amplifies') AND ${coversOrg('RISK', 'DISPLAY', 'x.org_unit_id', '$2')}`,
      [riskId, user],
    );
    const unplaced = await q.query(
      `SELECT c.id AS control_id, c.control_no, c.title, c.type FROM risk_control rc JOIN control c ON c.tenant_id = rc.tenant_id AND c.id = rc.control_id
        WHERE rc.risk_id = $1 AND NOT EXISTS (SELECT 1 FROM bowtie_barrier b JOIN bowtie_item i ON i.tenant_id = b.tenant_id AND i.id = b.item_id WHERE i.risk_id = $1 AND b.control_id = c.id)`,
      [riskId],
    );
    const kris = await q.query(
      `SELECT i.id, i.code, i.name, i.kind, (SELECT v.status FROM indicator_value v WHERE v.indicator_id = i.id ORDER BY v.period_end DESC LIMIT 1) AS latest_status
         FROM indicator i WHERE i.risk_id = $1 AND i.active ORDER BY i.code`,
      [riskId],
    );
    const shape = (side: string) =>
      items.filter((i) => i.side === side).map((i) => {
        const bs = barriers.filter((b) => b.itemId === i.id).map(({ itemId: _i, ...b }) => b);
        const working = bs.filter((b) => b.lastResult !== 'ineffective' && b.designRating !== 'ineffective');
        return { ...i, barriers: bs, gap: bs.length === 0 ? 'no_barrier' : working.length === 0 ? 'all_barriers_failing' : null };
      });
    const causes = shape('cause');
    const consequences = shape('consequence');
    const gaps = [...causes, ...consequences].filter((i) => i.gap).map((i) => ({ itemId: i.id, side: i.side, title: i.title, gap: i.gap }));
    return {
      risk: { id: r.id, riskNo: r.riskNo, title: r.title },
      causes, consequences,
      upstreamRisks: related.filter((x) => x.direction === 'upstream'),
      downstreamRisks: related.filter((x) => x.direction === 'downstream'),
      unplacedControls: unplaced, indicators: kris, gaps,
    };
  }

  // ---------- concentration (COR-03) ----------

  /**
   * Where many risks lean on the same thing. For controls: risks mitigated, how many of them
   * have high residual scores, and the control's last test result, so a failing control behind
   * many risks shows first. For vendors and assets: the risks and critical processes behind them.
   * Share is the item's part of all links of its kind; HHI (0–10,000) says how concentrated that
   * kind is overall.
   */
  async concentration(q: Tx, user: string) {
    const controls = await q.query<{ id: string; ref: string; title: string; risks: number; highRisks: number; lastResult: string | null; keyControl: boolean }>(
      `WITH ranked AS (SELECT risk_id, percent_rank() OVER (ORDER BY score) AS pr FROM risk_score_current WHERE score_type = 'residual')
       SELECT c.id, c.control_no AS ref, c.title, c.key_control, count(*)::int AS risks,
              count(*) FILTER (WHERE rk.pr >= 0.75)::int AS high_risks,
              (SELECT ct.result FROM control_test ct WHERE ct.control_id = c.id AND ct.status = 'signed_off' AND ct.result IS NOT NULL ORDER BY ct.updated_at DESC LIMIT 1) AS last_result
         FROM risk_control rc JOIN control c ON c.tenant_id = rc.tenant_id AND c.id = rc.control_id
         JOIN risk r ON r.tenant_id = rc.tenant_id AND r.id = rc.risk_id AND r.status <> 'retired'
         LEFT JOIN ranked rk ON rk.risk_id = r.id
        WHERE c.status = 'active' AND ${coversOrg('CONTROL', 'DISPLAY', 'c.org_unit_id', '$1')}
        GROUP BY c.tenant_id, c.id ORDER BY count(*) DESC LIMIT 200`,
      [user],
    );
    const vendors = await q.query<{ id: string; ref: string; title: string; risks: number; criticalProcesses: number; tier: string }>(
      `SELECT v.id, v.vendor_no AS ref, v.name AS title, coalesce(v.tier_override, v.tier) AS tier,
              (SELECT count(*) FROM vendor_risk vr WHERE vr.vendor_id = v.id)::int AS risks,
              (SELECT count(DISTINCT d.process_id) FROM process_dependency d JOIN vendor_service s ON s.tenant_id = d.tenant_id AND s.id = d.depends_id
                 JOIN business_process p ON p.tenant_id = d.tenant_id AND p.id = d.process_id
                WHERE d.depends_type = 'vendor_service' AND s.vendor_id = v.id AND p.criticality IN ('critical', 'high') AND p.status = 'active')::int AS critical_processes
         FROM vendor v WHERE v.status IN ('active', 'offboarding') AND ${coversOrg('VENDOR', 'DISPLAY', 'v.org_unit_id', '$1')}`,
      [user],
    );
    const assets = await q.query<{ id: string; ref: string; title: string; risks: number; criticalProcesses: number; openFindings: number }>(
      `SELECT a.id, a.asset_no AS ref, a.name AS title,
              (SELECT count(*) FROM asset_link l WHERE l.asset_id = a.id AND l.object_type = 'RISK')::int AS risks,
              (SELECT count(DISTINCT d.process_id) FROM process_dependency d JOIN business_process p ON p.tenant_id = d.tenant_id AND p.id = d.process_id
                WHERE d.depends_type = 'asset' AND d.depends_id = a.id AND p.criticality IN ('critical', 'high') AND p.status = 'active')::int AS critical_processes,
              (SELECT count(*) FROM security_finding f WHERE f.asset_id = a.id AND f.status = 'open' AND f.severity IN ('critical', 'high'))::int AS open_findings
         FROM asset a WHERE a.status = 'active' AND ${coversOrg('ASSET', 'DISPLAY', 'a.org_unit_id', '$1')}`,
      [user],
    );
    const withShare = <T extends { risks: number }>(rows: T[], weight: (r: T) => number) => {
      const total = rows.reduce((a, r) => a + weight(r), 0);
      const scored = rows.filter((r) => weight(r) > 0).map((r) => ({ ...r, share: total ? Math.round((weight(r) / total) * 1000) / 10 : 0 }));
      const hhi = Math.round(scored.reduce((a, r) => a + r.share * r.share, 0));
      return { total, hhi, items: scored.sort((a, b) => b.share - a.share).slice(0, 50) };
    };
    const c = withShare(controls, (r) => r.risks);
    return {
      controls: { ...c, items: c.items.map((x) => ({ ...x, singlePointOfFailure: x.risks >= 3 && (x.lastResult === 'ineffective' || x.highRisks >= 2) })) },
      vendors: withShare(vendors, (r) => r.risks + r.criticalProcesses),
      assets: withShare(assets, (r) => r.risks + r.criticalProcesses),
    };
  }
}
