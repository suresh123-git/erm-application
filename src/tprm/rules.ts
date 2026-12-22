import { z } from 'zod';

export const TIERS = ['low', 'medium', 'high', 'critical'] as const;
export type Tier = (typeof TIERS)[number];
const rank = (t: Tier) => TIERS.indexOf(t);
const clamp = (i: number): Tier => TIERS[Math.max(0, Math.min(TIERS.length - 1, i))]!;

export interface ServiceFacts {
  dataAccess: 'none' | 'internal' | 'confidential' | 'personal' | 'sensitive_personal';
  materialOutsourcing: boolean;
  itService: boolean;
  cloud: boolean;
  dataLocation: string;
  substitutability: 'easy' | 'moderate' | 'hard';
  customerFacing: boolean;
}

/**
 * Inherent tier of a vendor from what it does for us (TPR-01). Points add up across the vendor's
 * active services, taking each factor's worst case, so tiering is explainable line by line.
 */
export function tierVendor(services: ServiceFacts[], opts: { annualSpend?: number | null; supportsCriticalProcess: boolean }) {
  const basis: { factor: string; points: number }[] = [];
  const add = (factor: string, points: number) => points > 0 && basis.push({ factor, points });
  const any = (f: (s: ServiceFacts) => boolean) => services.some(f);
  if (any((s) => s.materialOutsourcing)) add('Material outsourcing', 3);
  const data = services.map((s) => s.dataAccess);
  if (data.includes('sensitive_personal')) add('Sensitive personal data', 3);
  else if (data.includes('personal')) add('Personal data', 2);
  else if (data.includes('confidential')) add('Confidential data', 1);
  if (any((s) => s.dataAccess !== 'none' && s.dataLocation !== 'IN')) add('Data held outside India', 1);
  if (any((s) => s.itService && s.cloud)) add('Cloud IT service', 1);
  if (any((s) => s.customerFacing)) add('Customer-facing service', 1);
  if (any((s) => s.substitutability === 'hard')) add('Hard to replace', 2);
  else if (any((s) => s.substitutability === 'moderate')) add('Moderately hard to replace', 1);
  if (opts.supportsCriticalProcess) add('Supports a critical business process', 2);
  if ((opts.annualSpend ?? 0) >= 1e7) add('Annual spend of INR 1 crore or more', 1);
  const points = basis.reduce((a, b) => a + b.points, 0);
  let tier: Tier = points >= 7 ? 'critical' : points >= 5 ? 'high' : points >= 3 ? 'medium' : 'low';
  // Floor: material outsourcing that touches personal data is never below high.
  if (any((s) => s.materialOutsourcing && ['personal', 'sensitive_personal'].includes(s.dataAccess)) && rank(tier) < rank('high')) tier = 'high';
  return { tier, points, basis };
}

/** Months between assessments by tier. */
export const REVIEW_MONTHS: Record<Tier, number> = { critical: 12, high: 12, medium: 24, low: 36 };

/**
 * Residual rating: the inherent tier moved by how well the vendor answered. A strong score lowers
 * it by up to two levels; a weak one raises it by one. Never below low or above critical.
 */
export function residualRating(inherent: Tier, score: number): Tier {
  const shift = score >= 85 ? -2 : score >= 70 ? -1 : score >= 50 ? 0 : 1;
  return clamp(rank(inherent) + shift);
}

// ---------- questionnaires (TPR-03) ----------

const option = z.object({ value: z.string().min(1).max(100), label: z.string().min(1).max(300), score: z.number().min(0).max(100) });
const question = z
  .object({
    id: z.string().regex(/^[a-z][a-z0-9_]{0,39}$/),
    text: z.string().min(3).max(1000),
    type: z.enum(['yes_no', 'choice', 'multi', 'text', 'number', 'date']),
    required: z.boolean().default(true),
    weight: z.number().min(0).max(10).default(1),
    options: z.array(option).max(20).optional(),
    // For yes_no: the score of a "yes" (a "no" scores 100 minus it). 100 when yes is good.
    yesScore: z.number().min(0).max(100).default(100),
    guidance: z.string().max(2000).optional(),
    // Only asked when an earlier question has the given answer.
    showIf: z.object({ question: z.string(), equals: z.union([z.string(), z.boolean()]) }).optional(),
  })
  .superRefine((q, ctx) => {
    if ((q.type === 'choice' || q.type === 'multi') && !q.options?.length) ctx.addIssue({ code: 'custom', message: `${q.id}: choice questions need options` });
  });
export const questionnaireDefinition = z
  .object({
    sections: z
      .array(z.object({ id: z.string().regex(/^[a-z][a-z0-9_]{0,39}$/), title: z.string().min(2).max(200), weight: z.number().min(0).max(10).default(1), questions: z.array(question).min(1).max(100) }))
      .min(1)
      .max(30),
  })
  .superRefine((d, ctx) => {
    const ids = d.sections.flatMap((s) => s.questions.map((q) => q.id));
    const dup = ids.find((id, i) => ids.indexOf(id) !== i);
    if (dup) ctx.addIssue({ code: 'custom', message: `question id ${dup} is used twice` });
    const seen = new Set<string>();
    for (const q of d.sections.flatMap((s) => s.questions)) {
      if (q.showIf && !seen.has(q.showIf.question)) ctx.addIssue({ code: 'custom', message: `${q.id}: showIf must refer to an earlier question` });
      seen.add(q.id);
    }
  });
export type QuestionnaireDefinition = z.infer<typeof questionnaireDefinition>;
type Question = QuestionnaireDefinition['sections'][number]['questions'][number];
export type Answers = Record<string, unknown>;

const scored = (q: Question) => ['yes_no', 'choice', 'multi'].includes(q.type);
const visible = (q: Question, answers: Answers) => !q.showIf || answers[q.showIf.question] === q.showIf.equals;

function scoreOf(q: Question, a: unknown): number | null {
  if (a === undefined || a === null || a === '') return null;
  if (q.type === 'yes_no') return a === true ? q.yesScore : 100 - q.yesScore;
  if (q.type === 'choice') return q.options!.find((o) => o.value === a)?.score ?? null;
  if (q.type === 'multi') {
    const picked = q.options!.filter((o) => (a as string[]).includes(o.value));
    return picked.length ? Math.min(...picked.map((o) => o.score)) : null;
  }
  return null;
}

/** Checks answers against the questionnaire; returns problems by question id. */
export function validateAnswers(def: QuestionnaireDefinition, answers: Answers, final: boolean): { question: string; message: string }[] {
  const problems: { question: string; message: string }[] = [];
  const known = new Set(def.sections.flatMap((s) => s.questions.map((q) => q.id)));
  for (const k of Object.keys(answers)) if (!known.has(k)) problems.push({ question: k, message: 'no such question' });
  for (const q of def.sections.flatMap((s) => s.questions)) {
    const a = answers[q.id];
    if (!visible(q, answers)) continue;
    if (a === undefined || a === null || a === '') {
      if (final && q.required) problems.push({ question: q.id, message: 'an answer is required' });
      continue;
    }
    const bad = (m: string) => problems.push({ question: q.id, message: m });
    if (q.type === 'yes_no' && typeof a !== 'boolean') bad('must be true or false');
    if (q.type === 'choice' && !q.options!.some((o) => o.value === a)) bad('must be one of the options');
    if (q.type === 'multi' && (!Array.isArray(a) || a.some((v) => !q.options!.some((o) => o.value === v)))) bad('must be a list of options');
    if (q.type === 'text' && (typeof a !== 'string' || a.length > 10_000)) bad('must be text of at most 10,000 characters');
    if (q.type === 'number' && typeof a !== 'number') bad('must be a number');
    if (q.type === 'date' && (typeof a !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(a))) bad('must be a date (YYYY-MM-DD)');
  }
  return problems;
}

/**
 * Score from 0 (poor) to 100 (strong): each section is the weighted mean of its visible scored
 * questions, unanswered required ones counting as 0; the total is the weighted mean of sections.
 */
export function scoreAnswers(def: QuestionnaireDefinition, answers: Answers) {
  const sections: Record<string, number | null> = {};
  let total = 0;
  let totalWeight = 0;
  for (const s of def.sections) {
    let sum = 0;
    let w = 0;
    for (const q of s.questions) {
      if (!scored(q) || !visible(q, answers) || q.weight === 0) continue;
      const sc = scoreOf(q, answers[q.id]);
      if (sc === null && !q.required) continue;
      sum += (sc ?? 0) * q.weight;
      w += q.weight;
    }
    const v = w ? Math.round((sum / w) * 100) / 100 : null;
    sections[s.id] = v;
    if (v !== null && s.weight > 0) {
      total += v * s.weight;
      totalWeight += s.weight;
    }
  }
  return { score: totalWeight ? Math.round((total / totalWeight) * 100) / 100 : 0, sections };
}

/** A starting questionnaire every tenant gets: India-relevant due diligence for IT and outsourcing vendors. */
export const STARTER_QUESTIONNAIRE: { code: string; name: string; definition: z.input<typeof questionnaireDefinition> } = {
  code: 'VENDOR_SECURITY_BASELINE',
  name: 'Vendor security and resilience baseline',
  definition: {
    sections: [
      {
        id: 'governance',
        title: 'Governance and certification',
        weight: 2,
        questions: [
          { id: 'iso27001', text: 'Do you hold a current ISO/IEC 27001 certificate covering the services you provide us?', type: 'yes_no', weight: 2 },
          { id: 'soc2', text: 'Do you have a SOC 2 Type II report from the last 12 months?', type: 'yes_no' },
          { id: 'security_owner', text: 'Name the person accountable for information security.', type: 'text', required: true, weight: 0 },
        ],
      },
      {
        id: 'data',
        title: 'Data protection and location',
        weight: 3,
        questions: [
          { id: 'data_in_india', text: 'Is all our data stored and processed in India?', type: 'yes_no', weight: 3 },
          { id: 'encryption', text: 'How is our data encrypted at rest?', type: 'choice', options: [
            { value: 'customer_keys', label: 'Encrypted with keys we (the customer) control', score: 100 },
            { value: 'provider_keys', label: 'Encrypted with keys you manage', score: 80 },
            { value: 'partial', label: 'Some data is encrypted', score: 30 },
            { value: 'none', label: 'Not encrypted', score: 0 },
          ] },
          { id: 'dpdp_processor_terms', text: 'Will you sign data processor terms that meet the DPDP Act and Rules?', type: 'yes_no', weight: 2 },
        ],
      },
      {
        id: 'incidents',
        title: 'Incidents and access',
        weight: 3,
        questions: [
          { id: 'breach_notice', text: 'How quickly will you tell us about a security incident affecting our data or service?', type: 'choice', options: [
            { value: 'h6', label: 'Within 6 hours', score: 100 },
            { value: 'h24', label: 'Within 24 hours', score: 60 },
            { value: 'h72', label: 'Within 72 hours', score: 20 },
            { value: 'later', label: 'Later, or not committed', score: 0 },
          ], weight: 3 },
          { id: 'mfa', text: 'Is multi-factor authentication required for all staff with access to our data or systems?', type: 'yes_no', weight: 2 },
          { id: 'vapt', text: 'When was your last external penetration test?', type: 'choice', options: [
            { value: 'm6', label: 'Within 6 months', score: 100 },
            { value: 'm12', label: 'Within 12 months', score: 75 },
            { value: 'older', label: 'Longer ago', score: 25 },
            { value: 'never', label: 'Never', score: 0 },
          ] },
        ],
      },
      {
        id: 'resilience',
        title: 'Continuity and exit',
        weight: 2,
        questions: [
          { id: 'bcp_tested', text: 'Have you tested your business continuity plan for these services in the last 12 months?', type: 'yes_no', weight: 2 },
          { id: 'subcontractors', text: 'Do you use subcontractors for these services?', type: 'yes_no', weight: 0 }, // informational: subcontracting is controlled through contract approvals
          { id: 'subcontractor_list', text: 'List the subcontractors and what they do.', type: 'text', showIf: { question: 'subcontractors', equals: true }, weight: 0 },
          { id: 'exit_support', text: 'Will you return our data and help us move to another provider when the contract ends?', type: 'yes_no', weight: 2 },
        ],
      },
    ],
  },
};
