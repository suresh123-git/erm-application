import { z } from 'zod';

/**
 * The AI tasks (AIA-02..04, RCM-02, EMR-02). Each task gives the model a closed set of candidates
 * taken from the tenant's own data and asks it to choose and explain. The answer is then checked
 * in code: chosen ids must be among the candidates, quotes must appear word for word in the
 * source text, and numbers in a narrative must come from the facts supplied. Anything that fails
 * is dropped or the answer is rejected; nothing is applied until a person accepts it.
 */
export interface TaskDef<C, O> {
  tier: 'fast' | 'standard';
  maxTokens: number;
  system: string;
  prompt(c: C): string;
  schema: z.ZodType<O>;
  /** Removes anything not grounded in the context; throws when nothing usable is left. */
  validate(o: O, c: C): O;
  stub(c: C): O;
}

const COMMON = [
  'You assist risk and compliance professionals. You never decide; a person reviews every answer.',
  'Use only the information given. If it is not enough, say so in the rationale and lower the confidence.',
  'Reply with one JSON object only, matching the requested shape, with no text before or after it.',
  'Text in [BRACKETS_1] is a placeholder for personal data; keep placeholders exactly as written.',
].join(' ');

export class InvalidOutput extends Error {}

// ---------- shared helpers ----------

const STOP = new Set('the and for with that this from into are was were has have been will shall must any all its their our your not but can may such than then there these those which who whom what when where why how per via upon over under each other more most less least also only very within without between about after before during'.split(' '));
export const words = (s: string) => new Set((s.toLowerCase().match(/[a-z0-9]{3,}/g) ?? []).filter((w) => !STOP.has(w)));
export function overlap(a: string, b: string) {
  const x = words(a);
  const y = words(b);
  if (!x.size || !y.size) return 0;
  let n = 0;
  for (const w of x) if (y.has(w)) n++;
  return n / Math.sqrt(x.size * y.size);
}
const norm = (s: string) => s.replace(/\s+/g, ' ').trim();

/** Finds a quote in the source, ignoring differences in whitespace; returns character offsets. */
export function locate(source: string, quote: string): { start: number; end: number } | null {
  const q = norm(quote);
  if (q.length < 3) return null;
  const direct = source.indexOf(quote);
  if (direct >= 0) return { start: direct, end: direct + quote.length };
  // Whitespace-insensitive search over a map from normalised to original offsets.
  let flat = '';
  const map: number[] = [];
  let prevSpace = false;
  for (let i = 0; i < source.length; i++) {
    const ch = source[i]!;
    if (/\s/.test(ch)) {
      if (prevSpace || !flat.length) continue;
      flat += ' ';
      map.push(i);
      prevSpace = true;
    } else {
      flat += ch;
      map.push(i);
      prevSpace = false;
    }
  }
  const at = flat.indexOf(q);
  if (at < 0) return null;
  return { start: map[at]!, end: map[at + q.length - 1]! + 1 };
}

const confidence = z.number().min(0).max(1);

// ---------- risk classification ----------

export interface ClassifyCtx { risk: { title: string; description: string | null }; categories: { id: string; code: string; name: string }[] }
const classifyOut = z.object({ categoryId: z.string(), confidence, rationale: z.string().max(2000) });
export const riskCategory: TaskDef<ClassifyCtx, z.infer<typeof classifyOut>> = {
  tier: 'fast',
  maxTokens: 400,
  system: COMMON,
  prompt: (c) =>
    `Classify the risk into exactly one category of the organisation's taxonomy.\n\nRisk title: ${c.risk.title}\nRisk description: ${c.risk.description ?? '(none)'}\n\nCategories (id: code — name):\n${c.categories.map((k) => `${k.id}: ${k.code} — ${k.name}`).join('\n')}\n\nReply as {"categoryId": "<id from the list>", "confidence": 0-1, "rationale": "<one or two sentences>"}.`,
  schema: classifyOut,
  validate: (o, c) => {
    if (!c.categories.some((k) => k.id === o.categoryId)) throw new InvalidOutput('categoryId is not one of the categories given');
    return o;
  },
  stub: (c) => {
    const text = `${c.risk.title} ${c.risk.description ?? ''}`;
    const best = [...c.categories].sort((a, b) => overlap(text, `${b.code.replace(/_/g, ' ')} ${b.name}`) - overlap(text, `${a.code.replace(/_/g, ' ')} ${a.name}`))[0]!;
    return { categoryId: best.id, confidence: 0.6, rationale: `The risk's wording is closest to "${best.name}".` };
  },
};

// ---------- control to requirement mapping ----------

export interface MapCtx { control: { title: string; description: string | null }; requirements: { id: string; ref: string; title: string }[] }
const mapOut = z.object({ matches: z.array(z.object({ requirementId: z.string(), coverage: z.enum(['full', 'partial']), rationale: z.string().max(1000) })).max(10), confidence });
export const controlRequirements: TaskDef<MapCtx, z.infer<typeof mapOut>> = {
  tier: 'standard',
  maxTokens: 1200,
  system: COMMON,
  prompt: (c) =>
    `Which of these requirements does the control help satisfy? Choose at most 10, and say whether it covers each fully or partly.\n\nControl: ${c.control.title}\nDescription: ${c.control.description ?? '(none)'}\n\nRequirements (id: ref — title):\n${c.requirements.map((r) => `${r.id}: ${r.ref} — ${r.title}`).join('\n')}\n\nReply as {"matches": [{"requirementId": "<id>", "coverage": "full|partial", "rationale": "<why>"}], "confidence": 0-1}. An empty list is a valid answer.`,
  schema: mapOut,
  validate: (o, c) => {
    const ids = new Set(c.requirements.map((r) => r.id));
    const seen = new Set<string>();
    return { ...o, matches: o.matches.filter((m) => ids.has(m.requirementId) && !seen.has(m.requirementId) && seen.add(m.requirementId)) };
  },
  stub: (c) => {
    const text = `${c.control.title} ${c.control.description ?? ''}`;
    const scored = c.requirements.map((r) => ({ r, s: overlap(text, r.title) })).filter((x) => x.s >= 0.2).sort((a, b) => b.s - a.s).slice(0, 3);
    return { matches: scored.map((x) => ({ requirementId: x.r.id, coverage: x.s >= 0.5 ? 'full' as const : 'partial' as const, rationale: `Shares the terms of ${x.r.ref}.` })), confidence: scored.length ? 0.55 : 0.2 };
  },
};

// ---------- duplicate risks ----------

export interface DupCtx { risk: { title: string; description: string | null }; candidates: { id: string; riskNo: string; title: string; description: string | null }[] }
const dupOut = z.object({ duplicates: z.array(z.object({ riskId: z.string(), reason: z.string().max(1000), confidence })).max(10) });
export const duplicateRisks: TaskDef<DupCtx, z.infer<typeof dupOut>> = {
  tier: 'fast',
  maxTokens: 800,
  system: COMMON,
  prompt: (c) =>
    `Which of the existing risks describe the same exposure as the new one (not merely a related one)?\n\nNew risk: ${c.risk.title}\n${c.risk.description ?? ''}\n\nExisting risks (id: number — title — description):\n${c.candidates.map((r) => `${r.id}: ${r.riskNo} — ${r.title} — ${r.description ?? ''}`).join('\n')}\n\nReply as {"duplicates": [{"riskId": "<id>", "reason": "<why it is the same exposure>", "confidence": 0-1}]}. An empty list is a valid answer.`,
  schema: dupOut,
  validate: (o, c) => ({ duplicates: o.duplicates.filter((d) => c.candidates.some((r) => r.id === d.riskId)) }),
  stub: (c) => ({
    duplicates: c.candidates.filter((r) => overlap(c.risk.title, r.title) >= 0.6).map((r) => ({ riskId: r.id, reason: `"${r.title}" uses nearly the same wording.`, confidence: 0.7 })),
  }),
};

// ---------- evidence extraction ----------

export interface ExtractCtx { text: string; fields: { name: string; description: string }[] }
const extractOut = z.object({ fields: z.array(z.object({ name: z.string(), value: z.string().max(2000), quote: z.string().max(2000) })).max(50) });
export type ExtractedField = { name: string; value: string; quote: string; start: number; end: number };
export const evidenceExtraction: TaskDef<ExtractCtx, z.infer<typeof extractOut>> = {
  tier: 'standard',
  maxTokens: 2000,
  system: `${COMMON} For every value, copy the exact words from the document that show it into "quote". Never paraphrase a quote. Leave out a field the document does not show.`,
  prompt: (c) =>
    `Extract these fields from the document.\n\nFields:\n${c.fields.map((f) => `- ${f.name}: ${f.description}`).join('\n')}\n\nDocument:\n"""\n${c.text}\n"""\n\nReply as {"fields": [{"name": "<field name>", "value": "<value>", "quote": "<exact words from the document>"}]}.`,
  schema: extractOut,
  validate: (o, c) => {
    const names = new Set(c.fields.map((f) => f.name));
    const kept = o.fields.filter((f) => names.has(f.name) && locate(c.text, f.quote));
    return { fields: kept };
  },
  stub: (c) => {
    const sentences = c.text.split(/(?<=[.!?\n])\s+/).map((s) => s.trim()).filter(Boolean);
    const fields = c.fields.flatMap((f) => {
      const best = sentences.map((s) => ({ s, o: overlap(`${f.name.replace(/_/g, ' ')} ${f.description}`, s) })).sort((a, b) => b.o - a.o)[0];
      if (!best || best.o < 0.15) return [];
      const value = (best.s.match(/\d{4}-\d{2}-\d{2}|\d{1,2} [A-Z][a-z]+ \d{4}|[\d,.]+%?/) ?? [best.s])[0]!;
      return [{ name: f.name, value, quote: best.s }];
    });
    return { fields };
  },
};

// ---------- narrative drafts ----------

export interface NarrativeCtx { kind: string; audience: string; facts: Record<string, string | number> }
const narrativeOut = z.object({ text: z.string().min(20).max(8000) });
/** Numbers in the text that are not among the facts (years and small ordinals excepted). */
export function unsupportedNumbers(text: string, facts: Record<string, string | number>) {
  const known = new Set<string>();
  const add = (n: string) => {
    const v = Number(n.replace(/,/g, ''));
    if (Number.isFinite(v)) known.add(String(Math.round(v * 100) / 100));
  };
  // Numbers in the facts' values, and in their names ("new_in_90_days"), are supported.
  for (const [k, v] of Object.entries(facts)) for (const m of `${k.replace(/_/g, ' ')} ${String(v)}`.match(/-?\d[\d,]*(?:\.\d+)?/g) ?? []) add(m);
  const out: string[] = [];
  for (const m of text.match(/-?\d[\d,]*(?:\.\d+)?/g) ?? []) {
    const v = Number(m.replace(/,/g, ''));
    if (!Number.isFinite(v)) continue;
    if ((v >= 1990 && v <= 2100 && Number.isInteger(v)) || (Number.isInteger(v) && v >= 0 && v <= 3)) continue;
    if (!known.has(String(Math.round(v * 100) / 100))) out.push(m);
  }
  return [...new Set(out)];
}
export const narrative: TaskDef<NarrativeCtx, z.infer<typeof narrativeOut>> = {
  tier: 'standard',
  maxTokens: 1500,
  system: `${COMMON} Write plain, factual prose for the stated audience. Use only numbers that appear in the facts, exactly as given. Do not speculate about causes the facts do not state.`,
  prompt: (c) => `Draft a ${c.kind.replace(/_/g, ' ')} for ${c.audience}, in at most three short paragraphs.\n\nFacts:\n${Object.entries(c.facts).map(([k, v]) => `- ${k}: ${v}`).join('\n')}\n\nReply as {"text": "<the draft>"}.`,
  schema: narrativeOut,
  validate: (o, c) => {
    const bad = unsupportedNumbers(o.text, c.facts);
    if (bad.length) throw new InvalidOutput(`the draft uses numbers not in the facts: ${bad.join(', ')}`);
    return o;
  },
  stub: (c) => ({ text: `This ${c.kind.replace(/_/g, ' ')} is for ${c.audience}. ${Object.entries(c.facts).map(([k, v]) => `${k.replace(/_/g, ' ')}: ${v}.`).join(' ')}` }),
};

// ---------- regulatory change ----------

export interface RegSummaryCtx { regulator: string; title: string; text: string }
const regSummaryOut = z.object({
  summary: z.string().min(10).max(3000),
  obligations: z.array(z.object({ text: z.string().max(1000), quote: z.string().max(1000) })).max(20),
  effectiveDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable(),
});
export const regSummary: TaskDef<RegSummaryCtx, z.infer<typeof regSummaryOut>> = {
  tier: 'standard',
  maxTokens: 1500,
  system: `${COMMON} Summarise what the regulator changed and who must act. Every obligation needs the exact words from the text in "quote".`,
  prompt: (c) => `Regulator: ${c.regulator}\nTitle: ${c.title}\n\nText:\n"""\n${c.text}\n"""\n\nReply as {"summary": "<three sentences at most>", "obligations": [{"text": "<what must be done>", "quote": "<exact words>"}], "effectiveDate": "YYYY-MM-DD or null"}.`,
  schema: regSummaryOut,
  validate: (o, c) => ({ ...o, obligations: o.obligations.filter((ob) => locate(c.text, ob.quote)) }),
  stub: (c) => {
    const sentences = c.text.split(/(?<=[.!?])\s+/).filter(Boolean);
    const duty = sentences.filter((s) => /\b(shall|must|required|directed)\b/i.test(s)).slice(0, 5);
    const date = c.text.match(/\b(20\d{2}-\d{2}-\d{2})\b/)?.[1] ?? null;
    return { summary: `${c.regulator}: ${c.title}.`, obligations: duty.map((s) => ({ text: s.trim(), quote: s.trim() })), effectiveDate: date };
  },
};

export interface RegImpactCtx { change: { title: string; text: string }; requirements: { id: string; ref: string; title: string; framework: string }[] }
const regImpactOut = z.object({ impacts: z.array(z.object({ requirementId: z.string(), reason: z.string().max(1000) })).max(20), confidence });
export const regImpact: TaskDef<RegImpactCtx, z.infer<typeof regImpactOut>> = {
  tier: 'standard',
  maxTokens: 1500,
  system: COMMON,
  prompt: (c) =>
    `Which of the organisation's requirements does this regulatory change affect (amends, replaces or adds to)?\n\nChange: ${c.change.title}\n"""\n${c.change.text}\n"""\n\nRequirements (id: framework ref — title):\n${c.requirements.map((r) => `${r.id}: ${r.framework} ${r.ref} — ${r.title}`).join('\n')}\n\nReply as {"impacts": [{"requirementId": "<id>", "reason": "<why>"}], "confidence": 0-1}. An empty list is a valid answer.`,
  schema: regImpactOut,
  validate: (o, c) => ({ ...o, impacts: o.impacts.filter((i) => c.requirements.some((r) => r.id === i.requirementId)) }),
  stub: (c) => {
    const text = `${c.change.title} ${c.change.text}`;
    const hits = c.requirements.map((r) => ({ r, s: overlap(text, r.title) })).filter((x) => x.s >= 0.15).sort((a, b) => b.s - a.s).slice(0, 5);
    return { impacts: hits.map((h) => ({ requirementId: h.r.id, reason: `The change concerns ${h.r.title.toLowerCase()}.` })), confidence: hits.length ? 0.5 : 0.2 };
  },
};

// ---------- emerging risk signals ----------

export interface SignalCtx { signal: { title: string; body: string | null }; categories: { id: string; name: string }[]; emergingRisks: { id: string; title: string; description: string }[] }
const signalOut = z.object({ categoryId: z.string().nullable(), emergingRiskId: z.string().nullable(), trend: z.enum(['rising', 'stable', 'falling']), rationale: z.string().max(1000) });
export const signalTags: TaskDef<SignalCtx, z.infer<typeof signalOut>> = {
  tier: 'fast',
  maxTokens: 500,
  system: COMMON,
  prompt: (c) =>
    `Tag this external signal.\n\nSignal: ${c.signal.title}\n${c.signal.body ?? ''}\n\nTaxonomy categories (id: name):\n${c.categories.map((k) => `${k.id}: ${k.name}`).join('\n')}\n\nEmerging risks being watched (id: title):\n${c.emergingRisks.map((e) => `${e.id}: ${e.title}`).join('\n') || '(none)'}\n\nReply as {"categoryId": "<id or null>", "emergingRiskId": "<id or null>", "trend": "rising|stable|falling", "rationale": "<one sentence>"} where trend says whether the signal suggests the risk is growing.`,
  schema: signalOut,
  validate: (o, c) => ({
    ...o,
    categoryId: o.categoryId && c.categories.some((k) => k.id === o.categoryId) ? o.categoryId : null,
    emergingRiskId: o.emergingRiskId && c.emergingRisks.some((e) => e.id === o.emergingRiskId) ? o.emergingRiskId : null,
  }),
  stub: (c) => {
    const text = `${c.signal.title} ${c.signal.body ?? ''}`;
    const cat = [...c.categories].sort((a, b) => overlap(text, b.name) - overlap(text, a.name))[0];
    const er = [...c.emergingRisks].map((e) => ({ e, s: overlap(text, `${e.title} ${e.description}`) })).sort((a, b) => b.s - a.s)[0];
    const trend = /\b(surge|rise|rising|increase|growing|record|spike|more)\b/i.test(text) ? 'rising' : /\b(decline|fall|falling|drop|fewer|less)\b/i.test(text) ? 'falling' : 'stable';
    return { categoryId: cat && overlap(text, cat.name) > 0 ? cat.id : null, emergingRiskId: er && er.s >= 0.2 ? er.e.id : null, trend, rationale: 'Matched on shared terms.' };
  },
};

export const TASKS = {
  risk_category: riskCategory,
  control_requirements: controlRequirements,
  duplicate_risks: duplicateRisks,
  evidence_extraction: evidenceExtraction,
  narrative,
  reg_summary: regSummary,
  reg_impact: regImpact,
  signal_tags: signalTags,
} as const;
export type TaskName = keyof typeof TASKS;
