import { Inject, Injectable, Logger } from '@nestjs/common';
import { z } from 'zod';
import { AuditService } from '../audit/audit.service.js';
import { APP_CONFIG, AppConfig } from '../common/config.js';
import { badRequest, conflict, forbidden, notFound, preconditionFailed } from '../common/errors.js';
import { newId } from '../common/ids.js';
import { NumberRangeService } from '../customizing/customizing.js';
import { Tx } from '../database/db.service.js';
import { assertSafeUrl } from '../integration/outbound.js';
import { AuthzService } from '../iam/authz.service.js';
import { IssueService } from '../issues/issues.js';
import { NotificationService } from '../notifications/notifications.js';
import { fetchText, parseFeed, parseLinks, type FeedItem } from './feeds.js';
import { AiGateway } from './gateway.js';
import { SuggestionService } from './suggestions.service.js';

export const feedInput = z.object({
  regulator: z.string().trim().min(2).max(40),
  name: z.string().trim().min(2).max(200),
  kind: z.enum(['rss', 'html_links', 'manual']),
  url: z.string().url().max(1000).optional(),
  linkPattern: z.string().min(2).max(200).optional(),
  enabled: z.boolean().default(true),
  note: z.string().max(1000).optional(),
}).refine((f) => f.kind === 'manual' || !!f.url, { message: 'rss and html_links feeds need a url' })
  .refine((f) => f.kind !== 'html_links' || !!f.linkPattern, { message: 'html_links feeds need a linkPattern' });
export const feedUpdate = z.object({ url: z.string().url().max(1000).optional(), linkPattern: z.string().min(2).max(200).optional(), enabled: z.boolean().optional(), note: z.string().max(1000).optional() });
export const intakeInput = z.object({
  feedId: z.string().uuid(),
  items: z.array(z.object({
    guid: z.string().min(1).max(1000).optional(),
    title: z.string().trim().min(5).max(500),
    url: z.string().url().max(1000).optional(),
    publishedAt: z.iso.datetime({ offset: true }).optional(),
    text: z.string().max(50_000).optional(),
  })).min(1).max(200),
});
export const reviewInput = z.object({ reviewerId: z.string().uuid() });
export const impactEdit = z.object({ requirementId: z.string().uuid(), note: z.string().trim().max(2000).optional(), impacted: z.boolean().default(true) });
export const decisionInput = z.object({
  decision: z.enum(['no_impact', 'impact']),
  note: z.string().trim().min(10).max(4000),
  dueInDays: z.number().int().min(1).max(365).default(60),
});

const RC = `c.id, c.change_no, c.feed_id, c.regulator, c.title, c.url, c.published_at, c.excerpt, c.status, c.reviewer_id, c.summary, c.decision_note, c.decided_by, c.decided_at, c.version, c.created_at`;
interface Change { id: string; changeNo: string; regulator: string; title: string; excerpt: string | null; status: string; reviewerId: string | null; version: number; summary: string | null }

@Injectable()
export class RegChangeService {
  private readonly log = new Logger(RegChangeService.name);
  constructor(
    @Inject(APP_CONFIG) private readonly cfg: AppConfig,
    private readonly audit: AuditService,
    private readonly authz: AuthzService,
    private readonly ranges: NumberRangeService,
    private readonly issues: IssueService,
    private readonly notifications: NotificationService,
    private readonly gateway: AiGateway,
    private readonly suggestions: SuggestionService,
  ) {}

  private get policy() {
    return { allowHttp: this.cfg.OUTBOUND_ALLOW_HTTP, allowPrivate: this.cfg.OUTBOUND_ALLOW_PRIVATE };
  }

  // ---------- feeds (RCM-01) ----------

  listFeeds(q: Tx) {
    return q.query('SELECT id, regulator, name, kind, url, link_pattern, enabled, note, last_polled_at, last_status FROM reg_feed ORDER BY regulator, name');
  }

  async createFeed(q: Tx, actor: string, input: z.infer<typeof feedInput>) {
    await this.authz.assert(q, actor, 'REG_CHANGE', 'CHANGE');
    if (input.url) await assertSafeUrl(input.url, this.policy).catch((e: Error) => { throw badRequest('unsafe_url', e.message); });
    const id = newId();
    await q.query('INSERT INTO reg_feed (tenant_id, id, regulator, name, kind, url, link_pattern, enabled, note) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)', [
      q.tenantId, id, input.regulator, input.name, input.kind, input.url ?? null, input.linkPattern ?? null, input.enabled, input.note ?? null,
    ]).catch((e: { code?: string }) => {
      if (e.code === '23505') throw conflict('duplicate_feed', 'That regulator already has a feed with this name');
      throw e;
    });
    await this.audit.record(q, { objectType: 'REG_FEED', objectId: id, action: 'create', after: { ...input } });
    return (await this.listFeeds(q)).find((f) => f.id === id);
  }

  async updateFeed(q: Tx, actor: string, id: string, input: z.infer<typeof feedUpdate>) {
    await this.authz.assert(q, actor, 'REG_CHANGE', 'CHANGE');
    if (input.url) await assertSafeUrl(input.url, this.policy).catch((e: Error) => { throw badRequest('unsafe_url', e.message); });
    const r = await q.one('UPDATE reg_feed SET url = coalesce($2, url), link_pattern = coalesce($3, link_pattern), enabled = coalesce($4, enabled), note = coalesce($5, note) WHERE id = $1 RETURNING id', [
      id, input.url ?? null, input.linkPattern ?? null, input.enabled ?? null, input.note ?? null,
    ]);
    if (!r) throw notFound('Feed');
    await this.audit.record(q, { objectType: 'REG_FEED', objectId: id, action: 'update', before: null, after: { ...input } });
    return (await this.listFeeds(q)).find((f) => f.id === id);
  }

  private async addItems(q: Tx, feed: { id: string; regulator: string }, items: FeedItem[]) {
    let added = 0;
    const created: { id: string; title: string }[] = [];
    for (const it of items) {
      const exists = await q.one('SELECT 1 FROM reg_change WHERE feed_id = $1 AND guid = $2', [feed.id, it.guid]);
      if (exists) continue;
      const id = newId();
      const no = await this.ranges.next(q, 'REG_CHANGE');
      await q.query('INSERT INTO reg_change (tenant_id, id, change_no, feed_id, regulator, guid, title, url, published_at, excerpt) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)', [
        q.tenantId, id, no, feed.id, feed.regulator, it.guid, it.title, it.url, it.publishedAt, it.excerpt,
      ]);
      created.push({ id, title: it.title });
      added++;
    }
    if (added) {
      const reviewers = await this.authz.holders(q, 'REG_CHANGE', 'REVIEW', (await q.one<{ id: string }>('SELECT id FROM org_unit WHERE parent_id IS NULL'))!.id);
      await this.notifications.notify(q, reviewers, 'regulatory.change_received', { regulator: feed.regulator, count: added, first: created[0]!.title });
    }
    return { added, ids: created.map((c) => c.id) };
  }

  /** Polls one feed; network or parse errors are recorded on the feed, not thrown. */
  async poll(q: Tx, feedId: string) {
    const f = await q.one<{ id: string; regulator: string; kind: string; url: string | null; linkPattern: string | null; enabled: boolean }>('SELECT id, regulator, kind, url, link_pattern, enabled FROM reg_feed WHERE id = $1', [feedId]);
    if (!f) throw notFound('Feed');
    if (f.kind === 'manual') throw conflict('manual_feed', 'This feed takes items through the intake API');
    let items: FeedItem[];
    try {
      const body = await fetchText(f.url!, this.policy);
      items = f.kind === 'rss' ? parseFeed(body) : parseLinks(body, f.url!, f.linkPattern!);
    } catch (e) {
      const msg = `failed: ${(e as Error).message}`.slice(0, 300);
      await q.query('UPDATE reg_feed SET last_polled_at = now(), last_status = $2 WHERE id = $1', [feedId, msg]);
      return { feedId, added: 0, status: msg };
    }
    const r = await this.addItems(q, f, items);
    await q.query('UPDATE reg_feed SET last_polled_at = now(), last_status = $2 WHERE id = $1', [feedId, `ok: ${items.length} items, ${r.added} new`]);
    return { feedId, found: items.length, added: r.added, status: 'ok' };
  }

  async pollAll(q: Tx) {
    const feeds = await q.query<{ id: string }>("SELECT id FROM reg_feed WHERE enabled AND kind <> 'manual'");
    const out = [];
    for (const f of feeds) out.push(await this.poll(q, f.id));
    return out;
  }

  /** Items posted by people or other systems (IRDAI email alerts, CERT-In mailing list). */
  async intake(q: Tx, actor: string, input: z.infer<typeof intakeInput>) {
    await this.authz.assert(q, actor, 'REG_CHANGE', 'CHANGE');
    const f = await q.one<{ id: string; regulator: string }>('SELECT id, regulator FROM reg_feed WHERE id = $1', [input.feedId]);
    if (!f) throw notFound('Feed');
    const items = input.items.map((i) => ({ guid: i.guid ?? i.url ?? `${i.title}|${i.publishedAt ?? ''}`, title: i.title, url: i.url ?? null, publishedAt: i.publishedAt ? new Date(i.publishedAt) : null, excerpt: i.text ?? null }));
    const r = await this.addItems(q, f, items);
    await this.audit.record(q, { objectType: 'REG_FEED', objectId: f.id, action: 'update', before: null, after: { intake: input.items.length, added: r.added } });
    return r;
  }

  // ---------- changes ----------

  async change(q: Tx, user: string, id: string) {
    await this.authz.assert(q, user, 'REG_CHANGE', 'DISPLAY');
    const c = await q.one<Change>(`SELECT ${RC} FROM reg_change c WHERE c.id = $1`, [id]);
    if (!c) throw notFound('Regulatory change');
    const impacts = await q.query(
      `SELECT i.requirement_id, r.ref, r.title, f.code AS framework, i.note, i.added_by, i.added_at FROM reg_change_impact i
         JOIN requirement r ON r.id = i.requirement_id JOIN framework f ON f.id = r.framework_id WHERE i.change_id = $1 ORDER BY f.code, r.ref`,
      [id],
    );
    const issues = await q.query('SELECT i.id, i.issue_no, i.title, i.status, i.owner_id, l.control_id FROM reg_change_issue l JOIN issue i ON i.tenant_id = l.tenant_id AND i.id = l.issue_id WHERE l.change_id = $1 ORDER BY i.issue_no', [id]);
    const suggestions = await q.query("SELECT id, kind, status, created_at FROM ai_suggestion WHERE target_type = 'REG_CHANGE' AND target_id = $1 ORDER BY created_at DESC", [id]);
    return { ...c, impacts, issues, suggestions };
  }

  list(q: Tx, f: { status?: string; regulator?: string }) {
    return q.query(
      `SELECT c.id, c.change_no, c.regulator, c.title, c.url, c.published_at, c.status, c.reviewer_id, c.created_at FROM reg_change c
        WHERE ($1::text IS NULL OR c.status = $1) AND ($2::text IS NULL OR c.regulator = $2) ORDER BY coalesce(c.published_at, c.created_at) DESC LIMIT 500`,
      [f.status ?? null, f.regulator ?? null],
    );
  }

  async assign(q: Tx, actor: string, id: string, input: z.infer<typeof reviewInput>) {
    await this.authz.assert(q, actor, 'REG_CHANGE', 'REVIEW');
    const c = await this.change(q, actor, id);
    if (!['new', 'in_review'].includes(c.status)) throw conflict('invalid_status', `The change is already ${c.status.replace('_', ' ')}`);
    if (!(await this.authz.has(q, input.reviewerId, 'REG_CHANGE', 'REVIEW'))) throw badRequest('invalid_reviewer', 'The reviewer needs the REG_CHANGE/REVIEW permission');
    await q.query("UPDATE reg_change SET status = 'in_review', reviewer_id = $2, version = version + 1 WHERE id = $1", [id, input.reviewerId]);
    await this.audit.record(q, { objectType: 'REG_CHANGE', objectId: id, action: 'update', before: { status: c.status }, after: { status: 'in_review', reviewerId: input.reviewerId } });
    await this.notifications.notify(q, [input.reviewerId], 'regulatory.change_assigned', { changeId: id, changeNo: c.changeNo, title: c.title });
    return this.change(q, actor, id);
  }

  /**
   * RCM-02: a summary with quoted obligations, and suggested impacts among the requirements of
   * frameworks in force (most similar first). Both are suggestions for the reviewer.
   */
  async analyse(q: Tx, user: string, id: string) {
    const c = await this.change(q, user, id);
    const text = [c.title, c.excerpt ?? ''].join('\n\n').trim();
    const summary = await this.gateway.run(q, user, 'reg_summary', { regulator: c.regulator, title: c.title, text }, { type: 'REG_CHANGE', id });
    const s1 = await this.suggestions.store(q, user, {
      kind: 'reg_summary', targetType: 'REG_CHANGE', targetId: id, callId: summary.callId, payload: summary.output,
      citations: summary.output.obligations.map((o) => ({ quote: o.quote })),
    });
    const requirements = await q.query<{ id: string; ref: string; title: string; framework: string }>(
      `SELECT r.id, r.ref, r.title, f.code AS framework FROM requirement r JOIN framework f ON f.id = r.framework_id
        WHERE f.status <> 'superseded' AND NOT EXISTS (SELECT 1 FROM requirement x WHERE x.parent_id = r.id)
        ORDER BY greatest(similarity(r.title, $1), word_similarity(r.title, $1)) DESC LIMIT 40`,
      [text.slice(0, 3000)],
    );
    const impact = await this.gateway.run(q, user, 'reg_impact', { change: { title: c.title, text }, requirements }, { type: 'REG_CHANGE', id });
    const byId = new Map(requirements.map((r) => [r.id, r]));
    const s2 = await this.suggestions.store(q, user, {
      kind: 'reg_impact', targetType: 'REG_CHANGE', targetId: id, callId: impact.callId, confidence: impact.output.confidence,
      payload: { impacts: impact.output.impacts.map((i) => ({ ...i, ref: byId.get(i.requirementId)!.ref, title: byId.get(i.requirementId)!.title, framework: byId.get(i.requirementId)!.framework })) },
    });
    return { summary: s1, impact: s2 };
  }

  /** Handlers used when a reviewer accepts a regulatory suggestion. */
  appliers(q: Tx, user: string) {
    return {
      reg_summary: async (s: { targetId: string; payload: Record<string, unknown> }) => {
        await q.query('UPDATE reg_change SET summary = $2, version = version + 1 WHERE id = $1', [s.targetId, s.payload.summary]);
        return { summary: s.payload.summary };
      },
      reg_impact: async (s: { targetId: string; payload: Record<string, unknown> }, selected?: string[]) => {
        const items = (s.payload.impacts as { requirementId: string; reason: string }[]).filter((i) => !selected || selected.includes(i.requirementId));
        for (const i of items) await this.editImpact(q, user, s.targetId, { requirementId: i.requirementId, note: `AI suggestion accepted: ${i.reason}`, impacted: true }, true);
        return { impacts: items.map((i) => i.requirementId) };
      },
    };
  }

  async editImpact(q: Tx, actor: string, id: string, input: z.infer<typeof impactEdit>, internal = false) {
    if (!internal) await this.authz.assert(q, actor, 'REG_CHANGE', 'REVIEW');
    const c = await q.one<{ status: string }>('SELECT status FROM reg_change WHERE id = $1', [id]);
    if (!c) throw notFound('Regulatory change');
    if (!['new', 'in_review'].includes(c.status)) throw conflict('invalid_status', 'The change has been decided');
    if (!(await q.one('SELECT 1 FROM requirement WHERE id = $1', [input.requirementId]))) throw badRequest('invalid_requirement', 'No such requirement');
    if (input.impacted) {
      await q.query('INSERT INTO reg_change_impact (tenant_id, change_id, requirement_id, note, added_by) VALUES ($1, $2, $3, $4, $5) ON CONFLICT (tenant_id, change_id, requirement_id) DO UPDATE SET note = EXCLUDED.note', [
        q.tenantId, id, input.requirementId, input.note ?? null, actor,
      ]);
    } else {
      await q.query('DELETE FROM reg_change_impact WHERE change_id = $1 AND requirement_id = $2', [id, input.requirementId]);
    }
    await this.audit.record(q, { objectType: 'REG_CHANGE', objectId: id, action: 'update', before: null, after: { [input.impacted ? 'impactAdded' : 'impactRemoved']: input.requirementId } });
    return internal ? null : this.change(q, actor, id);
  }

  /**
   * RCM-03: the reviewer decides. "Impact" needs at least one impacted requirement and raises one
   * issue per active control mapped to those requirements, for the control owner to update the
   * control; "no impact" closes the item with the reasoning on record.
   */
  async decide(q: Tx, actor: string, id: string, version: number, input: z.infer<typeof decisionInput>) {
    await this.authz.assert(q, actor, 'REG_CHANGE', 'REVIEW');
    const c = await this.change(q, actor, id);
    if (c.status !== 'in_review') throw conflict('invalid_status', 'Assign a reviewer first');
    if (actor !== c.reviewerId) throw forbidden('Only the assigned reviewer decides');
    if (input.decision === 'impact' && !c.impacts.length) throw conflict('no_impacts', 'Record at least one impacted requirement');
    const r = await q.one("UPDATE reg_change SET status = $3, decision_note = $4, decided_by = $5, decided_at = now(), version = version + 1 WHERE id = $1 AND version = $2 RETURNING id", [
      id, version, input.decision, input.note, actor,
    ]);
    if (!r) throw preconditionFailed();
    let raised = 0;
    if (input.decision === 'impact') {
      const controls = await q.query<{ id: string; controlNo: string; title: string; ownerId: string; orgUnitId: string; refs: string }>(
        `SELECT c.id, c.control_no, c.title, c.owner_id, c.org_unit_id, string_agg(DISTINCT r.ref, ', ') AS refs
           FROM reg_change_impact i JOIN control_requirement_map m ON m.tenant_id = i.tenant_id AND m.requirement_id = i.requirement_id
           JOIN control c ON c.tenant_id = m.tenant_id AND c.id = m.control_id AND c.status = 'active'
           JOIN requirement r ON r.id = i.requirement_id
          WHERE i.change_id = $1 GROUP BY c.id, c.control_no, c.title, c.owner_id, c.org_unit_id`,
        [id],
      );
      for (const ctl of controls) {
        const issue = await this.issues.raise(q, {
          sourceType: 'regulatory_change', sourceId: newId(), title: `${c.changeNo}: update ${ctl.controlNo} for ${c.regulator} change`.slice(0, 300),
          description: `${c.title}\n\nRequirements affected: ${ctl.refs}.\n\nReviewer's note: ${input.note}`, severity: 'medium', orgUnitId: ctl.orgUnitId, ownerId: ctl.ownerId, dueInDays: input.dueInDays,
        });
        await q.query('INSERT INTO reg_change_issue (tenant_id, change_id, issue_id, control_id) VALUES ($1, $2, $3, $4)', [q.tenantId, id, issue.id, ctl.id]);
        raised++;
      }
    }
    await this.audit.record(q, { objectType: 'REG_CHANGE', objectId: id, action: 'update', before: { status: 'in_review' }, after: { status: input.decision, note: input.note, issuesRaised: raised } });
    return this.change(q, actor, id);
  }

  /** An impacted change closes once every issue it raised is closed. */
  async closeFinished(q: Tx) {
    return (await q.query(
      `UPDATE reg_change c SET status = 'closed', version = version + 1 WHERE c.status = 'impact'
          AND NOT EXISTS (SELECT 1 FROM reg_change_issue l JOIN issue i ON i.tenant_id = l.tenant_id AND i.id = l.issue_id WHERE l.change_id = c.id AND i.status <> 'closed') RETURNING id`,
    )).length;
  }
}
