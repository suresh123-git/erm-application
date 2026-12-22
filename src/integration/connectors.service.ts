import { Inject, Injectable, Logger, ServiceUnavailableException } from '@nestjs/common';
import { z } from 'zod';
import { AuditService } from '../audit/audit.service.js';
import { APP_CONFIG, AppConfig } from '../common/config.js';
import { badRequest, notFound } from '../common/errors.js';
import { newId } from '../common/ids.js';
import { Db, Tx } from '../database/db.service.js';
import { assertSafeUrl, OutboundPolicy } from './outbound.js';
import { SECRET_BOX, SecretBox } from './secret-box.js';

const SEV = { low: 0, medium: 1, high: 2, critical: 3 } as const;
export const jiraSettings = z.object({
  baseUrl: z.string().url().max(500),
  email: z.string().email(),
  projectKey: z.string().regex(/^[A-Z][A-Z0-9_]{1,19}$/),
  issueType: z.string().min(1).max(60).default('Task'),
  minSeverity: z.enum(['low', 'medium', 'high', 'critical']).default('high'),
});
export const serviceNowSettings = z.object({
  instanceUrl: z.string().url().max(500),
  username: z.string().min(1).max(200),
  // The table that receives work items: incident by default, or a task table such as sn_grc_issue.
  table: z.string().regex(/^[a-z][a-z0-9_]{1,79}$/).default('incident'),
  assignmentGroup: z.string().max(100).optional(),
  minSeverity: z.enum(['low', 'medium', 'high', 'critical']).default('high'),
});
const name = z.string().trim().min(2).max(100);
const secret = z.string().min(8).max(500);
export const connectorCreate = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('jira'), name, settings: jiraSettings, apiToken: secret }),
  // apiToken is the ServiceNow integration user's password (basic auth over HTTPS).
  z.object({ kind: z.literal('servicenow'), name, settings: serviceNowSettings, apiToken: secret }),
]);
type JiraSettings = z.infer<typeof jiraSettings>;
type ServiceNowSettings = z.infer<typeof serviceNowSettings>;

type Connector =
  | { id: string; kind: 'jira'; settings: JiraSettings; secretEnc: string; lastSeq: string }
  | { id: string; kind: 'servicenow'; settings: ServiceNowSettings; secretEnc: string; lastSeq: string };

// ServiceNow impact and urgency: 1 = high, 3 = low.
const SN_LEVEL = { low: 3, medium: 2, high: 1, critical: 1 } as const;
const withSlash = (u: string) => (u.endsWith('/') ? u : `${u}/`);

/**
 * Outbound ITSM sync. Each connector reads the event outbox from its own cursor, so a slow or failing
 * connector never blocks webhooks or other connectors. Issues at or above the configured severity
 * become Jira work items; closure in the ERM adds a comment. Links make every step idempotent.
 */
@Injectable()
export class ConnectorService {
  private readonly log = new Logger(ConnectorService.name);
  private readonly policy: OutboundPolicy;
  constructor(
    private readonly db: Db,
    private readonly audit: AuditService,
    @Inject(APP_CONFIG) cfg: AppConfig,
    @Inject(SECRET_BOX) private readonly box: SecretBox | null,
  ) {
    this.policy = { allowHttp: cfg.OUTBOUND_ALLOW_HTTP, allowPrivate: cfg.OUTBOUND_ALLOW_PRIVATE };
  }

  private requireBox() {
    if (!this.box) throw new ServiceUnavailableException('Integrations are not configured (INTEGRATION_SECRET_KEY is missing)');
    return this.box;
  }

  async create(q: Tx, actor: string, input: z.infer<typeof connectorCreate>) {
    const box = this.requireBox();
    try {
      await assertSafeUrl(input.kind === 'jira' ? input.settings.baseUrl : input.settings.instanceUrl, this.policy);
    } catch (e) {
      throw badRequest('unsafe_url', (e as Error).message);
    }
    const id = newId();
    // Start from the current end of the outbox: a new connector syncs new issues, not history.
    const head = await q.one<{ seq: string | null }>('SELECT max(seq)::text AS seq FROM event_outbox');
    await q.query('INSERT INTO connector (tenant_id, id, kind, name, settings, secret_enc, last_seq, created_by) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)', [
      q.tenantId, id, input.kind, input.name, input.settings, box.seal(input.apiToken, `${q.tenantId}:${id}`), head?.seq ?? '0', actor,
    ]);
    await this.audit.record(q, { objectType: 'CONNECTOR', objectId: id, action: 'create', after: { kind: input.kind, name: input.name, ...input.settings } });
    return this.get(q, id);
  }

  async get(q: Tx, id: string) {
    const c = await q.one('SELECT id, kind, name, settings, active, last_seq::float8 AS last_seq, last_error, last_run_at, created_at FROM connector WHERE id = $1', [id]);
    if (!c) throw notFound('Connector');
    return c;
  }

  list(q: Tx) {
    return q.query('SELECT id, kind, name, settings, active, last_seq::float8 AS last_seq, last_error, last_run_at, created_at FROM connector ORDER BY created_at');
  }

  async setActive(q: Tx, id: string, active: boolean) {
    await this.get(q, id);
    await q.query('UPDATE connector SET active = $2 WHERE id = $1', [id, active]);
    await this.audit.record(q, { objectType: 'CONNECTOR', objectId: id, action: 'update', before: { active: !active }, after: { active } });
    return this.get(q, id);
  }

  links(q: Tx, objectType: string, objectId: string) {
    return q.query('SELECT connector_id, external_key, url, created_at FROM external_link WHERE object_type = $1 AND object_id = $2', [objectType, objectId]);
  }

  /** One authenticated JSON call to the connector's system, through the outbound SSRF policy. */
  private async call(c: Connector, tenantId: string, method: 'POST' | 'PATCH', path: string, body: unknown) {
    const token = this.requireBox().open(c.secretEnc, `${tenantId}:${c.id}`);
    const [base, user, label] = c.kind === 'jira' ? [c.settings.baseUrl, c.settings.email, 'Jira'] : [c.settings.instanceUrl, c.settings.username, 'ServiceNow'];
    const url = new URL(path, withSlash(base)).toString();
    await assertSafeUrl(url, this.policy);
    const res = await fetch(url, {
      method,
      headers: { 'content-type': 'application/json', accept: 'application/json', authorization: `Basic ${Buffer.from(`${user}:${token}`).toString('base64')}` },
      body: JSON.stringify(body),
      redirect: 'manual',
      signal: AbortSignal.timeout(15_000),
    });
    const text = await res.text();
    if (!res.ok) throw new Error(`${label} ${res.status}: ${text.slice(0, 300)}`);
    return text ? (JSON.parse(text) as Record<string, unknown>) : {};
  }

  private adf(text: string) {
    return { type: 'doc', version: 1, content: [{ type: 'paragraph', content: [{ type: 'text', text }] }] };
  }

  /** Processes up to 100 new events for one connector; stops at the first failure so order is kept. */
  async runOne(tenantId: string, c: Connector): Promise<{ processed: number; error?: string }> {
    const events = await this.db.txAs(tenantId, null, (q) =>
      q.query<{ seq: string; eventType: string; objectId: string; payload: { status?: string } }>(
        // Order by the bigint column, not its text form (text sorts '12' before '9').
        "SELECT o.seq::text AS seq, o.event_type, o.object_id, o.payload FROM event_outbox o WHERE o.seq > $1::bigint AND o.event_type IN ('issue.created', 'issue.status_changed') ORDER BY o.seq LIMIT 100",
        [c.lastSeq],
      ),
    );
    let processed = 0;
    let lastSeq = c.lastSeq;
    let error: string | undefined;
    for (const e of events) {
      try {
        await this.handle(tenantId, c, e);
        lastSeq = e.seq;
        processed++;
      } catch (err) {
        error = (err as Error).message.slice(0, 500);
        break;
      }
    }
    // With no matching events, jump the cursor to the outbox head so it doesn't rescan.
    if (!events.length) {
      const head = await this.db.txAs(tenantId, null, (q) => q.one<{ seq: string | null }>('SELECT max(seq)::text AS seq FROM event_outbox'));
      lastSeq = head?.seq ?? lastSeq;
    }
    await this.db.txAs(tenantId, null, (q) => q.query('UPDATE connector SET last_seq = $2, last_error = $3, last_run_at = now() WHERE id = $1', [c.id, lastSeq, error ?? null]));
    return { processed, error };
  }

  private async handle(tenantId: string, c: Connector, e: { eventType: string; objectId: string; payload: { status?: string } }) {
    const issue = await this.db.txAs(tenantId, null, (q) =>
      q.one<{ issueNo: string; title: string; description: string | null; severity: keyof typeof SEV; status: string; closureNote: string | null }>(
        'SELECT issue_no, title, description, severity, status, closure_note FROM issue WHERE id = $1',
        [e.objectId],
      ),
    );
    if (!issue) return;
    const link = await this.db.txAs(tenantId, null, (q) => q.one<{ externalKey: string }>("SELECT external_key FROM external_link WHERE connector_id = $1 AND object_type = 'ISSUE' AND object_id = $2", [c.id, e.objectId]));
    if (c.kind === 'servicenow') return this.handleServiceNow(tenantId, c, e, issue, link);
    if (e.eventType === 'issue.created') {
      if (link || SEV[issue.severity] < SEV[c.settings.minSeverity]) return;
      const res = await this.call(c, tenantId, 'POST', 'rest/api/3/issue', {
        fields: {
          project: { key: c.settings.projectKey },
          issuetype: { name: c.settings.issueType },
          summary: `[${issue.issueNo}] ${issue.title}`.slice(0, 255),
          description: this.adf(`${issue.description ?? issue.title}\n\nSeverity: ${issue.severity}. Raised in the ERM platform as ${issue.issueNo}.`),
          labels: ['erm', `erm-${issue.severity}`],
        },
      });
      const key = String(res.key ?? '');
      if (!key) throw new Error('Jira did not return an issue key');
      await this.db.txAs(tenantId, null, async (q) => {
        await q.query("INSERT INTO external_link (tenant_id, connector_id, object_type, object_id, external_key, url) VALUES ($1, $2, 'ISSUE', $3, $4, $5) ON CONFLICT DO NOTHING", [
          tenantId, c.id, e.objectId, key, new URL(`browse/${key}`, c.settings.baseUrl.endsWith('/') ? c.settings.baseUrl : `${c.settings.baseUrl}/`).toString(),
        ]);
        await this.audit.record(q, { objectType: 'ISSUE', objectId: e.objectId, action: 'update', before: null, after: { [`jira:${c.id}`]: key } });
      });
      return;
    }
    if (e.eventType === 'issue.status_changed' && e.payload.status === 'closed' && link) {
      await this.call(c, tenantId, 'POST', `rest/api/3/issue/${encodeURIComponent(link.externalKey)}/comment`, { body: this.adf(`Closed in the ERM platform after independent validation. ${issue.closureNote ?? ''}`.trim()) });
    }
  }

  /**
   * ServiceNow: a qualifying issue becomes a record in the configured table (incident by default),
   * correlated back to the ERM issue; closure in the ERM adds a work note. The link stores the sys_id.
   */
  private async handleServiceNow(
    tenantId: string,
    c: Extract<Connector, { kind: 'servicenow' }>,
    e: { eventType: string; objectId: string; payload: { status?: string } },
    issue: { issueNo: string; title: string; description: string | null; severity: keyof typeof SEV; closureNote: string | null },
    link: { externalKey: string } | null | undefined,
  ) {
    const table = c.settings.table;
    if (e.eventType === 'issue.created') {
      if (link || SEV[issue.severity] < SEV[c.settings.minSeverity]) return;
      const res = await this.call(c, tenantId, 'POST', `api/now/table/${table}`, {
        short_description: `[${issue.issueNo}] ${issue.title}`.slice(0, 160),
        description: `${issue.description ?? issue.title}\n\nSeverity: ${issue.severity}. Raised in the ERM platform as ${issue.issueNo}.`,
        impact: String(SN_LEVEL[issue.severity]),
        urgency: String(SN_LEVEL[issue.severity]),
        correlation_id: e.objectId,
        correlation_display: 'ERM',
        ...(c.settings.assignmentGroup ? { assignment_group: c.settings.assignmentGroup } : {}),
      });
      const result = (res.result ?? {}) as { sys_id?: string; number?: string };
      if (!result.sys_id) throw new Error('ServiceNow did not return a sys_id');
      await this.db.txAs(tenantId, null, async (q) => {
        await q.query("INSERT INTO external_link (tenant_id, connector_id, object_type, object_id, external_key, url) VALUES ($1, $2, 'ISSUE', $3, $4, $5) ON CONFLICT DO NOTHING", [
          tenantId, c.id, e.objectId, result.sys_id, new URL(`nav_to.do?uri=${encodeURIComponent(`${table}.do?sys_id=${result.sys_id}`)}`, withSlash(c.settings.instanceUrl)).toString(),
        ]);
        await this.audit.record(q, { objectType: 'ISSUE', objectId: e.objectId, action: 'update', before: null, after: { [`servicenow:${c.id}`]: result.number ?? result.sys_id } });
      });
      return;
    }
    if (e.eventType === 'issue.status_changed' && e.payload.status === 'closed' && link) {
      await this.call(c, tenantId, 'PATCH', `api/now/table/${table}/${encodeURIComponent(link.externalKey)}`, {
        work_notes: `Closed in the ERM platform after independent validation. ${issue.closureNote ?? ''}`.trim(),
      });
    }
  }

  async runAll(tenantId: string) {
    const cs = await this.db.txAs(tenantId, null, (q) => q.query<Connector>('SELECT id, kind, settings, secret_enc, last_seq::text AS last_seq FROM connector WHERE active'));
    const out = [];
    for (const c of cs) out.push({ id: c.id, ...(await this.runOne(tenantId, c)) });
    return out;
  }
}
