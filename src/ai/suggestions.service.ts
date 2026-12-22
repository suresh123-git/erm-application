import { Injectable } from '@nestjs/common';
import { z } from 'zod';
import { AuditService } from '../audit/audit.service.js';
import { badRequest, conflict, forbidden, notFound } from '../common/errors.js';
import { newId } from '../common/ids.js';
import { ComplianceService } from '../compliance/compliance.service.js';
import { Tx } from '../database/db.service.js';
import { EvidenceService } from '../evidence/evidence.service.js';
import { AuthzService, coversOrg } from '../iam/authz.service.js';
import { AiGateway } from './gateway.js';
import { locate } from './tasks.js';
import { documentText } from './text.js';

export const extractionInput = z.object({
  documentId: z.string().uuid(),
  version: z.number().int().min(1).optional(),
  fields: z.array(z.object({ name: z.string().regex(/^[a-z][a-z0-9_]{1,39}$/), description: z.string().trim().min(3).max(300) })).min(1).max(20),
});
export const narrativeInput = z.object({
  kind: z.enum(['risk_profile_summary', 'issue_status_summary', 'engagement_summary']),
  targetId: z.string().uuid().optional(),
  audience: z.string().trim().min(3).max(100).default('the board risk committee'),
});
export const decisionInput = z.object({
  decision: z.enum(['accept', 'reject']),
  note: z.string().trim().max(2000).optional(),
  // For list suggestions, the items the person accepts (all when omitted).
  selected: z.array(z.string()).max(50).optional(),
  // For narratives, the person's edited text replaces the draft.
  editedText: z.string().trim().min(20).max(8000).optional(),
});

const EXPIRY_DAYS = 30;

interface Suggestion { id: string; kind: string; targetType: string; targetId: string; payload: Record<string, unknown>; status: string; requestedBy: string; createdAt: Date }

@Injectable()
export class SuggestionService {
  constructor(
    private readonly gateway: AiGateway,
    private readonly audit: AuditService,
    private readonly authz: AuthzService,
    private readonly compliance: ComplianceService,
    private readonly evidence: EvidenceService,
  ) {}

  /** Saves a suggestion; an older pending one of the same kind for the same target is superseded. */
  async store(q: Tx, user: string, s: { kind: string; targetType: string; targetId: string; payload: unknown; citations?: unknown[]; rationale?: string; confidence?: number; callId: string }) {
    await q.query("UPDATE ai_suggestion SET status = 'superseded' WHERE kind = $1 AND target_type = $2 AND target_id = $3 AND status = 'pending'", [s.kind, s.targetType, s.targetId]);
    const id = newId();
    await q.query(
      `INSERT INTO ai_suggestion (tenant_id, id, kind, target_type, target_id, payload, citations, rationale, confidence, call_id, requested_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
      [q.tenantId, id, s.kind, s.targetType, s.targetId, JSON.stringify(s.payload), JSON.stringify(s.citations ?? []), s.rationale ?? null, s.confidence ?? null, s.callId, user],
    );
    return this.get(q, user, id);
  }

  async get(q: Tx, user: string, id: string) {
    const s = await q.one<Suggestion>(
      'SELECT id, kind, target_type, target_id, payload, citations, rationale, confidence::float8, call_id, status, requested_by, decided_by, decided_at, decision_note, applied, created_at FROM ai_suggestion WHERE id = $1',
      [id],
    );
    if (!s) throw notFound('Suggestion');
    await this.assertCanSee(q, user, s.targetType, s.targetId);
    return s;
  }

  async list(q: Tx, user: string, f: { status?: string; kind?: string; targetType?: string; targetId?: string }) {
    const rows = await q.query<{ targetType: string; targetId: string }>(
      `SELECT id, kind, target_type, target_id, payload, rationale, confidence::float8, status, requested_by, decided_by, created_at FROM ai_suggestion
        WHERE ($1::text IS NULL OR status = $1) AND ($2::text IS NULL OR kind = $2) AND ($3::text IS NULL OR target_type = $3) AND ($4::uuid IS NULL OR target_id = $4)
        ORDER BY created_at DESC LIMIT 500`,
      [f.status ?? null, f.kind ?? null, f.targetType ?? null, f.targetId ?? null],
    );
    // Only suggestions on things the caller may see.
    const seen = new Map<string, boolean>();
    const out = [];
    for (const r of rows) {
      const key = `${r.targetType}:${r.targetId}`;
      if (!seen.has(key)) seen.set(key, await this.canSee(q, user, r.targetType, r.targetId));
      if (seen.get(key)) out.push(r);
    }
    return out;
  }

  // ---------- who may see and act on a target ----------

  private static TARGETS: Record<string, { table: string; object: string; change: [string, string] }> = {
    RISK: { table: 'risk', object: 'RISK', change: ['RISK', 'CHANGE'] },
    CONTROL: { table: 'control', object: 'CONTROL', change: ['COMPLIANCE', 'CHANGE'] },
    DOCUMENT: { table: 'document', object: 'EVIDENCE', change: ['EVIDENCE', 'UPLOAD'] },
    REG_CHANGE: { table: 'reg_change', object: 'REG_CHANGE', change: ['REG_CHANGE', 'REVIEW'] },
    SIGNAL: { table: 'ext_signal', object: 'EMERGING_RISK', change: ['EMERGING_RISK', 'CHANGE'] },
    REPORT: { table: '', object: 'REPORT', change: ['REPORT', 'DISPLAY'] },
    ENGAGEMENT: { table: 'audit_engagement', object: 'AUDIT', change: ['AUDIT', 'REVIEW'] },
  };

  private async orgOf(q: Tx, targetType: string, targetId: string) {
    const t = SuggestionService.TARGETS[targetType];
    if (!t) throw badRequest('invalid_target', `No AI suggestions on ${targetType}`);
    if (!t.table) return null;
    const hasOrg = !['reg_change', 'ext_signal'].includes(t.table);
    const row = await q.one<{ orgUnitId: string | null }>(`SELECT ${hasOrg ? 'org_unit_id' : 'NULL::uuid AS org_unit_id'} FROM ${t.table} WHERE id = $1`, [targetId]);
    if (!row) throw notFound(targetType.toLowerCase().replace('_', ' '));
    return row.orgUnitId;
  }

  async canSee(q: Tx, user: string, targetType: string, targetId: string) {
    const t = SuggestionService.TARGETS[targetType];
    if (!t) return false;
    const org = await this.orgOf(q, targetType, targetId).catch(() => undefined);
    if (org === undefined) return false;
    return this.authz.has(q, user, t.object, 'DISPLAY', org ? { orgUnitId: org } : {});
  }

  async assertCanSee(q: Tx, user: string, targetType: string, targetId: string) {
    if (!(await this.canSee(q, user, targetType, targetId))) throw notFound(targetType.toLowerCase().replace('_', ' '));
  }

  private async assertCanChange(q: Tx, user: string, targetType: string, targetId: string) {
    const t = SuggestionService.TARGETS[targetType]!;
    const org = await this.orgOf(q, targetType, targetId);
    await this.authz.assert(q, user, t.change[0], t.change[1], org ? { orgUnitId: org } : {});
  }

  // ---------- requests (AIA-02..04) ----------

  async suggestCategory(q: Tx, user: string, riskId: string) {
    await this.assertCanSee(q, user, 'RISK', riskId);
    const risk = (await q.one<{ title: string; description: string | null; categoryId: string }>('SELECT title, description, category_id FROM risk WHERE id = $1', [riskId]))!;
    const categories = await q.query<{ id: string; code: string; name: string }>('SELECT id, code, name FROM risk_category WHERE active ORDER BY code');
    const r = await this.gateway.run(q, user, 'risk_category', { risk, categories }, { type: 'RISK', id: riskId });
    const chosen = categories.find((c) => c.id === r.output.categoryId)!;
    return this.store(q, user, {
      kind: 'risk_category', targetType: 'RISK', targetId: riskId, callId: r.callId,
      payload: { categoryId: chosen.id, code: chosen.code, name: chosen.name, current: risk.categoryId, unchanged: chosen.id === risk.categoryId },
      rationale: r.output.rationale, confidence: r.output.confidence,
    });
  }

  /** Candidates come from the framework's requirements most similar to the control (pg_trgm), so the model chooses among real ones. */
  async suggestRequirements(q: Tx, user: string, controlId: string, frameworkId: string) {
    await this.assertCanSee(q, user, 'CONTROL', controlId);
    const control = (await q.one<{ title: string; description: string | null }>('SELECT title, description FROM control WHERE id = $1', [controlId]))!;
    if (!(await q.one('SELECT 1 FROM framework WHERE id = $1', [frameworkId]))) throw notFound('Framework');
    const requirements = await q.query<{ id: string; ref: string; title: string }>(
      `SELECT r.id, r.ref, r.title FROM requirement r
        WHERE r.framework_id = $1 AND NOT EXISTS (SELECT 1 FROM requirement c WHERE c.parent_id = r.id)
          AND NOT EXISTS (SELECT 1 FROM control_requirement_map m WHERE m.control_id = $3 AND m.requirement_id = r.id)
        ORDER BY greatest(similarity(r.title, $2), word_similarity($2, r.title)) DESC, r.sort_order LIMIT 40`,
      [frameworkId, `${control.title} ${control.description ?? ''}`.slice(0, 2000), controlId],
    );
    if (!requirements.length) throw conflict('no_candidates', 'Every requirement of this framework is already mapped to the control');
    const r = await this.gateway.run(q, user, 'control_requirements', { control, requirements }, { type: 'CONTROL', id: controlId });
    const byId = new Map(requirements.map((x) => [x.id, x]));
    return this.store(q, user, {
      kind: 'control_requirements', targetType: 'CONTROL', targetId: controlId, callId: r.callId, confidence: r.output.confidence,
      payload: { frameworkId, matches: r.output.matches.map((m) => ({ ...m, ref: byId.get(m.requirementId)!.ref, title: byId.get(m.requirementId)!.title })) },
    });
  }

  async suggestDuplicates(q: Tx, user: string, riskId: string) {
    await this.assertCanSee(q, user, 'RISK', riskId);
    const risk = (await q.one<{ title: string; description: string | null }>('SELECT title, description FROM risk WHERE id = $1', [riskId]))!;
    const candidates = await q.query<{ id: string; riskNo: string; title: string; description: string | null }>(
      `SELECT r.id, r.risk_no, r.title, r.description FROM risk r
        WHERE r.id <> $1 AND r.status <> 'retired' AND ${coversOrg('RISK', 'DISPLAY', 'r.org_unit_id', '$3')}
        ORDER BY similarity(r.title || ' ' || coalesce(r.description, ''), $2) DESC LIMIT 15`,
      [riskId, `${risk.title} ${risk.description ?? ''}`, user],
    );
    if (!candidates.length) throw conflict('no_candidates', 'There are no other risks to compare with');
    const r = await this.gateway.run(q, user, 'duplicate_risks', { risk, candidates }, { type: 'RISK', id: riskId });
    const byId = new Map(candidates.map((x) => [x.id, x]));
    return this.store(q, user, {
      kind: 'duplicate_risks', targetType: 'RISK', targetId: riskId, callId: r.callId,
      payload: { duplicates: r.output.duplicates.map((d) => ({ ...d, riskNo: byId.get(d.riskId)!.riskNo, title: byId.get(d.riskId)!.title })) },
    });
  }

  /** Each extracted value carries its quote and character offsets in the document version it came from. */
  async suggestExtraction(q: Tx, user: string, input: z.infer<typeof extractionInput>) {
    const d = await this.evidence.get(q, user, input.documentId);
    const version = input.version ?? d.currentVersion;
    const file = await this.evidence.read(q, input.documentId, version);
    const { text, truncated } = await documentText(file.mime, file.data);
    const r = await this.gateway.run(q, user, 'evidence_extraction', { text, fields: input.fields }, { type: 'DOCUMENT', id: input.documentId });
    const fields = r.output.fields.map((f) => ({ ...f, ...locate(text, f.quote)! }));
    return this.store(q, user, {
      kind: 'evidence_extraction', targetType: 'DOCUMENT', targetId: input.documentId, callId: r.callId,
      payload: { version, sha256: file.sha256, truncated, requested: input.fields.map((f) => f.name), fields, missing: input.fields.map((f) => f.name).filter((n) => !fields.some((x) => x.name === n)) },
      citations: fields.map((f) => ({ documentId: input.documentId, version, start: f.start, end: f.end, quote: f.quote })),
    });
  }

  /** Facts are computed here from the database; the model only writes prose around them. */
  async suggestNarrative(q: Tx, user: string, input: z.infer<typeof narrativeInput>) {
    let facts: Record<string, string | number>;
    let target: { type: string; id: string };
    if (input.kind === 'engagement_summary') {
      if (!input.targetId) throw badRequest('target_required', 'Give the engagement');
      await this.assertCanSee(q, user, 'ENGAGEMENT', input.targetId);
      const e = (await q.one<{ engagementNo: string; title: string; opinion: string | null }>('SELECT engagement_no, title, opinion FROM audit_engagement WHERE id = $1', [input.targetId]))!;
      const f = await q.query<{ rating: string; n: number }>("SELECT rating, count(*)::int AS n FROM audit_finding WHERE engagement_id = $1 AND status <> 'withdrawn' GROUP BY rating", [input.targetId]);
      const wp = (await q.one<{ n: number; exceptions: number }>("SELECT count(*)::int AS n, count(*) FILTER (WHERE conclusion IN ('exception', 'not_effective'))::int AS exceptions FROM audit_workpaper WHERE engagement_id = $1", [input.targetId]))!;
      facts = { engagement: `${e.engagementNo} ${e.title}`, opinion: e.opinion ?? 'not yet given', workpapers: wp.n, workpapers_with_exceptions: wp.exceptions, ...Object.fromEntries(f.map((x) => [`${x.rating}_findings`, x.n])) };
      target = { type: 'ENGAGEMENT', id: input.targetId };
    } else if (input.kind === 'risk_profile_summary') {
      await this.authz.assert(q, user, 'RISK', 'DISPLAY');
      const r = (await q.one<Record<string, number>>(
        `SELECT count(*)::int AS active_risks, count(*) FILTER (WHERE b.risk_id IS NOT NULL)::int AS appetite_breaches,
                count(*) FILTER (WHERE r.created_at > now() - interval '90 days')::int AS new_in_90_days
           FROM risk r LEFT JOIN (SELECT DISTINCT risk_id FROM appetite_breach WHERE status = 'open') b ON b.risk_id = r.id
          WHERE r.status = 'active' AND ${coversOrg('RISK', 'DISPLAY', 'r.org_unit_id', '$1')}`,
        [user],
      ))!;
      const bands = await q.query<{ band: string; n: number }>(
        `SELECT rc.band_code AS band, count(*)::int AS n FROM risk r JOIN risk_score_current rc ON rc.tenant_id = r.tenant_id AND rc.risk_id = r.id AND rc.score_type = 'residual'
          WHERE r.status = 'active' AND ${coversOrg('RISK', 'DISPLAY', 'r.org_unit_id', '$1')} GROUP BY 1 ORDER BY 1`,
        [user],
      );
      facts = { ...r, ...Object.fromEntries(bands.map((b) => [`residual_${b.band.toLowerCase()}`, b.n])) };
      target = { type: 'REPORT', id: '00000000-0000-0000-0000-000000000001' };
    } else {
      await this.authz.assert(q, user, 'ISSUE', 'DISPLAY');
      facts = (await q.one<Record<string, number>>(
        `SELECT count(*) FILTER (WHERE status <> 'closed')::int AS open_issues,
                count(*) FILTER (WHERE status <> 'closed' AND due_date < current_date)::int AS overdue_issues,
                count(*) FILTER (WHERE status <> 'closed' AND severity IN ('high', 'critical'))::int AS open_high_or_critical,
                count(*) FILTER (WHERE closed_at > now() - interval '30 days')::int AS closed_last_30_days
           FROM issue i WHERE ${coversOrg('ISSUE', 'DISPLAY', 'i.org_unit_id', '$1')}`,
        [user],
      ))!;
      target = { type: 'REPORT', id: '00000000-0000-0000-0000-000000000002' };
    }
    const r = await this.gateway.run(q, user, 'narrative', { kind: input.kind, audience: input.audience, facts }, target);
    return this.store(q, user, { kind: 'narrative', targetType: target.type, targetId: target.id, callId: r.callId, payload: { kind: input.kind, audience: input.audience, text: r.output.text, facts } });
  }

  // ---------- decisions (AIA-05) ----------

  /**
   * Accepting applies the suggestion through the normal checks for its target, as the person who
   * accepts it; rejecting records why. Nothing an AI suggests is applied any other way.
   */
  async decide(q: Tx, user: string, id: string, input: z.infer<typeof decisionInput>, apply: Record<string, (s: Suggestion, selected: string[] | undefined) => Promise<unknown>> = {}) {
    const s = await this.get(q, user, id);
    if (s.status !== 'pending') throw conflict('invalid_status', `This suggestion is ${s.status}`);
    if (Date.now() - new Date(s.createdAt).getTime() > EXPIRY_DAYS * 864e5) {
      await q.query("UPDATE ai_suggestion SET status = 'expired' WHERE id = $1", [id]);
      throw conflict('expired', `Suggestions expire after ${EXPIRY_DAYS} days; ask again`);
    }
    let applied: unknown = null;
    if (input.decision === 'accept') {
      await this.assertCanChange(q, user, s.targetType, s.targetId);
      applied = await (apply[s.kind] ?? ((x, sel) => this.applyBuiltIn(q, user, x, sel, input.editedText)))(s, input.selected);
    }
    await q.query("UPDATE ai_suggestion SET status = $2, decided_by = $3, decided_at = now(), decision_note = $4, applied = $5 WHERE id = $1", [
      id, input.decision === 'accept' ? 'accepted' : 'rejected', user, input.note ?? null, applied === null ? null : JSON.stringify(applied),
    ]);
    await this.audit.record(q, { objectType: 'AI_SUGGESTION', objectId: id, action: 'update', before: { status: 'pending' }, after: { status: input.decision === 'accept' ? 'accepted' : 'rejected', kind: s.kind, target: `${s.targetType}:${s.targetId}`, applied } });
    return this.get(q, user, id);
  }

  private async applyBuiltIn(q: Tx, user: string, s: Suggestion, selected: string[] | undefined, editedText?: string) {
    const p = s.payload as Record<string, unknown>;
    switch (s.kind) {
      case 'risk_category': {
        if (p.unchanged) return { categoryId: p.categoryId, changed: false };
        const r = await q.one<{ categoryId: string; status: string }>('SELECT category_id, status FROM risk WHERE id = $1', [s.targetId]);
        if (!r || r.status === 'retired') throw conflict('invalid_status', 'The risk is retired');
        await q.query('UPDATE risk SET category_id = $2, version = version + 1, updated_at = now() WHERE id = $1', [s.targetId, p.categoryId]);
        await this.audit.record(q, { objectType: 'RISK', objectId: s.targetId, action: 'update', before: { categoryId: r.categoryId }, after: { categoryId: p.categoryId, via: `AI suggestion ${s.id}` } });
        return { categoryId: p.categoryId, changed: true };
      }
      case 'control_requirements': {
        const matches = (p.matches as { requirementId: string; coverage: 'full' | 'partial'; rationale: string }[]).filter((m) => !selected || selected.includes(m.requirementId));
        if (selected && matches.length !== selected.length) throw badRequest('invalid_selection', 'Select requirements from the suggestion');
        for (const m of matches) await this.compliance.map(q, user, s.targetId, m.requirementId, { coverage: m.coverage, rationale: `Accepted AI suggestion: ${m.rationale}` });
        return { mapped: matches.map((m) => m.requirementId) };
      }
      case 'duplicate_risks': {
        // Confirming duplicates records the judgement; merging or retiring stays a deliberate step.
        const ids = (p.duplicates as { riskId: string }[]).map((d) => d.riskId).filter((r) => !selected || selected.includes(r));
        return { confirmedDuplicates: ids };
      }
      case 'evidence_extraction': {
        const fields = (p.fields as { name: string; value: string; quote: string; start: number; end: number }[]).filter((f) => !selected || selected.includes(f.name));
        // The document must not have changed since: facts are tied to the exact version and text.
        const v = await q.one<{ sha256: string }>('SELECT sha256 FROM document_version WHERE document_id = $1 AND version = $2', [s.targetId, p.version]);
        if (!v || v.sha256 !== p.sha256) throw conflict('document_changed', 'The document changed since the suggestion was made; ask again');
        for (const f of fields) {
          await q.query('INSERT INTO document_fact (tenant_id, id, document_id, version, name, value, quote, char_start, char_end, suggestion_id, accepted_by) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)', [
            q.tenantId, newId(), s.targetId, p.version, f.name, f.value, f.quote, f.start, f.end, s.id, user,
          ]);
        }
        return { facts: fields.map((f) => f.name) };
      }
      case 'narrative': {
        if (editedText && editedText !== p.text) {
          const { unsupportedNumbers } = await import('./tasks.js');
          const bad = unsupportedNumbers(editedText, p.facts as Record<string, string | number>);
          return { text: editedText, editedByPerson: true, numbersNotInFacts: bad };
        }
        return { text: p.text, editedByPerson: false };
      }
      default:
        throw forbidden(`No handler for ${s.kind}`);
    }
  }

  async facts(q: Tx, user: string, documentId: string) {
    await this.evidence.get(q, user, documentId);
    return q.query('SELECT id, version, name, value, quote, char_start, char_end, suggestion_id, accepted_by, accepted_at FROM document_fact WHERE document_id = $1 ORDER BY accepted_at', [documentId]);
  }

  /** Pending suggestions older than the expiry age are marked expired. */
  expire(q: Tx) {
    return q.query(`UPDATE ai_suggestion SET status = 'expired' WHERE status = 'pending' AND created_at < now() - interval '${EXPIRY_DAYS} days' RETURNING id`).then((r) => r.length);
  }
}
