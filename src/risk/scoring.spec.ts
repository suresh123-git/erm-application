import { describe, expect, it } from 'vitest';
import { bandRank, computeScore, DEFAULT_PROFILE, profileDefinition, scoreRange, type ProfileDefinition } from './scoring.js';

// Golden datasets: fixed inputs and the outputs a risk committee signed off. A change that alters
// any of these is a change in how the organization rates risk and must be deliberate.
describe('default 5 x 5 product profile (golden dataset)', () => {
  const cases: [number, number, number, string][] = [
    [1, 1, 1, 'LOW'], [2, 2, 4, 'LOW'], [1, 5, 5, 'MEDIUM'], [3, 3, 9, 'MEDIUM'],
    [2, 5, 10, 'HIGH'], [4, 4, 16, 'HIGH'], [3, 5, 15, 'HIGH'], [5, 4, 20, 'CRITICAL'], [5, 5, 25, 'CRITICAL'],
  ];
  it.each(cases)('likelihood %i x impact %i = %i (%s)', (l, i, score, band) => {
    expect(computeScore(DEFAULT_PROFILE, { likelihood: l, impact: i })).toMatchObject({ score, band: { code: band } });
  });

  it('accepts velocity as an unscored dimension', () => {
    expect(computeScore(DEFAULT_PROFILE, { likelihood: 3, impact: 4, velocity: 4 }).score).toBe(12);
  });

  it('is a valid definition and spans 1 to 25', () => {
    expect(profileDefinition.safeParse(DEFAULT_PROFILE).success).toBe(true);
    expect(scoreRange(DEFAULT_PROFILE)).toEqual([1, 25]);
  });
});

const matrix: ProfileDefinition = {
  method: 'matrix',
  dimensions: [
    { key: 'likelihood', label: 'L', levels: [1, 2, 3].map((level) => ({ level, label: `L${level}` })) },
    { key: 'impact', label: 'I', levels: [1, 2, 3].map((level) => ({ level, label: `I${level}` })) },
  ],
  scoredDimensions: ['likelihood', 'impact'],
  // Impact-weighted lookup: a severe but rare risk outranks a frequent minor one, which plain L x I cannot express.
  matrix: [
    [1, 3, 6],
    [2, 5, 8],
    [4, 7, 9],
  ],
  bands: [
    { code: 'LOW', label: 'Low', color: '#2e7d32', min: 1, max: 3 },
    { code: 'MEDIUM', label: 'Medium', color: '#f9a825', min: 4, max: 6 },
    { code: 'HIGH', label: 'High', color: '#c62828', min: 7, max: 9 },
  ],
};

describe('matrix profile (golden dataset)', () => {
  it.each([
    [1, 3, 6, 'MEDIUM'], [3, 1, 4, 'MEDIUM'], [2, 2, 5, 'MEDIUM'], [3, 3, 9, 'HIGH'], [1, 1, 1, 'LOW'],
  ])('likelihood %i, impact %i -> %i (%s)', (l, i, score, band) => {
    expect(computeScore(matrix, { likelihood: l, impact: i })).toMatchObject({ score, band: { code: band } });
  });
});

describe('weighted profile', () => {
  const weighted: ProfileDefinition = {
    method: 'weighted',
    dimensions: [
      { key: 'financial', label: 'Financial', levels: [1, 2, 3, 4].map((level) => ({ level, label: `${level}` })) },
      { key: 'reputation', label: 'Reputation', levels: [1, 2, 3, 4].map((level) => ({ level, label: `${level}` })) },
    ],
    scoredDimensions: ['financial', 'reputation'],
    weights: { financial: 0.6, reputation: 0.4 },
    bands: [
      { code: 'LOW', label: 'Low', color: '#2e7d32', min: 1, max: 2 },
      { code: 'HIGH', label: 'High', color: '#c62828', min: 2.01, max: 4 },
    ],
  };
  it('computes a weighted sum, rounded to two decimals', () => {
    expect(computeScore(weighted, { financial: 3, reputation: 1 })).toMatchObject({ score: 2.2, band: { code: 'HIGH' } });
    expect(computeScore(weighted, { financial: 1, reputation: 2 })).toMatchObject({ score: 1.4, band: { code: 'LOW' } });
  });
});

describe('validation', () => {
  it('rejects a level outside the scale, a missing rating and an unknown dimension', () => {
    expect(() => computeScore(DEFAULT_PROFILE, { likelihood: 6, impact: 1 })).toThrow(/1 to 5/);
    expect(() => computeScore(DEFAULT_PROFILE, { likelihood: 2 })).toThrow(/impact/);
    expect(() => computeScore(DEFAULT_PROFILE, { likelihood: 2, impact: 2, mood: 1 })).toThrow(/unknown dimension/);
  });

  it('rejects definitions with gaps, overlaps, a short matrix or missing weights', () => {
    const errs = (d: unknown) => (profileDefinition.safeParse(d).error?.issues ?? []).map((i) => i.message).join('\n');
    expect(errs({ ...DEFAULT_PROFILE, bands: DEFAULT_PROFILE.bands.slice(0, 3) })).toMatch(/scores can reach 25/);
    expect(errs({ ...DEFAULT_PROFILE, bands: [...DEFAULT_PROFILE.bands.slice(0, 1), { ...DEFAULT_PROFILE.bands[1]!, min: 4 }, ...DEFAULT_PROFILE.bands.slice(2)] })).toMatch(/overlap/);
    expect(errs({ ...matrix, matrix: [[1, 2, 3]] })).toMatch(/3 rows/);
    expect(errs({ ...matrix, method: 'weighted', matrix: undefined })).toMatch(/weight missing/);
    expect(errs({ ...DEFAULT_PROFILE, scoredDimensions: ['likelihood', 'speed'] })).toMatch(/speed is not defined/);
  });

  it('ranks bands from low to high', () => {
    expect(bandRank(DEFAULT_PROFILE, 'LOW')).toBe(0);
    expect(bandRank(DEFAULT_PROFILE, 'CRITICAL')).toBe(3);
  });
});
