import fixtures from './fixtures.json';
import type { QueryDef, QueryResult, Trend } from '../api/models';
import { evaluate } from './analytics-eval';

/**
 * Preview mode: the real app running against sample data captured from a sandbox tenant.
 * Reads come from the captured answers; changes are kept in memory for this tab only.
 * Built only with `vite build --mode demo`; the production build never includes this file.
 */
export type Persona = 'admin' | 'riskManager' | 'riskOwner' | 'cro' | 'compliance' | 'tester' | 'tprm' | 'bcm' | 'security' | 'cae' | 'policyMgr' | 'projectMgr' | 'esgMgr' | 'employee' | 'operator';
export const PERSONAS: { id: Persona; label: string }[] = [
  { id: 'riskManager', label: 'Arjun Menon, risk manager' },
  { id: 'riskOwner', label: 'Sanjay Pillai, risk owner (IT)' },
  { id: 'cro', label: 'Meera Iyer, CRO' },
  { id: 'compliance', label: 'Fatima Khan, compliance officer' },
  { id: 'tester', label: 'Divya Nair, control tester' },
  { id: 'tprm', label: 'Priya Shah, third-party risk manager' },
  { id: 'bcm', label: 'Kavya Rao, continuity manager' },
  { id: 'security', label: 'Aditya Bose, security analyst' },
  { id: 'cae', label: 'Lakshmi Narayan, chief audit executive' },
  { id: 'policyMgr', label: 'Ananya Iyer, policy manager' },
  { id: 'projectMgr', label: 'Karan Malhotra, project manager' },
  { id: 'esgMgr', label: 'Shreya Kulkarni, ESG manager' },
  { id: 'operator', label: 'Priya Natarajan, platform operator (operations console)' },
  { id: 'employee', label: 'Ravi Kumar, employee' },
  { id: 'admin', label: 'Sandbox admin, tenant administrator' },
];

let persona: Persona = 'riskManager';
export const currentPersona = () => persona;

type Json = unknown;
const clone = <T,>(v: T): T => JSON.parse(JSON.stringify(v)) as T;
const json = (body: Json, status = 200) => new Response(body === null ? '' : JSON.stringify(body), { status, headers: { 'content-type': 'application/json', etag: '"1"' } });
const problem = (status: number, code: string, detail: string) => new Response(JSON.stringify({ code, detail }), { status, headers: { 'content-type': 'application/problem+json' } });
const newId = () => crypto.randomUUID();

let realFetch: typeof window.fetch | null = null;

/** Puts the chosen person's sample data behind fetch. Called again to switch person. */
export function installPreviewApi(who: Persona = persona) {
  persona = who;
  const data = clone((fixtures.personas as Record<string, Record<string, Json>>)[persona]!);
  const admin = (fixtures.personas as Record<string, Record<string, Json>>).admin!;
  const people = fixtures.people as { id: string; name: string; email: string; status: string }[];

  realFetch ??= window.fetch.bind(window);
  const passThrough = realFetch;
  window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    const req = input instanceof Request ? input : new Request(String(input), init);
    const url = new URL(req.url, window.location.href);
    if (!url.pathname.startsWith('/v1/')) return passThrough(input, init);
    await new Promise((r) => setTimeout(r, 120)); // a little latency, so loading states are visible
    const path = url.pathname;
    const method = req.method;
    const body = method === 'GET' || method === 'DELETE' ? null : await req.clone().json().catch(() => ({}));

    // ---- special cases
    if (path === '/v1/people') {
      const q = url.searchParams.get('q')?.toLowerCase();
      const ids = url.searchParams.get('ids')?.split(',');
      return json(ids ? people.filter((p) => ids.includes(p.id)) : people.filter((p) => p.status === 'active' && (p.name.toLowerCase().includes(q ?? '') || p.email.includes(q ?? ''))).slice(0, 20));
    }
    if (path === '/v1/risks' && method === 'GET') {
      const sp = url.searchParams;
      const q = sp.get('q')?.toLowerCase() ?? '';
      type Row = { title: string; riskNo: string; status: string; residualBand?: string | null; residualScore?: string | null; ownerId: string; categoryId: string; orgUnitId: string; updatedAt: string };
      const all = ((data['/v1/risks'] ?? admin['/v1/risks']) as { items: Row[] }).items;
      const eq = (k: keyof Row, p: string) => (r: Row) => !sp.get(p) || r[k] === sp.get(p);
      const sort = sp.get('sort') ?? 'updatedAt';
      const dir = sp.get('order') === 'asc' ? 1 : -1;
      const key = (r: Row) => (sort === 'residualScore' ? Number(r.residualScore ?? -1) : String(r[sort as keyof Row] ?? ''));
      const items = all
        .filter((r) => (r.title.toLowerCase().includes(q) || r.riskNo.toLowerCase().includes(q)) && eq('status', 'status')(r) && eq('ownerId', 'ownerId')(r) && eq('categoryId', 'categoryId')(r) && eq('orgUnitId', 'orgUnitId')(r) && (!sp.get('band') || r.residualBand === sp.get('band')))
        .sort((a, b) => (key(a) > key(b) ? dir : key(a) < key(b) ? -dir : 0));
      return json({ items, nextCursor: null });
    }
    // ---- risk area changes that touch more than one record
    // The operator persona has no tenant user.
    const me = (data['/v1/me'] as { user: { id: string } } | undefined)?.user.id ?? '';
    const now = new Date().toISOString();
    const at = (p: string) => (data[p] ?? (data[p] = clone(admin[p]))) as Record<string, unknown> | undefined;
    if (method === 'POST' && /^\/v1\/risks\/[^/]+\/assessments$/.test(path)) {
      const id = newId();
      const riskId = path.split('/')[3]!;
      const a = { id, riskId, profileId: (data['/v1/scoring-profiles/active'] as { id: string }).id, kind: (body as { kind: string }).kind, campaignId: null, status: 'draft', assessorId: me, computedScore: null, computedBand: null, overrideBand: null, overrideReason: null, finalScore: null, finalBand: null, exposure: null, currency: null, comment: null, dueDate: null, submittedAt: null, decidedAt: null, version: 1, scores: [] };
      data[`/v1/assessments/${id}`] = a;
      data[`/v1/scoring-profiles/${a.profileId}`] ??= data['/v1/scoring-profiles/active'];
      ((data[path] ??= []) as unknown[]).unshift(a);
      ((data['/v1/assessments/mine'] ??= []) as unknown[]).push(a);
      return json(a, 201);
    }
    if (method === 'POST' && path.endsWith('/submit')) {
      const rec = at(path.replace(/\/submit$/, ''));
      if (rec) Object.assign(rec, { status: 'in_review', submittedAt: now });
      const agg = data[`${path.replace(/\/submit$/, '')}/aggregate`] as { risk: Record<string, unknown> } | undefined;
      if (agg) agg.risk.status = 'in_review';
      return json({ ok: true });
    }
    if (method === 'POST' && /\/v1\/assessment-campaigns\/[^/]+\/launch$/.test(path)) {
      const c = at(path.replace(/\/launch$/, ''));
      if (c) Object.assign(c, { status: 'launched', launchedAt: now, progress: [{ status: 'draft', count: 5, overdue: 0 }] });
      return json({ launched: 5 });
    }
    if (method === 'POST' && /^\/v1\/indicators\/[^/]+\/values$/.test(path)) {
      const id = path.split('/')[3]!;
      const ind = (data['/v1/indicators'] as { id: string; direction: string; amber: string; red: string; lastValue: unknown; lastStatus: unknown; lastPeriod: unknown }[]).find((i) => i.id === id)!;
      const v = (body as { value: number; periodEnd: string });
      const worse = (x: number, t: number) => (ind.direction === 'higher_is_worse' ? x >= t : x <= t);
      const status = worse(v.value, Number(ind.red)) ? 'red' : worse(v.value, Number(ind.amber)) ? 'amber' : 'green';
      Object.assign(ind, { lastValue: String(v.value), lastStatus: status, lastPeriod: v.periodEnd });
      ((data[path] ??= []) as unknown[]).push({ periodEnd: v.periodEnd, value: String(v.value), status, source: 'manual', capturedAt: now });
      return json({ indicatorId: id, status, value: v.value, periodEnd: v.periodEnd });
    }
    if (path === '/v1/risks/bulk-update') {
      const { ids, changes } = body as { ids: string[]; changes: Record<string, string> };
      for (const r of ((data['/v1/risks'] ?? admin['/v1/risks']) as { items: { id: string }[] }).items) if (ids.includes(r.id)) Object.assign(r, changes);
      return json({ updated: ids, failed: [] });
    }
    if (method === 'POST' && /^\/v1\/appetite\/[^/]+\/approve$/.test(path)) {
      const row = (data['/v1/appetite'] as { id: string; status: string }[]).find((a) => a.id === path.split('/')[3]);
      if (row) row.status = 'approved';
      return json(row ?? null);
    }
    if (method === 'POST' && /^\/v1\/risks\/[^/]+\/(treatment|retire|action-plans)$/.test(path)) {
      const base = path.replace(/\/[^/]+$/, '');
      const agg = data[`${base}/aggregate`] as { risk: Record<string, unknown>; treatment: unknown; actions: unknown[] } | undefined;
      if (path.endsWith('/treatment') && agg) agg.treatment = { id: newId(), ...(body as object), status: 'in_review', proposedBy: me, proposedAt: now };
      if (path.endsWith('/retire') && agg) agg.risk.status = 'retired';
      if (path.endsWith('/action-plans')) {
        const a = { id: newId(), actionNo: 'A-000099', parentType: 'RISK', parentId: base.split('/')[3], orgUnitId: agg?.risk.orgUnitId, status: 'open', pctDone: 0, version: 1, overdue: false, ...(body as object) };
        agg?.actions.push(a);
        ((data['/v1/action-plans'] ??= []) as unknown[]).push(a);
        return json(a, 201);
      }
      return json({ ok: true });
    }
    if (path === '/v1/controls' && method === 'GET') {
      const sp = url.searchParams;
      const q = sp.get('q')?.toLowerCase() ?? '';
      type C = { title: string; controlNo: string; status: string; keyControl: boolean; ownerId: string };
      const all = (data['/v1/controls'] ?? admin['/v1/controls']) as C[];
      return json(all.filter((c) => (c.title.toLowerCase().includes(q) || c.controlNo.toLowerCase() === q) && (!sp.get('status') || c.status === sp.get('status')) && (!sp.get('key') || String(c.keyControl) === sp.get('key')) && (!sp.get('ownerId') || c.ownerId === sp.get('ownerId'))));
    }
    if (method === 'GET' && `${path}${url.search}` in data) return json(data[`${path}${url.search}`]);
    // Vendors, continuity and cyber lists: filter the captured records the way the API does.
    if (method === 'GET' && ['/v1/vendors', '/v1/vendor-assessments', '/v1/processes', '/v1/assets', '/v1/security-findings'].includes(path) && Array.isArray(data[path])) {
      const sp = url.searchParams;
      const is = (k: string, v: unknown) => !sp.get(k) || sp.get(k) === v;
      const text = (sp.get('search') ?? '').toLowerCase();
      const today = new Date().toISOString().slice(0, 10);
      type Row = Record<string, string | null>;
      const keep: Record<string, (r: Row) => boolean> = {
        '/v1/vendors': (r) => is('tier', r.effectiveTier) && is('status', r.status) && (!text || r.name!.toLowerCase().includes(text) || r.vendorNo!.toLowerCase() === text),
        '/v1/vendor-assessments': (r) => is('status', r.status) && (sp.get('overdue') !== 'true' || (r.dueDate! < today && (r.status === 'draft' || r.status === 'sent'))),
        '/v1/processes': (r) => is('criticality', r.criticality) && is('status', r.status),
        '/v1/assets': (r) => is('kind', r.kind) && is('criticality', r.criticality) && is('status', r.status) && (!text || r.name!.toLowerCase().includes(text) || r.assetNo!.toLowerCase() === text),
        '/v1/security-findings': (r) => r.status === (sp.get('status') ?? 'open') && is('severity', r.severity) && is('assetId', r.assetId) && (sp.get('overdue') !== 'true' || (!!r.dueAt && r.dueAt < new Date().toISOString())),
      };
      return json((data[path] as Row[]).filter(keep[path]!));
    }
    // Engagements, policies and campaign answers: filter the captured records the way the API does.
    if (method === 'GET' && (path === '/v1/audit-engagements' || path === '/v1/policies') && Array.isArray(data[path])) {
      const sp = url.searchParams;
      const text = (sp.get('search') ?? '').toLowerCase();
      type Row = Record<string, string | null>;
      const rows = data[path] as Row[];
      return json(
        path === '/v1/audit-engagements'
          ? rows.filter((r) => (!sp.get('status') || r.status === sp.get('status')) && (!sp.get('entityId') || r.entityId === sp.get('entityId')))
          : rows.filter((r) => (!sp.get('category') || r.category === sp.get('category')) && (!sp.get('status') || r.status === sp.get('status')) && (!text || r.title!.toLowerCase().includes(text))),
      );
    }
    if (method === 'GET' && /^\/v1\/attestation-campaigns\/[^/]+\/responses$/.test(path) && Array.isArray(data[path])) {
      const status = url.searchParams.get('status');
      return json((data[path] as { status: string }[]).filter((r) => !status || r.status === status));
    }
    if (path.startsWith('/v1/vendor-portal/')) return problem(409, 'preview', 'The vendor portal is switched off in the preview. Vendors answer it from their own invitation link.');
    if (method === 'GET' && path === '/v1/vendors/outsourcing-register.xlsx') return problem(409, 'preview', 'Downloads are switched off in the preview.');
    // Heat map: both score types, and the risks behind each cell.
    if (method === 'GET' && path === '/v1/reports/heatmap') {
      const inherent = url.searchParams.get('scoreType') === 'inherent';
      return json(data[inherent ? '/v1/reports/heatmap?scoreType=inherent' : '/v1/reports/heatmap'] ?? null);
    }
    if (method === 'GET' && path === '/v1/reports/heatmap/cell') {
      const sp = url.searchParams;
      return json(data[`/v1/reports/heatmap/cell/${sp.get('scoreType') ?? 'residual'}/${sp.get('likelihood')}-${sp.get('impact')}`] ?? []);
    }
    if (method === 'GET' && (/^\/v1\/board-packs\/[^/]+\/pdf$/.test(path) || path.startsWith('/v1/reports/exports/'))) return problem(409, 'preview', 'Downloads are switched off in the preview.');
    if (method === 'POST' && (path === '/v1/imports/json' || path === '/v1/imports/csv' || /^\/v1\/imports\/[^/]+\/load$/.test(path))) return problem(409, 'preview', 'Importing is switched off in the preview. Your file stayed on your device.');
    if (method === 'GET' && path === '/v1/control-tests') {
      const sp = url.searchParams;
      return json(((data['/v1/control-tests'] ?? []) as { status: string; period: string; controlId: string }[]).filter((x) => (!sp.get('status') || x.status === sp.get('status')) && (!sp.get('period') || x.period === sp.get('period')) && (!sp.get('controlId') || x.controlId === sp.get('controlId'))));
    }
    if (method === 'GET' && path === '/v1/documents') return json([]);
    // ---- the operator console (F11): filters on the captured trail and job history; changes switched off
    if (method === 'GET' && path === '/v1/platform/audit' && Array.isArray(data[path])) {
      const sp = url.searchParams;
      const rows = (data[path] as { targetId: string | null; actorId: string | null }[]).filter((a) => (!sp.get('targetId') || a.targetId === sp.get('targetId')) && (!sp.get('actorId') || a.actorId === sp.get('actorId')));
      return json(rows.slice(0, Number(sp.get('limit')) || 200));
    }
    if (method === 'GET' && path === '/v1/platform/jobs' && Array.isArray(data[path])) {
      const name = url.searchParams.get('name');
      return json((data[path] as { name: string }[]).filter((j) => !name || j.name === name));
    }
    if (method !== 'GET' && path.startsWith('/v1/platform/')) return problem(409, 'preview', 'The preview makes no platform changes. The real console records each one in the audit trail.');
    // ---- projects, ESG, customer keys and sandbox promotions (F10a)
    if (method === 'GET' && ['/v1/projects', '/v1/project-risks', '/v1/project-escalations', '/v1/config/promotions'].includes(path) && Array.isArray(data[path])) {
      const sp = url.searchParams;
      const is = (k: string, v: unknown) => !sp.get(k) || sp.get(k) === v;
      type Row = Record<string, unknown>;
      const keep: Record<string, (r: Row) => boolean> = {
        '/v1/projects': (r) => is('status', r.status) && is('programId', r.programId),
        '/v1/project-risks': (r) => is('enterpriseRiskId', r.enterpriseRiskId) && (!sp.get('minScore') || Number(r.score) >= Number(sp.get('minScore'))),
        '/v1/project-escalations': (r) => is('status', r.status),
        '/v1/config/promotions': (r) => is('status', r.status),
      };
      return json((data[path] as Row[]).filter(keep[path]!));
    }
    if (method === 'GET' && path === '/v1/esg/values') {
      const sp = url.searchParams;
      const rows = (data[`esgvalues:${sp.get('periodId')}`] ?? []) as { status: string; metricCode?: string }[];
      return json(rows.filter((r) => (!sp.get('status') || r.status === sp.get('status')) && (!sp.get('metricCode') || r.metricCode === sp.get('metricCode'))));
    }
    if (method === 'GET' && path === '/v1/esg/reports/summary' && url.searchParams.get('format') === 'csv') return problem(409, 'preview', 'Downloads are switched off in the preview.');
    if (method === 'GET' && (path === '/v1/esg/reports/summary' || path === '/v1/esg/reports/brsr-core')) {
      const k = `${path}?periodId=${url.searchParams.get('periodId')}`;
      if (k in data) return json(data[k]);
    }
    if (method !== 'GET' && ['/v1/programs', '/v1/projects', '/v1/project-risks', '/v1/project-escalations', '/v1/esg/', '/v1/encryption/keys', '/v1/config/promotions'].some((x) => path.startsWith(x)))
      return problem(409, 'preview', 'The preview keeps no changes to projects, ESG figures, encryption keys or promotions. Open the sandbox to try them.');
    if (method !== 'GET' && /^\/v1\/risks\/[^/]+\/climate$/.test(path)) return problem(409, 'preview', 'The preview keeps no changes to climate attributes.');
    // ---- AI assistance, regulatory change, emerging risk, AI governance (F9)
    if (method === 'GET' && ['/v1/ai/suggestions', '/v1/reg-changes', '/v1/ai/calls'].includes(path) && Array.isArray(data[path])) {
      const sp = url.searchParams;
      const is = (k: string, v: unknown) => !sp.get(k) || sp.get(k) === v;
      type Row = Record<string, unknown>;
      const keep: Record<string, (r: Row) => boolean> = {
        '/v1/ai/suggestions': (r) => is('status', r.status) && is('kind', r.kind) && is('targetType', r.targetType) && is('targetId', r.targetId),
        '/v1/reg-changes': (r) => is('status', r.status) && is('regulator', r.regulator),
        '/v1/ai/calls': (r) => is('task', r.task) && is('status', r.status) && is('purposeId', r.purposeId),
      };
      return json((data[path] as Row[]).filter(keep[path]!));
    }
    if (method !== 'GET' && (path.startsWith('/v1/ai/') || path.startsWith('/v1/reg-') || path.startsWith('/v1/emerging-risks') || path.startsWith('/v1/signals') || path.startsWith('/v1/ai-systems') || path.startsWith('/v1/ai-assessments')))
      return problem(409, 'preview', 'The preview has no AI model and keeps no changes here: accepting suggestions, asking for new ones and changes to regulatory items, emerging risks and AI systems are switched off.');
    // ---- quantification, risk graph and analytics (F8)
    if (method === 'POST' && path === '/v1/analytics/query') {
      const def = body as QueryDef;
      const src = data[`rows:${def.dataset}`] as QueryResult | undefined;
      return src ? json(evaluate(def, src)) : problem(404, 'preview', 'This dataset is not in the preview data.');
    }
    if (method === 'POST' && path === '/v1/analytics/trends') {
      const b = body as { dataset: string; measure: { fn: string }; groupBy?: string; from: string; to: string };
      const tr = data[`trend:${b.dataset}:${b.groupBy ?? ''}`] as Trend | undefined;
      if (!tr || b.measure.fn !== 'count') return problem(409, 'preview', 'The preview has counts only. Sums and averages need the live reporting store.');
      const keep = (p: string) => p >= b.from && p <= b.to;
      return json({ ...tr, periods: tr.periods.filter(keep), series: tr.series.map((x) => ({ ...x, points: x.points.filter((pt) => keep(pt.period)) })) });
    }
    if (method === 'POST' && /^\/v1\/analytics\/reports\/[^/]+\/run$/.test(path)) {
      const r = data[`run:${path.split('/')[4]}`];
      return r ? json(r) : problem(404, 'preview', 'This report is not in the preview data.');
    }
    if (method === 'POST' && /^\/v1\/quant\/scenarios\/[^/]+\/backtest$/.test(path)) {
      const b = body as { fromYear: number; toYear: number; confidence: number };
      const r = data[`backtest:${path.split('/')[4]}:${b.fromYear}-${b.toYear}-${b.confidence}`];
      return r ? json(r) : problem(409, 'preview', `The preview has this check for ${new Date().getFullYear() - 4} to ${new Date().getFullYear()} at 95% only.`);
    }
    if (method === 'POST' && /^\/v1\/quant\/runs\/[^/]+\/reproduce$/.test(path)) return problem(409, 'preview', 'Replaying a run needs the live simulation engine, which the preview does not have.');
    if (method !== 'GET' && (path.startsWith('/v1/quant/') || path.startsWith('/v1/risk-relations') || path.startsWith('/v1/bowtie-items') || /^\/v1\/risks\/[^/]+\/bowtie/.test(path)))
      return problem(409, 'preview', 'Simulations and changes to loss estimates, risk links and bow-ties are switched off in the preview.');
    if (method !== 'GET' && path.startsWith('/v1/analytics/')) return problem(409, 'preview', 'Saving reports, refreshing data and taking snapshots are switched off in the preview.');
    if (method === 'GET' && path === '/v1/compliance/coverage') return problem(404, 'preview', 'Coverage for this unit is not in the preview data. Choose your own unit or the organisation.');
    if (path === '/v1/documents' || path.endsWith('/versions')) return problem(409, 'preview', 'Uploads are switched off in the preview.');
    if (path === '/v1/scoring-profiles/preview') {
      const r = (body as { ratings: Record<string, number>; definition: { bands: { code: string; label: string; min: number; max: number }[]; scoredDimensions: string[] } });
      const score = r.definition.scoredDimensions.reduce((a, k) => a * (r.ratings[k] ?? 1), 1);
      const band = r.definition.bands.find((b) => score >= b.min && score <= b.max) ?? r.definition.bands.at(-1)!;
      return json({ score, band });
    }
    if (path === '/v1/audit/verify') return json({ ok: true, checked: 181, headSeq: '181', headHash: 'c7f3e1a94b2d6085f1e7a3c9d2b4e6f8a0c1e3f5a7b9d1e3f5a7c9e1b3d5f7a9' });
    if (path === '/v1/audit/anchors/verify') return json({ ok: true, checked: 0, results: [] });
    if (path.startsWith('/v1/approvals/') && path.endsWith('/decision')) {
      const step = path.split('/')[3];
      const inbox = data['/v1/inbox'] as { approvals: { stepId: string }[] };
      inbox.approvals = inbox.approvals.filter((a) => a.stepId !== step);
      return json({ ok: true });
    }
    if (path.endsWith('/read') || path.endsWith('/read-all')) {
      const n = data['/v1/notifications'] as { items: { id: string; readAt: string | null }[] };
      for (const item of n.items) if (path.endsWith('/read-all') || path.includes(item.id)) item.readAt = new Date().toISOString();
      return json(null, 204);
    }
    if (path.endsWith('/handover')) {
      const id = path.split('/')[3]!;
      const work = admin[`/v1/users/${id}/work`] as { user: { name: string }; total: number };
      const to = people.find((p) => p.id === (body as { toUserId: string }).toUserId);
      return json({ dryRun: (body as { dryRun: boolean }).dryRun, from: { id, name: work.user.name }, to: { id: to?.id, name: to?.name }, moved: work.total, skipped: [], items: [] });
    }
    if (path.endsWith('/erase')) return problem(409, 'preview', 'Erasure is switched off in the preview.');
    if (path === '/v1/tenant/exports' && method === 'POST') return problem(409, 'preview', 'Exports are switched off in the preview.');
    if (path === '/v1/config/transport/exports') return json({ format: 'erm-config-bundle', version: 1, note: 'Preview bundle: sample only.' });

    // ---- generic reads
    if (method === 'GET') {
      const shared = (fixtures as { shared?: Record<string, Json> }).shared ?? {};
      if (!(path in data) && path in shared) return json(shared[path]);
      if (path in data) {
        const v = data[path] as { __status?: number } | null;
        if (v && typeof v === 'object' && '__status' in v) return problem(v.__status!, 'forbidden', 'This preview person may not open this.');
        return json(v);
      }
      if (path in admin && (data['/v1/me/permissions'] as unknown[]).length > 30) return json(admin[path]);
      return problem(404, 'not_found', 'Not in the preview data');
    }

    // ---- generic changes, kept in memory: POST adds to a list, PATCH/PUT merges, DELETE removes
    const parent = path.replace(/\/[^/]+$/, '');
    const id = path.split('/').pop()!;
    const listAt = (p: string) => {
      const v = data[p] ?? admin[p];
      if (!(p in data) && v !== undefined) data[p] = clone(v);
      const x = data[p] as Json;
      return Array.isArray(x) ? (x as Record<string, unknown>[]) : x && typeof x === 'object' && Array.isArray((x as { items?: unknown }).items) ? ((x as { items: Record<string, unknown>[] }).items) : null;
    };
    if (method === 'POST') {
      const list = listAt(path);
      const item = { id: newId(), version: 1, active: true, isSystem: false, permissions: [], createdAt: new Date().toISOString(), ...(body as object) };
      if (list) list.push(item);
      return json(item, 201);
    }
    if (method === 'PATCH' || method === 'PUT') {
      const list = listAt(parent);
      const row = list?.find((r) => r.id === id);
      if (row) Object.assign(row, body, { version: Number(row.version ?? 1) + 1 });
      else if (path in data && data[path] && typeof data[path] === 'object') Object.assign(data[path] as object, body);
      else data[path] = body;
      return json(row ?? data[path] ?? body);
    }
    if (method === 'DELETE') {
      const list = listAt(parent);
      if (list) list.splice(list.findIndex((r) => r.id === id), 1);
      return json(null, 204);
    }
    return problem(405, 'preview', 'Not available in the preview');
  };
}
