import { Inject, Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { JobRunner } from '../ops/jobs.js';
import { z } from 'zod';
import { AuditService } from '../audit/audit.service.js';
import { SecurityEventService } from '../audit/security-event.service.js';
import { badRequest, notFound } from '../common/errors.js';
import { newId } from '../common/ids.js';
import { Db, Tx } from '../database/db.service.js';
import { BLOB_STORE, BlobStore, sha256 } from '../evidence/storage.js';
import { AuthzService, coversOrg } from '../iam/authz.service.js';
import { NotificationService } from '../notifications/notifications.js';
import { tenantCalendar } from '../tenancy/calendar.js';
import { Column, toPdf, toXlsx } from './render.js';

export const heatmapQuery = z.object({
  scoreType: z.enum(['inherent', 'residual']).default('residual'),
  orgUnitId: z.string().uuid().optional(),
  categoryId: z.string().uuid().optional(),
});
export const cellQuery = heatmapQuery.extend({ likelihood: z.coerce.number().int().min(1).max(10), impact: z.coerce.number().int().min(1).max(10) });
export const EXPORT_TYPES = ['risk_register', 'issues', 'incidents'] as const;
export type ExportType = (typeof EXPORT_TYPES)[number];
export const scheduleInput = z.object({ exportType: z.enum(EXPORT_TYPES), frequency: z.enum(['weekly', 'monthly']), format: z.enum(['xlsx', 'pdf']).default('xlsx'), recipients: z.array(z.string().uuid()).min(1).max(50) });

const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

@Injectable()
export class ReportingService {
  @Inject(JobRunner) private readonly jobs!: JobRunner;
  private readonly log = new Logger(ReportingService.name);
  constructor(
    private readonly db: Db,
    private readonly audit: AuditService,
    private readonly events: SecurityEventService,
    private readonly authz: AuthzService,
    private readonly notifications: NotificationService,
    @Inject(BLOB_STORE) private readonly store: BlobStore,
  ) {}

  // ---------- heatmap ----------
  /** Active risks the user can see with their current score and the likelihood and impact behind it. */
  private heatFrom() {
    return `FROM risk r
      JOIN risk_score_current s ON s.tenant_id = r.tenant_id AND s.risk_id = r.id AND s.score_type = $2
      LEFT JOIN assessment_score li ON li.tenant_id = s.tenant_id AND li.assessment_id = s.assessment_id AND li.dimension = 'likelihood'
      LEFT JOIN assessment_score im ON im.tenant_id = s.tenant_id AND im.assessment_id = s.assessment_id AND im.dimension = 'impact'
     WHERE r.status = 'active' AND ${coversOrg('RISK', 'DISPLAY', 'r.org_unit_id', '$1')}
       AND ($3::uuid IS NULL OR r.org_unit_id IN (SELECT c.id FROM org_unit c, org_unit p WHERE p.id = $3 AND c.path LIKE p.path || '%'))
       AND ($4::uuid IS NULL OR r.category_id IN (SELECT c.id FROM risk_category c, risk_category p WHERE p.id = $4 AND (c.id = p.id OR c.parent_id = p.id)))`;
  }

  /** Likelihood x impact grid of active risks the user can see, with counts and the worst band per cell. */
  async heatmap(q: Tx, user: string, f: z.infer<typeof heatmapQuery>) {
    // Aggregated in the database: one row per cell instead of one per risk.
    const rows = await q.query<{ likelihood: number | null; impact: number | null; n: number; maxScore: string; band: string }>(
      `SELECT li.level AS likelihood, im.level AS impact, count(*)::int AS n, max(s.score) AS max_score,
              (array_agg(s.band_code ORDER BY s.score DESC))[1] AS band ${this.heatFrom()} GROUP BY 1, 2`,
      [user, f.scoreType, f.orgUnitId ?? null, f.categoryId ?? null],
    );
    const profile = await q.one<{ definition: { dimensions?: { key: string; levels: unknown[] }[]; bands?: { code: string; label: string; min: number; max: number; color: string }[] } }>(
      "SELECT definition FROM scoring_profile WHERE status = 'active' LIMIT 1",
    );
    const dims = profile?.definition.dimensions ?? [];
    const size = (key: string) => dims.find((d) => d.key === key)?.levels.length ?? 5;
    const plotted = rows.filter((r) => r.likelihood && r.impact);
    const cells = plotted.map((r) => ({ likelihood: r.likelihood!, impact: r.impact!, count: r.n, maxScore: Number(r.maxScore), band: r.band }));
    const total = rows.reduce((a, r) => a + r.n, 0);
    const unplotted = total - plotted.reduce((a, r) => a + r.n, 0);
    return { scoreType: f.scoreType, likelihoodLevels: size('likelihood'), impactLevels: size('impact'), bands: profile?.definition.bands ?? [], cells, total, unplotted };
  }

  /** The risks behind one heatmap cell. */
  heatmapCell(q: Tx, user: string, f: z.infer<typeof cellQuery>) {
    return q.query(
      `SELECT r.id, r.risk_no, r.title, r.owner_id, r.org_unit_id, s.score, s.band_code, s.posted_at, li.level AS likelihood, im.level AS impact
       ${this.heatFrom()} AND li.level = $5 AND im.level = $6 ORDER BY s.score DESC, r.risk_no LIMIT 500`,
      [user, f.scoreType, f.orgUnitId ?? null, f.categoryId ?? null, f.likelihood, f.impact],
    );
  }

  // ---------- dashboards ----------
  /** Enterprise view for the CRO and risk managers; every figure is limited to what the user can see. */
  async croDashboard(q: Tx, user: string) {
    const one = <T>(sql: string, params: unknown[] = [user]) => q.one<T>(sql, params);
    const bands = await q.query<{ band: string | null; n: number }>(
      `SELECT residual_band AS band, count(*)::int AS n FROM v_comp_risk_profile vp WHERE vp.status = 'active' AND ${coversOrg('RISK', 'DISPLAY', 'vp.org_unit_id', '$1')} GROUP BY 1`,
      [user],
    );
    const topRisks = await q.query(
      `SELECT id, risk_no, title, residual_score, residual_band, inherent_score, appetite_breached FROM v_comp_risk_profile vp
        WHERE vp.status = 'active' AND vp.residual_score IS NOT NULL AND ${coversOrg('RISK', 'DISPLAY', 'vp.org_unit_id', '$1')}
        ORDER BY vp.residual_score DESC, vp.risk_no LIMIT 10`,
      [user],
    );
    const appetite = await one<{ open: number }>(
      `SELECT count(*)::int AS open FROM appetite_breach b JOIN risk r ON r.tenant_id = b.tenant_id AND r.id = b.risk_id WHERE b.status = 'open' AND ${coversOrg('RISK', 'DISPLAY', 'r.org_unit_id', '$1')}`,
    );
    const kri = await q.query<{ status: string; n: number }>(
      `SELECT v.status, count(*)::int AS n FROM indicator i
         JOIN LATERAL (SELECT status FROM indicator_value x WHERE x.tenant_id = i.tenant_id AND x.indicator_id = i.id ORDER BY period_end DESC LIMIT 1) v ON true
        WHERE i.active AND ${coversOrg('INDICATOR', 'DISPLAY', 'i.org_unit_id', '$1')} GROUP BY v.status`,
      [user],
    );
    const issues = await q.query<{ severity: string; n: number; overdue: number }>(
      `SELECT severity, count(*)::int AS n, count(*) FILTER (WHERE overdue)::int AS overdue FROM v_comp_issue_ageing a
        WHERE a.status <> 'closed' AND ${coversOrg('ISSUE', 'DISPLAY', 'a.org_unit_id', '$1')} GROUP BY severity`,
      [user],
    );
    const actions = await one<{ open: number; overdue: number }>(
      `SELECT count(*)::int AS open, count(*) FILTER (WHERE due_date < current_date)::int AS overdue FROM action_plan a
        WHERE a.status IN ('open', 'in_progress') AND ${coversOrg('ACTION_PLAN', 'DISPLAY', 'a.org_unit_id', '$1')}`,
    );
    const incidents = await one<{ open: number; ytd: number }>(
      `SELECT count(*) FILTER (WHERE status <> 'closed')::int AS open, count(*) FILTER (WHERE aware_at >= date_trunc('year', now()))::int AS ytd FROM incident i
        WHERE ${coversOrg('INCIDENT', 'DISPLAY', 'i.org_unit_id', '$1')}`,
    );
    const losses = await q.query(
      `SELECT currency, sum(gross)::float AS gross, sum(net)::float AS net FROM v_comp_incident_loss l
        WHERE l.detected_at >= date_trunc('year', now()) AND ${coversOrg('INCIDENT', 'DISPLAY', 'l.org_unit_id', '$1')} GROUP BY currency ORDER BY currency`,
      [user],
    );
    const clocks = await q.query(
      `SELECT c.id, i.incident_no, c.rule_code, c.regulator, c.due_at, c.due_at < now() AS overdue FROM regulatory_clock c JOIN incident i ON i.tenant_id = c.tenant_id AND i.id = c.incident_id
        WHERE c.status = 'pending' AND ${coversOrg('INCIDENT', 'DISPLAY', 'i.org_unit_id', '$1')} ORDER BY c.due_at LIMIT 20`,
      [user],
    );
    const tests = await one<{ effective: number; ineffective: number }>(
      `SELECT count(*) FILTER (WHERE t.result = 'effective')::int AS effective, count(*) FILTER (WHERE t.result = 'ineffective')::int AS ineffective
         FROM control_test t JOIN control c ON c.tenant_id = t.tenant_id AND c.id = t.control_id
        WHERE t.status = 'signed_off' AND t.signed_off_at >= now() - interval '12 months' AND ${coversOrg('CONTROL', 'DISPLAY', 'c.org_unit_id', '$1')}`,
    );
    return {
      generatedAt: new Date().toISOString(),
      risksByResidualBand: Object.fromEntries(bands.map((b) => [b.band ?? 'unscored', b.n])),
      topRisks,
      openAppetiteBreaches: appetite?.open ?? 0,
      openKriAppetiteBreaches: (await q.one<{ n: number }>(
        `SELECT count(*)::int AS n FROM appetite_breach b JOIN indicator i ON i.tenant_id = b.tenant_id AND i.id = b.indicator_id
          WHERE b.status = 'open' AND ${coversOrg('INDICATOR', 'DISPLAY', 'i.org_unit_id', '$1')}`,
        [user],
      ))?.n ?? 0,
      kriStatus: Object.fromEntries(kri.map((k) => [k.status, k.n])),
      openIssues: { bySeverity: Object.fromEntries(issues.map((i) => [i.severity, i.n])), overdue: issues.reduce((s, i) => s + i.overdue, 0) },
      actions,
      incidents: { ...incidents, netLossYtd: losses },
      pendingRegulatoryClocks: clocks,
      controlTestsLast12Months: tests,
    };
  }

  /** What a risk owner needs this week: their risks, overdue actions, KRIs and issues. */
  async riskOwnerDashboard(q: Tx, user: string) {
    return {
      risks: await q.query("SELECT id, risk_no, title, status, residual_score, residual_band, appetite_breached FROM v_comp_risk_profile WHERE owner_id = $1 AND status <> 'retired' ORDER BY residual_score DESC NULLS LAST", [user]),
      actions: await q.query(
        "SELECT id, action_no, title, due_date, status, pct_done, due_date < current_date AS overdue FROM action_plan WHERE owner_id = $1 AND status IN ('open', 'in_progress') ORDER BY due_date",
        [user],
      ),
      indicators: await q.query(
        `SELECT i.id, i.code, i.name, v.value, v.status, v.period_end FROM indicator i
           LEFT JOIN LATERAL (SELECT value, status, period_end FROM indicator_value x WHERE x.tenant_id = i.tenant_id AND x.indicator_id = i.id ORDER BY period_end DESC LIMIT 1) v ON true
          WHERE i.owner_id = $1 AND i.active ORDER BY i.code`,
        [user],
      ),
      issues: await q.query("SELECT id, issue_no, title, severity, status, due_date, overdue FROM v_comp_issue_ageing WHERE owner_id = $1 AND status <> 'closed' ORDER BY due_date NULLS LAST", [user]),
      approvalsWaiting: (await q.one<{ n: number }>("SELECT count(*)::int AS n FROM notification WHERE user_id = $1 AND template_code = 'approval.requested' AND read_at IS NULL", [user]))?.n ?? 0,
    };
  }

  /** A control owner's controls with their latest test, this quarter's attestation and open issues. */
  async controlOwnerDashboard(q: Tx, user: string) {
    const { quarter } = await tenantCalendar(q);
    const controls = await q.query(
      `SELECT c.id, c.control_no, c.title, c.key_control, t.result AS last_test_result, t.signed_off_at AS last_tested_at,
              a.result AS attestation, (a.id IS NULL) AS attestation_due
         FROM control c
         LEFT JOIN LATERAL (SELECT result, signed_off_at FROM control_test x WHERE x.tenant_id = c.tenant_id AND x.control_id = c.id AND x.status = 'signed_off' ORDER BY signed_off_at DESC LIMIT 1) t ON true
         LEFT JOIN control_attestation a ON a.tenant_id = c.tenant_id AND a.control_id = c.id AND a.period = $2
        WHERE c.owner_id = $1 AND c.status = 'active' ORDER BY c.control_no`,
      [user, quarter],
    );
    const issues = await q.query(
      `SELECT i.id, i.issue_no, i.title, i.severity, i.status, i.due_date FROM issue i
        WHERE i.status <> 'closed' AND (i.owner_id = $1 OR (i.source_type = 'control_test' AND EXISTS (
              SELECT 1 FROM control_test t JOIN control c ON c.tenant_id = t.tenant_id AND c.id = t.control_id WHERE t.tenant_id = i.tenant_id AND t.id = i.source_id AND c.owner_id = $1)))
        ORDER BY i.due_date NULLS LAST`,
      [user],
    );
    return { period: quarter, controls, attestationsDue: controls.filter((c) => (c as { attestationDue: boolean }).attestationDue).length, issues };
  }

  /** Assurance view for internal audit: ledger health, change volumes, security events and validation queue. */
  async auditorDashboard(q: Tx, user: string) {
    await this.authz.assert(q, user, 'AUDIT_LOG', 'DISPLAY');
    return {
      lastAnchor: await q.one('SELECT anchor_date, head_seq, chain_head_hash, created_at FROM ledger_anchor ORDER BY anchor_date DESC LIMIT 1'),
      changesLast30Days: await q.query("SELECT object_type, count(*)::int AS n FROM change_log WHERE occurred_at >= now() - interval '30 days' GROUP BY object_type ORDER BY n DESC"),
      securityEvents: await q.query("SELECT event_type, count(*)::int AS n, max(occurred_at) AS last_at FROM security_event WHERE occurred_at >= now() - interval '30 days' GROUP BY event_type ORDER BY n DESC"),
      testsSignedOffLast90Days: (await q.one<{ n: number }>("SELECT count(*)::int AS n FROM control_test WHERE status = 'signed_off' AND signed_off_at >= now() - interval '90 days'"))?.n ?? 0,
      issuesAwaitingValidation: await q.query("SELECT id, issue_no, title, severity, validation_requested_at FROM issue WHERE status = 'pending_validation' ORDER BY validation_requested_at"),
      lateRegulatorySubmissions: await q.query(
        `SELECT i.incident_no, c.rule_code, c.due_at, c.submitted_at FROM regulatory_clock c JOIN incident i ON i.tenant_id = c.tenant_id AND i.id = c.incident_id
          WHERE (c.status = 'submitted' AND c.submitted_at > c.due_at) OR (c.status = 'pending' AND c.due_at < now()) ORDER BY c.due_at DESC LIMIT 50`,
      ),
    };
  }

  // ---------- exports ----------
  private async rowsFor(q: Tx, user: string, type: ExportType): Promise<{ rows: Record<string, unknown>[]; columns: Column<Record<string, unknown>>[]; title: string }> {
    const c = (header: string, key: string, width?: number): Column<Record<string, unknown>> => ({ header, value: (r) => r[key] as string, width });
    if (type === 'risk_register') {
      const rows = await q.query<Record<string, unknown>>(
        `SELECT vp.risk_no, vp.title, ou.name AS org_unit, rc.name AS category, u.name AS owner, vp.status, vp.treatment,
                vp.inherent_score::float AS inherent_score, vp.inherent_band, vp.residual_score::float AS residual_score, vp.residual_band, vp.appetite_breached
           FROM v_comp_risk_profile vp JOIN org_unit ou ON ou.tenant_id = vp.tenant_id AND ou.id = vp.org_unit_id
           LEFT JOIN risk_category rc ON rc.tenant_id = vp.tenant_id AND rc.id = vp.category_id
           LEFT JOIN app_user u ON u.tenant_id = vp.tenant_id AND u.id = vp.owner_id
          WHERE vp.status <> 'retired' AND ${coversOrg('RISK', 'DISPLAY', 'vp.org_unit_id', '$1')} ORDER BY vp.risk_no`,
        [user],
      );
      return {
        rows, title: 'Risk register',
        columns: [c('Risk', 'riskNo', 10), c('Title', 'title', 40), c('Org unit', 'orgUnit'), c('Category', 'category'), c('Owner', 'owner'), c('Status', 'status', 10), c('Treatment', 'treatment', 11),
          c('Inherent', 'inherentScore', 9), c('Inherent band', 'inherentBand', 12), c('Residual', 'residualScore', 9), c('Residual band', 'residualBand', 12), c('Appetite breached', 'appetiteBreached', 10)],
      };
    }
    if (type === 'issues') {
      const rows = await q.query<Record<string, unknown>>(
        `SELECT a.issue_no, a.title, a.source_type, a.severity, a.status, u.name AS owner, a.due_date, a.age_days, a.overdue
           FROM v_comp_issue_ageing a LEFT JOIN app_user u ON u.tenant_id = a.tenant_id AND u.id = a.owner_id
          WHERE (a.owner_id = $1 OR ${coversOrg('ISSUE', 'DISPLAY', 'a.org_unit_id', '$1')}) ORDER BY a.issue_no`,
        [user],
      );
      return { rows, title: 'Issues', columns: [c('Issue', 'issueNo', 10), c('Title', 'title', 40), c('Source', 'sourceType'), c('Severity', 'severity', 10), c('Status', 'status'), c('Owner', 'owner'), c('Due', 'dueDate', 12), c('Age (days)', 'ageDays', 10), c('Overdue', 'overdue', 9)] };
    }
    const rows = await q.query<Record<string, unknown>>(
      `SELECT i.incident_no, i.title, i.severity, i.status, i.cyber, i.personal_data_involved, i.detected_at, i.aware_at, i.closed_at,
              (SELECT string_agg(l.currency || ' ' || l.net::text, ', ') FROM v_comp_incident_loss l WHERE l.tenant_id = i.tenant_id AND l.id = i.id) AS net_loss
         FROM incident i WHERE ${coversOrg('INCIDENT', 'DISPLAY', 'i.org_unit_id', '$1')} ORDER BY i.incident_no`,
      [user],
    );
    return { rows, title: 'Incidents', columns: [c('Incident', 'incidentNo', 11), c('Title', 'title', 40), c('Severity', 'severity', 10), c('Status', 'status'), c('Cyber', 'cyber', 8), c('Personal data', 'personalDataInvolved', 10), c('Detected', 'detectedAt'), c('Aware', 'awareAt'), c('Closed', 'closedAt'), c('Net loss', 'netLoss')] };
  }

  private static readonly EXPORT_PERMISSION: Record<ExportType, [string, string]> = {
    risk_register: ['RISK', 'DISPLAY'],
    issues: ['ISSUE', 'DISPLAY'],
    incidents: ['INCIDENT', 'DISPLAY'],
  };

  /** Builds an export with the user's own visibility. Every export is logged as a security event. */
  async exportFile(q: Tx, user: string, type: ExportType, format: 'xlsx' | 'pdf') {
    await this.authz.assert(q, user, 'REPORT', 'EXPORT');
    const [obj, act] = ReportingService.EXPORT_PERMISSION[type];
    await this.authz.assert(q, user, obj, act);
    const { rows, columns, title } = await this.rowsFor(q, user, type);
    const now = new Date();
    const body =
      format === 'xlsx'
        ? await toXlsx(rows, columns, title)
        : await toPdf(title, `Generated ${now.toISOString().slice(0, 16).replace('T', ' ')} UTC · ${rows.length} rows`, [
            { heading: title, table: { headers: columns.map((c) => c.header), rows: rows.map((r) => columns.map((c) => fmt(c.value(r)))) } },
          ], now);
    await this.events.record(q, 'report.exported', { exportType: type, format, rows: rows.length });
    return { body, contentType: format === 'xlsx' ? XLSX : 'application/pdf', filename: `${type}-${now.toISOString().slice(0, 10)}.${format}` };
  }

  // ---------- schedules ----------
  async createSchedule(q: Tx, user: string, input: z.infer<typeof scheduleInput>) {
    await this.authz.assert(q, user, 'REPORT', 'EXPORT');
    const found = await q.query<{ id: string }>("SELECT id FROM app_user WHERE id = ANY($1::uuid[]) AND status = 'active'", [input.recipients]);
    if (found.length !== new Set(input.recipients).size) throw badRequest('invalid_recipient', 'Every recipient must be an active user');
    const id = newId();
    await q.query('INSERT INTO export_schedule (tenant_id, id, export_type, frequency, format, recipients, owner_id) VALUES ($1, $2, $3, $4, $5, $6, $7)', [q.tenantId, id, input.exportType, input.frequency, input.format, [...new Set(input.recipients)], user]);
    await this.audit.record(q, { objectType: 'EXPORT_SCHEDULE', objectId: id, action: 'create', after: { ...input } });
    return q.one('SELECT id, export_type, frequency, format, recipients, owner_id, last_run_on, active FROM export_schedule WHERE id = $1', [id]);
  }

  listSchedules(q: Tx, user: string) {
    return q.query('SELECT id, export_type, frequency, format, recipients, owner_id, last_run_on, active FROM export_schedule WHERE owner_id = $1 ORDER BY created_at', [user]);
  }

  /**
   * Runs due schedules. Each recipient gets a file built with their own visibility, so a schedule
   * never shows anyone more than they could see themselves. Recipients who lack the permission get nothing.
   */
  async runSchedules(q: Tx, day?: string) {
    // "Today" in the tenant's time zone, so a weekly schedule runs on the tenant's day.
    const today = day ?? (await tenantCalendar(q)).today;
    const due = await q.query<{ id: string; exportType: ExportType; format: 'xlsx' | 'pdf'; recipients: string[] }>(
      `SELECT id, export_type, format, recipients FROM export_schedule WHERE active AND (last_run_on IS NULL OR
         (frequency = 'weekly' AND last_run_on <= $1::date - 7) OR (frequency = 'monthly' AND last_run_on <= ($1::date - interval '1 month')::date))`,
      [today],
    );
    let files = 0;
    for (const s of due) {
      const [obj, act] = ReportingService.EXPORT_PERMISSION[s.exportType];
      for (const r of s.recipients) {
        if (!(await this.authz.has(q, r, obj, act))) continue;
        const { rows, columns, title } = await this.rowsFor(q, r, s.exportType);
        const body = s.format === 'pdf'
          ? await toPdf(title, `Scheduled ${today} · ${rows.length} rows`, [{ heading: title, table: { headers: columns.map((c) => c.header), rows: rows.map((x) => columns.map((c) => fmt(c.value(x)))) } }], new Date())
          : await toXlsx(rows, columns, title);
        const fid = newId();
        const key = `${q.tenantId}/exports/${fid}.${s.format}`;
        await this.store.put(key, body);
        await q.query('INSERT INTO export_file (tenant_id, id, schedule_id, export_type, format, storage_key, sha256, size_bytes, created_for) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)', [
          q.tenantId, fid, s.id, s.exportType, s.format, key, sha256(body), body.length, r,
        ]);
        await this.notifications.notify(q, [r], 'report.export_ready', { exportFileId: fid, exportType: s.exportType, format: s.format, rows: rows.length });
        files++;
      }
      await q.query('UPDATE export_schedule SET last_run_on = $2 WHERE id = $1', [s.id, today]);
    }
    return { schedules: due.length, files };
  }

  /** Scheduled entry point: runs on one server per slot (JobRunner). */
  @Cron(process.env.EXPORT_CRON ?? '0 5 * * *', { name: 'scheduled-exports' })
  cron_runAllTenants() {
    return this.jobs.run('scheduled-exports', () => this.runAllTenants(), { leaseSeconds: 900 });
  }

  async runAllTenants() {
    const tenants = await this.db.global((q) => q.query<{ id: string }>("SELECT id FROM tenant WHERE status = 'active' AND move_state IS NULL"));
    for (const t of tenants) {
      try {
        await this.db.txAs(t.id, null, (q) => this.runSchedules(q));
      } catch (err) {
        this.log.error({ msg: 'scheduled export failed', tenantId: t.id, err: (err as Error).message });
      }
    }
  }

  /** Only the person a scheduled file was built for can download it; the hash is checked on the way out. */
  async exportFileFor(q: Tx, user: string, id: string) {
    const f = await q.one<{ storageKey: string; sha256: string; exportType: string; format: string; createdAt: Date }>(
      'SELECT storage_key, sha256, export_type, format, created_at FROM export_file WHERE id = $1 AND created_for = $2',
      [id, user],
    );
    if (!f) throw notFound('Export file');
    const body = await this.store.get(f.storageKey);
    if (sha256(body) !== f.sha256) throw new Error('export file integrity check failed');
    return { body, contentType: f.format === 'xlsx' ? XLSX : 'application/pdf', filename: `${f.exportType}-${new Date(f.createdAt).toISOString().slice(0, 10)}.${f.format}` };
  }
}

export const fmt = (v: unknown): string | number | null => {
  if (v === null || v === undefined) return null;
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  if (typeof v === 'boolean') return v ? 'yes' : 'no';
  return typeof v === 'number' ? v : String(v);
};
