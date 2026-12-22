import { z } from 'zod';

/**
 * A scoring profile tells the engine how a tenant rates risk. Three methods are supported, so no
 * organization is forced into one model:
 * - matrix: a lookup table indexed by the levels of two dimensions (avoids hard-wired L x I arithmetic)
 * - product: the product of the dimension levels (the common 5 x 5 = 1..25 scheme)
 * - weighted: the weighted sum of the dimension levels
 * Bands turn a score into a rating (Low, Medium, ...). Profiles are versioned and immutable once
 * active; every assessment pins the version it used, so history never changes meaning.
 */
const level = z.object({
  level: z.number().int().min(1).max(10),
  label: z.string().min(1).max(60),
  description: z.string().max(500).optional(),
  // Optional numeric anchors (e.g. annual probability, loss amount) that give an ordinal level a meaning.
  min: z.number().optional(),
  max: z.number().optional(),
});

const dimension = z.object({
  key: z.string().regex(/^[a-z][a-z_]{1,29}$/),
  label: z.string().min(1).max(60),
  levels: z.array(level).min(2).max(10),
});

const band = z.object({
  code: z.string().regex(/^[A-Z][A-Z_]{1,19}$/),
  label: z.string().min(1).max(40),
  color: z.string().regex(/^#[0-9a-fA-F]{6}$/),
  min: z.number(),
  max: z.number(),
  // Roles notified when an approved score lands in this band.
  escalateToRole: z.string().regex(/^[A-Z][A-Z0-9_]{1,39}$/).optional(),
});

export const profileDefinition = z
  .object({
    method: z.enum(['matrix', 'product', 'weighted']),
    dimensions: z.array(dimension).min(1).max(6),
    scoredDimensions: z.array(z.string()).min(1).max(6),
    matrix: z.array(z.array(z.number())).optional(),
    weights: z.record(z.string(), z.number().positive()).optional(),
    bands: z.array(band).min(2).max(8),
  })
  .superRefine((d, ctx) => {
    for (const e of definitionErrors(d)) ctx.addIssue({ code: 'custom', message: e });
  });
export type ProfileDefinition = z.infer<typeof profileDefinition>;

function definitionErrors(d: Omit<ProfileDefinition, never>): string[] {
  const errors: string[] = [];
  const dims = new Map(d.dimensions.map((x) => [x.key, x]));
  if (dims.size !== d.dimensions.length) errors.push('dimension keys must be unique');
  for (const x of d.dimensions) {
    const levels = x.levels.map((l) => l.level).sort((a, b) => a - b);
    if (levels.some((l, i) => l !== i + 1)) errors.push(`${x.key}: levels must run 1..${levels.length} without gaps`);
  }
  for (const k of d.scoredDimensions) if (!dims.has(k)) errors.push(`scored dimension ${k} is not defined`);
  if (d.method === 'matrix') {
    if (d.scoredDimensions.length !== 2) errors.push('matrix method needs exactly two scored dimensions');
    const [rows, cols] = d.scoredDimensions.map((k) => dims.get(k)?.levels.length ?? 0);
    if (!d.matrix || d.matrix.length !== rows || d.matrix.some((r) => r.length !== cols)) {
      errors.push(`matrix must be ${rows} rows (${d.scoredDimensions[0]}) by ${cols} columns (${d.scoredDimensions[1]})`);
    }
  }
  if (d.method === 'weighted') {
    for (const k of d.scoredDimensions) if (!d.weights?.[k]) errors.push(`weight missing for ${k}`);
  }
  // Bands must cover the whole score range, in order, without gaps or overlaps.
  const [lo, hi] = scoreRange(d);
  const bands = [...d.bands].sort((a, b) => a.min - b.min);
  if (new Set(bands.map((b) => b.code)).size !== bands.length) errors.push('band codes must be unique');
  if (bands[0] && bands[0].min > lo) errors.push(`bands start at ${bands[0].min} but scores can be as low as ${lo}`);
  if (bands.at(-1) && bands.at(-1)!.max < hi) errors.push(`bands end at ${bands.at(-1)!.max} but scores can reach ${hi}`);
  for (let i = 0; i < bands.length; i++) {
    const b = bands[i]!;
    if (b.max < b.min) errors.push(`band ${b.code} has max below min`);
    const next = bands[i + 1];
    if (next && next.min <= b.max) errors.push(`bands ${b.code} and ${next.code} overlap`);
    if (next && d.method !== 'weighted' && next.min !== b.max + 1 && Number.isInteger(b.max)) {
      if (next.min > b.max + 1) errors.push(`gap between bands ${b.code} and ${next.code}`);
    }
  }
  return errors;
}

/** Lowest and highest score the profile can produce. */
export function scoreRange(d: Pick<ProfileDefinition, 'method' | 'dimensions' | 'scoredDimensions' | 'matrix' | 'weights'>): [number, number] {
  const max = (k: string) => d.dimensions.find((x) => x.key === k)?.levels.length ?? 1;
  switch (d.method) {
    case 'matrix': {
      const all = (d.matrix ?? []).flat();
      return all.length ? [Math.min(...all), Math.max(...all)] : [0, 0];
    }
    case 'product':
      return [1, d.scoredDimensions.reduce((p, k) => p * max(k), 1)];
    case 'weighted': {
      const w = (k: string) => d.weights?.[k] ?? 0;
      return [d.scoredDimensions.reduce((s, k) => s + w(k), 0), d.scoredDimensions.reduce((s, k) => s + w(k) * max(k), 0)];
    }
  }
}

export interface ScoreResult {
  score: number;
  band: { code: string; label: string; color: string; escalateToRole?: string };
}

/** Deterministic: the same definition and ratings always give the same score and band. */
export function computeScore(d: ProfileDefinition, ratings: Record<string, number>): ScoreResult {
  for (const dim of d.dimensions) {
    const v = ratings[dim.key];
    if (d.scoredDimensions.includes(dim.key) && v === undefined) throw new ScoringError(`rating missing for ${dim.key}`);
    if (v !== undefined && (!Number.isInteger(v) || v < 1 || v > dim.levels.length)) {
      throw new ScoringError(`${dim.key} must be a level from 1 to ${dim.levels.length}`);
    }
  }
  for (const k of Object.keys(ratings)) if (!d.dimensions.some((x) => x.key === k)) throw new ScoringError(`unknown dimension ${k}`);
  const r = (k: string) => ratings[k]!;
  let score: number;
  switch (d.method) {
    case 'matrix':
      score = d.matrix![r(d.scoredDimensions[0]!) - 1]![r(d.scoredDimensions[1]!) - 1]!;
      break;
    case 'product':
      score = d.scoredDimensions.reduce((p, k) => p * r(k), 1);
      break;
    case 'weighted':
      score = Math.round(d.scoredDimensions.reduce((s, k) => s + d.weights![k]! * r(k), 0) * 100) / 100;
      break;
  }
  return { score, band: bandFor(d, score) };
}

export function bandFor(d: ProfileDefinition, score: number): ScoreResult['band'] {
  const b = d.bands.find((x) => score >= x.min && score <= x.max) ?? [...d.bands].sort((a, b) => b.max - a.max).find((x) => score > x.max);
  if (!b) throw new ScoringError(`no band covers score ${score}`);
  return { code: b.code, label: b.label, color: b.color, ...(b.escalateToRole ? { escalateToRole: b.escalateToRole } : {}) };
}

/** Rank of a band, low to high, used to compare an override with the computed band. */
export function bandRank(d: ProfileDefinition, code: string): number {
  return [...d.bands].sort((a, b) => a.min - b.min).findIndex((b) => b.code === code);
}

export class ScoringError extends Error {}

/** The starting profile every tenant gets: a common 5 x 5 likelihood-impact product. Tenants replace it. */
export const DEFAULT_PROFILE: ProfileDefinition = {
  method: 'product',
  dimensions: [
    {
      key: 'likelihood',
      label: 'Likelihood',
      levels: [
        { level: 1, label: 'Rare', description: 'May occur only in exceptional circumstances' },
        { level: 2, label: 'Unlikely', description: 'Could occur at some time' },
        { level: 3, label: 'Possible', description: 'Might occur at some time' },
        { level: 4, label: 'Likely', description: 'Will probably occur in most circumstances' },
        { level: 5, label: 'Almost certain', description: 'Expected to occur in most circumstances' },
      ],
    },
    {
      key: 'impact',
      label: 'Impact',
      levels: [
        { level: 1, label: 'Insignificant' },
        { level: 2, label: 'Minor' },
        { level: 3, label: 'Moderate' },
        { level: 4, label: 'Major' },
        { level: 5, label: 'Severe' },
      ],
    },
    {
      key: 'velocity',
      label: 'Velocity',
      levels: [
        { level: 1, label: 'Slow (years)' },
        { level: 2, label: 'Moderate (months)' },
        { level: 3, label: 'Fast (weeks)' },
        { level: 4, label: 'Immediate (days)' },
      ],
    },
  ],
  scoredDimensions: ['likelihood', 'impact'],
  bands: [
    { code: 'LOW', label: 'Low', color: '#2e7d32', min: 1, max: 4 },
    { code: 'MEDIUM', label: 'Medium', color: '#f9a825', min: 5, max: 9 },
    { code: 'HIGH', label: 'High', color: '#ef6c00', min: 10, max: 16, escalateToRole: 'RISK_MANAGER' },
    { code: 'CRITICAL', label: 'Critical', color: '#c62828', min: 17, max: 25, escalateToRole: 'RISK_MANAGER' },
  ],
};
