import { Injectable } from '@nestjs/common';
import { z } from 'zod';
import { AuditService } from '../audit/audit.service.js';
import { SecurityEventService } from '../audit/security-event.service.js';
import { canonicalJson } from '../common/canonical.js';
import { conflict, notFound } from '../common/errors.js';
import { newId } from '../common/ids.js';
import { Tx } from '../database/db.service.js';
import { sha256 } from '../evidence/storage.js';
import { AuthzService } from '../iam/authz.service.js';
import { NotificationService } from '../notifications/notifications.js';
import { WorkflowService } from '../workflow/workflow.service.js';
import { periodRange } from './periods.js';
import { toPdf } from './render.js';
import { fmt } from './reporting.service.js';

export const BOARD_PACK_WORKFLOW = 'BOARD_PACK';
export const COMMENTARY_SECTIONS = ['summary', 'risks', 'appetite', 'controls', 'incidents', 'issues', 'outlook'] as const;
export const packCreate = z.object({ period: z.string().regex(/^\d{4}-(Q[1-4]|H[12]|FY)$/) });
export const commentaryInput = z.object(Object.fromEntries(COMMENTARY_SECTIONS.map((s) => [s, z.string().max(8000).optional()])) as Record<(typeof COMMENTARY_SECTIONS)[number], z.ZodOptional<z.ZodString>>);

interface Pack { id: string; period: string; status: string; data: BoardData; contentSha256: string; commentary: Record<string, string>; frozenAt: Date; preparedBy: string; approvedBy: string | null; releasedAt: Date | null; version: number }
type BoardData = Awaited<ReturnType<BoardPackService['assemble']>>;

const COLS = 'id, report_type, period, status, data, content_sha256, commentary, frozen_at, prepared_by, approved_by, approved_at, released_at, version';

/**
 * Board packs are frozen snapshots (SAP's period-close idea): figures are computed once, hashed,
 * and never recomputed, so what the board approved is exactly what it later reads.
 */
@Injectable()
export class BoardPackService {
  constructor(
    private readonly audit: AuditService,
    private readonly events: SecurityEventService,
    private readonly authz: AuthzService,
    private readonly workflow: WorkflowService,
    private readonly notifications: NotificationService,
  ) {}

  private async root(q: Tx) {
    return (await q.one<{ id: string }>('SELECT id FROM org_unit WHERE parent_id IS NULL'))!.id;
  }

  /** Enterprise-wide figures for the period. Runs with tenant-wide scope because the pack is for the board. */
  async assemble(q: Tx, period: string) {
    const fy = (await q.one<{ m: number }>('SELECT fiscal_year_start_month AS m FROM tenant WHERE id = $1', [q.tenantId]))!.m;
    const { from, to } = periodRange(period, fy);
    // No offset: the session runs in the tenant time zone, so period bounds are local days.
    const end = `${to} 23:59:59.999999`;
    return {
      period, from, to,
      risks: {
        byResidualBand: await q.query("SELECT coalesce(residual_band, 'UNSCORED') AS band, count(*)::int AS n FROM v_comp_risk_profile WHERE status = 'active' GROUP BY 1 ORDER BY 1"),
        top: await q.query(
          "SELECT risk_no, title, inherent_score::float AS inherent_score, residual_score::float AS residual_score, residual_band, appetite_breached FROM v_comp_risk_profile WHERE status = 'active' AND residual_score IS NOT NULL ORDER BY residual_score DESC, risk_no LIMIT 10",
        ),
        newInPeriod: (await q.one<{ n: number }>("SELECT count(*)::int AS n FROM risk WHERE created_at BETWEEN $1 AND $2 AND status <> 'draft'", [from, end]))!.n,
      },
      appetite: {
        openBreaches: await q.query(
          "SELECT r.risk_no, r.title, b.band_code, b.score::float AS score, b.detected_at FROM appetite_breach b JOIN risk r ON r.tenant_id = b.tenant_id AND r.id = b.risk_id WHERE b.status = 'open' ORDER BY b.detected_at",
        ),
        openKriBreaches: await q.query(
          "SELECT i.code, i.name, b.value::float AS value, l.limit_value::float AS limit_value, b.detected_at FROM appetite_breach b JOIN indicator i ON i.tenant_id = b.tenant_id AND i.id = b.indicator_id LEFT JOIN appetite_kri_limit l ON l.tenant_id = b.tenant_id AND l.appetite_id = b.appetite_id AND l.indicator_id = b.indicator_id WHERE b.status = 'open' ORDER BY b.detected_at",
        ),
      },
      controls: await q.one(
        `SELECT count(*) FILTER (WHERE result = 'effective')::int AS effective, count(*) FILTER (WHERE result = 'ineffective')::int AS ineffective
           FROM control_test WHERE status = 'signed_off' AND signed_off_at BETWEEN $1 AND $2`,
        [from, end],
      ),
      incidents: {
        inPeriod: await q.query("SELECT severity, count(*)::int AS n FROM incident WHERE aware_at BETWEEN $1 AND $2 GROUP BY severity ORDER BY severity", [from, end]),
        losses: await q.query(
          "SELECT currency, sum(gross)::float AS gross, sum(recovered)::float AS recovered, sum(net)::float AS net FROM v_comp_incident_loss WHERE detected_at BETWEEN $1 AND $2 GROUP BY currency ORDER BY currency",
          [from, end],
        ),
        regulatoryLate: await q.query(
          `SELECT i.incident_no, c.rule_code, c.due_at, c.submitted_at FROM regulatory_clock c JOIN incident i ON i.tenant_id = c.tenant_id AND i.id = c.incident_id
            WHERE c.due_at BETWEEN $1 AND $2 AND ((c.status = 'submitted' AND c.submitted_at > c.due_at) OR (c.status = 'pending' AND c.due_at < now())) ORDER BY c.due_at`,
          [from, end],
        ),
      },
      issues: {
        openBySeverity: await q.query("SELECT severity, count(*)::int AS n, count(*) FILTER (WHERE overdue)::int AS overdue FROM v_comp_issue_ageing WHERE status <> 'closed' GROUP BY severity ORDER BY severity"),
        closedInPeriod: (await q.one<{ n: number }>("SELECT count(*)::int AS n FROM issue WHERE closed_at BETWEEN $1 AND $2", [from, end]))!.n,
      },
      kri: await q.query(
        `SELECT v.status, count(*)::int AS n FROM indicator i JOIN LATERAL (SELECT status FROM indicator_value x WHERE x.tenant_id = i.tenant_id AND x.indicator_id = i.id AND x.period_end <= $1 ORDER BY period_end DESC LIMIT 1) v ON true
          WHERE i.active GROUP BY v.status ORDER BY v.status`,
        [to],
      ),
    };
  }

  private async load(q: Tx, id: string): Promise<Pack> {
    const p = await q.one<Pack>(`SELECT ${COLS} FROM report_snapshot WHERE id = $1 AND report_type = 'board_pack'`, [id]);
    if (!p) throw notFound('Board pack');
    return p;
  }

  async create(q: Tx, actor: string, period: string) {
    await this.authz.assert(q, actor, 'BOARD_PACK', 'PREPARE');
    if (await q.one("SELECT 1 FROM report_snapshot WHERE report_type = 'board_pack' AND period = $1 AND status <> 'draft'", [period])) {
      throw conflict('pack_exists', `A board pack for ${period} is already in review or approved`);
    }
    // Round-trip through JSON so the hash covers exactly what jsonb will store (dates become strings).
    const data = JSON.parse(JSON.stringify(await this.assemble(q, period))) as BoardData;
    const id = newId();
    const hash = sha256(Buffer.from(canonicalJson(data)));
    await q.query("INSERT INTO report_snapshot (tenant_id, id, report_type, period, data, content_sha256, prepared_by) VALUES ($1, $2, 'board_pack', $3, $4, $5, $6)", [q.tenantId, id, period, data, hash, actor]);
    await this.audit.record(q, { objectType: 'BOARD_PACK', objectId: id, action: 'create', after: { period, contentSha256: hash } });
    return this.load(q, id);
  }

  async get(q: Tx, actor: string, id: string) {
    const p = await this.load(q, id);
    // Board members (and anyone else without preparation rights) only ever see released packs.
    const preparer = (await this.authz.has(q, actor, 'BOARD_PACK', 'PREPARE')) || (await this.authz.has(q, actor, 'BOARD_PACK', 'APPROVE'));
    if (!preparer && !(p.status === 'released' && (await this.authz.has(q, actor, 'BOARD_PACK', 'DISPLAY')))) throw notFound('Board pack');
    return { ...p, integrity: sha256(Buffer.from(canonicalJson(p.data))) === p.contentSha256 ? 'verified' : 'mismatch' };
  }

  async list(q: Tx, actor: string) {
    const preparer = (await this.authz.has(q, actor, 'BOARD_PACK', 'PREPARE')) || (await this.authz.has(q, actor, 'BOARD_PACK', 'APPROVE'));
    if (!preparer) await this.authz.assert(q, actor, 'BOARD_PACK', 'DISPLAY');
    return q.query(
      `SELECT id, period, status, content_sha256, frozen_at, prepared_by, approved_by, approved_at, released_at FROM report_snapshot
        WHERE report_type = 'board_pack' AND ($1 OR status = 'released') ORDER BY period DESC, frozen_at DESC`,
      [preparer],
    );
  }

  async setCommentary(q: Tx, actor: string, id: string, version: number, input: z.infer<typeof commentaryInput>) {
    await this.authz.assert(q, actor, 'BOARD_PACK', 'PREPARE');
    const p = await this.load(q, id);
    if (p.status !== 'draft') throw conflict('pack_locked', 'Commentary is locked once the pack is submitted');
    const commentary = { ...p.commentary, ...Object.fromEntries(Object.entries(input).filter(([, v]) => v !== undefined)) };
    const row = await q.one('UPDATE report_snapshot SET commentary = $3, version = version + 1 WHERE id = $1 AND version = $2 RETURNING id', [id, version, commentary]);
    if (!row) throw conflict('version_mismatch', 'The pack changed; reload and try again');
    await this.audit.record(q, { objectType: 'BOARD_PACK', objectId: id, action: 'update', before: p.commentary, after: commentary });
    return this.load(q, id);
  }

  /** Sends the pack to the CRO for approval. Every commentary section must be written. */
  async submit(q: Tx, actor: string, id: string) {
    await this.authz.assert(q, actor, 'BOARD_PACK', 'PREPARE');
    const p = await this.load(q, id);
    if (p.status !== 'draft') throw conflict('invalid_status', 'Only a draft can be submitted');
    const missing = COMMENTARY_SECTIONS.filter((s) => !p.commentary[s]?.trim());
    if (missing.length) throw conflict('commentary_missing', `Write commentary for: ${missing.join(', ')}`);
    if (await q.one("SELECT 1 FROM report_snapshot WHERE report_type = 'board_pack' AND period = $1 AND status <> 'draft'", [p.period])) {
      throw conflict('pack_exists', `A board pack for ${p.period} is already in review or approved`);
    }
    const inst = await this.workflow.start(q, actor, { objectType: BOARD_PACK_WORKFLOW, objectId: id, orgUnitId: await this.root(q) });
    return { ...(await this.load(q, id)), workflowInstanceId: inst.id };
  }

  /** Workflow hook: keeps the pack's status in step with its approval. */
  async onState(q: Tx, id: string, state: string, actorId: string | null) {
    const before = await this.load(q, id);
    if (state === 'approved') {
      await q.query("UPDATE report_snapshot SET status = 'approved', approved_by = $2, approved_at = now(), version = version + 1 WHERE id = $1", [id, actorId]);
    } else {
      await q.query('UPDATE report_snapshot SET status = $2, version = version + 1 WHERE id = $1', [id, state]);
    }
    await this.audit.record(q, { objectType: 'BOARD_PACK', objectId: id, action: 'transition', before: { status: before.status }, after: { status: state } });
  }

  /** Release to the board: needs approval rights and an approved pack; notifies every board member. */
  async release(q: Tx, actor: string, id: string) {
    await this.authz.assert(q, actor, 'BOARD_PACK', 'APPROVE');
    const p = await this.load(q, id);
    if (p.status !== 'approved') throw conflict('invalid_status', 'Only an approved pack can be released');
    await q.query("UPDATE report_snapshot SET status = 'released', released_at = now(), version = version + 1 WHERE id = $1", [id]);
    await this.audit.record(q, { objectType: 'BOARD_PACK', objectId: id, action: 'transition', before: { status: 'approved' }, after: { status: 'released' } });
    await this.events.record(q, 'board_pack.released', { packId: id, period: p.period, contentSha256: p.contentSha256 });
    const board = await q.one<{ id: string }>("SELECT id FROM role WHERE code = 'BOARD_MEMBER'");
    if (board) await this.notifications.notify(q, await this.authz.roleHolders(q, board.id, await this.root(q)), 'board_pack.released', { packId: id, period: p.period });
    return this.load(q, id);
  }

  /** PDF rendered from the frozen data and commentary, stamped with the content hash. */
  async pdf(q: Tx, actor: string, id: string) {
    const p = await this.get(q, actor, id);
    const d = p.data;
    const c = p.commentary;
    const t = (headers: string[], rows: Record<string, unknown>[], keys: string[]) => ({ headers, rows: rows.map((r) => keys.map((k) => fmt(r[k]))) });
    const body = await toPdf(`Board risk report ${p.period}`, `${d.from} to ${d.to} · status ${p.status} · content SHA-256 ${p.contentSha256}`, [
      { heading: 'Executive summary', text: c.summary ?? '' },
      { heading: 'Risk profile', text: c.risks ?? '', table: t(['Band', 'Risks'], d.risks.byResidualBand, ['band', 'n']) },
      { heading: 'Top residual risks', table: t(['Risk', 'Title', 'Inherent', 'Residual', 'Band', 'Breach'], d.risks.top, ['riskNo', 'title', 'inherentScore', 'residualScore', 'residualBand', 'appetiteBreached']) },
      { heading: 'Risk appetite', text: c.appetite ?? '', table: t(['Risk', 'Title', 'Band', 'Score', 'Since'], d.appetite.openBreaches, ['riskNo', 'title', 'bandCode', 'score', 'detectedAt']) },
      { heading: 'KRIs beyond appetite limits', table: t(['KRI', 'Name', 'Value', 'Limit', 'Since'], d.appetite.openKriBreaches, ['code', 'name', 'value', 'limitValue', 'detectedAt']) },
      { heading: 'Controls', text: `${c.controls ?? ''}\n\nTests signed off in the period: ${(d.controls as { effective: number }).effective} effective, ${(d.controls as { ineffective: number }).ineffective} ineffective.` },
      { heading: 'Incidents and losses', text: c.incidents ?? '', table: t(['Currency', 'Gross', 'Recovered', 'Net'], d.incidents.losses, ['currency', 'gross', 'recovered', 'net']) },
      { heading: 'Late regulatory reports', table: t(['Incident', 'Rule', 'Due', 'Submitted'], d.incidents.regulatoryLate, ['incidentNo', 'ruleCode', 'dueAt', 'submittedAt']) },
      { heading: 'Issues', text: `${c.issues ?? ''}\n\nClosed in the period: ${d.issues.closedInPeriod}.`, table: t(['Severity', 'Open', 'Overdue'], d.issues.openBySeverity, ['severity', 'n', 'overdue']) },
      { heading: 'Outlook', text: c.outlook ?? '' },
    ], new Date(p.frozenAt));
    return { body, filename: `board-pack-${p.period}.pdf` };
  }
}
