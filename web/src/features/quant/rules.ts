import type { Correlation } from '../../api/models';

/** The scenario form's raw values: strings, as typed. */
export interface ScenarioForm {
  name: string;
  kind: 'inherent' | 'residual';
  currency: string;
  fMin: string;
  fMl: string;
  fMax: string;
  distribution: 'lognormal' | 'pert';
  p05: string;
  p95: string;
  mMin: string;
  mMl: string;
  mMax: string;
  cap: string;
  rationale: string;
  dataSources: string;
}

export type ScenarioErrors = Partial<Record<keyof ScenarioForm, string>>;

const num = (s: string) => (s.trim() === '' ? NaN : Number(s.replace(/,/g, '')));

/**
 * The same checks the API makes (validateScenario in the quant service), so people see the reason
 * beside the field before they send it. Values are i18n keys under `qn.err`.
 */
export function validateScenario(v: ScenarioForm): ScenarioErrors {
  const e: ScenarioErrors = {};
  const name = v.name.trim();
  if (name.length < 3 || name.length > 200) e.name = 'name';
  if (!/^[A-Z]{3}$/.test(v.currency)) e.currency = 'currency';
  const [fMin, fMl, fMax] = [num(v.fMin), num(v.fMl), num(v.fMax)];
  for (const [k, x] of [
    ['fMin', fMin],
    ['fMl', fMl],
    ['fMax', fMax],
  ] as const)
    if (!Number.isFinite(x)) e[k] = 'required';
    else if (x < 0) e[k] = 'negative';
  if (!e.fMax && fMax > 10_000) e.fMax = 'frequencyMax';
  if (!e.fMin && !e.fMl && fMin > fMl) e.fMl = 'order';
  if (!e.fMl && !e.fMax && fMl > fMax) e.fMax = 'order';
  if (v.distribution === 'lognormal') {
    const [p05, p95] = [num(v.p05), num(v.p95)];
    if (!Number.isFinite(p05)) e.p05 = 'required';
    else if (p05 <= 0) e.p05 = 'positive';
    if (!Number.isFinite(p95)) e.p95 = 'required';
    else if (p95 <= 0) e.p95 = 'positive';
    else if (!e.p05 && p95 <= p05) e.p95 = 'p95AboveP05';
  } else {
    const [a, m, b] = [num(v.mMin), num(v.mMl), num(v.mMax)];
    for (const [k, x] of [
      ['mMin', a],
      ['mMl', m],
      ['mMax', b],
    ] as const)
      if (!Number.isFinite(x)) e[k] = 'required';
      else if (x < 0) e[k] = 'negative';
    if (!e.mMin && !e.mMl && a > m) e.mMl = 'order';
    if (!e.mMl && !e.mMax && m > b) e.mMax = 'order';
  }
  if (v.cap.trim() !== '') {
    const c = num(v.cap);
    if (!Number.isFinite(c) || c <= 0) e.cap = 'positive';
  }
  const r = v.rationale.trim();
  if (r.length < 10) e.rationale = 'rationale';
  return e;
}

/** The API body for a valid form. */
export function scenarioBody(v: ScenarioForm) {
  const cap = v.cap.trim() === '' ? undefined : num(v.cap);
  return {
    name: v.name.trim(),
    kind: v.kind,
    currency: v.currency,
    frequency: { min: num(v.fMin), mostLikely: num(v.fMl), max: num(v.fMax) },
    magnitude:
      v.distribution === 'lognormal'
        ? { distribution: 'lognormal' as const, p05: num(v.p05), p95: num(v.p95), ...(cap ? { cap } : {}) }
        : { distribution: 'pert' as const, min: num(v.mMin), mostLikely: num(v.mMl), max: num(v.mMax), ...(cap ? { cap } : {}) },
    rationale: v.rationale.trim(),
    dataSources: v.dataSources.trim() || undefined,
  };
}

/**
 * Whether a correlation matrix is usable: symmetric with ones on the diagonal and positive
 * definite (a Cholesky factor exists). The API refuses anything else; checking here lets the
 * dialog say which way to adjust before it is sent.
 */
export function correlationMatrix(ids: string[], correlations: Pick<Correlation, 'a' | 'b' | 'rho'>[]) {
  const ix = new Map(ids.map((id, i) => [id, i]));
  const m: number[][] = ids.map((_, i) => ids.map((__, j) => (i === j ? 1 : 0)));
  for (const c of correlations) {
    const i = ix.get(c.a);
    const j = ix.get(c.b);
    if (i === undefined || j === undefined || i === j) continue;
    m[i]![j] = c.rho;
    m[j]![i] = c.rho;
  }
  return m;
}

export function isPositiveDefinite(m: number[][]): boolean {
  const n = m.length;
  const l = m.map(() => new Array<number>(n).fill(0));
  for (let i = 0; i < n; i++)
    for (let j = 0; j <= i; j++) {
      let s = m[i]![j]!;
      for (let k = 0; k < j; k++) s -= l[i]![k]! * l[j]![k]!;
      if (i === j) {
        if (s <= 1e-10) return false;
        l[i]![i] = Math.sqrt(s);
      } else l[i]![j] = s / l[j]![j]!;
    }
  return true;
}

/** All unordered pairs of the chosen scenarios, in selection order. */
export const pairs = (ids: string[]) => ids.flatMap((a, i) => ids.slice(i + 1).map((b) => [a, b] as const));

/** "About once in N years" for a probability, or null when it never happens. */
export const returnPeriod = (p: number) => (p > 0 ? Math.max(1, Math.round(1 / p)) : null);
