import { describe, expect, it } from 'vitest';
import { aggregate, cholesky, kupiec, lognormalParams, pert, phi, poisson, rng, simulate, summarise, validateScenario, type Scenario } from './engine.js';

const scenario: Scenario = { frequency: { min: 0.5, mostLikely: 1, max: 2 }, magnitude: { distribution: 'lognormal', p05: 100_000, p95: 5_000_000 } };

describe('random number building blocks', () => {
  it('is reproducible for a seed and different across seeds', () => {
    const a = rng(42), b = rng(42), c = rng(43);
    const xs = [a(), a(), a()];
    expect([b(), b(), b()]).toEqual(xs);
    expect(c()).not.toBe(xs[0]);
  });
  it('samples Poisson and PERT with the right means', () => {
    const u = rng(7);
    let s = 0, t = 0;
    for (let i = 0; i < 50_000; i++) { s += poisson(u, 3); t += pert(u, { min: 0, mostLikely: 2, max: 10 }); }
    expect(s / 50_000).toBeCloseTo(3, 1);
    expect(t / 50_000).toBeCloseTo((0 + 4 * 2 + 10) / 6, 1);
    expect(poisson(u, 0)).toBe(0);
  });
  it('fits a lognormal to a 90% interval and has an accurate normal CDF', () => {
    const { mu, sigma } = lognormalParams(100, 10_000);
    expect(Math.exp(mu)).toBeCloseTo(1000, 6);
    expect(sigma).toBeCloseTo(Math.log(100) / (2 * 1.6448536), 5);
    expect(phi(0)).toBeCloseTo(0.5, 7);
    expect(phi(1.6448536)).toBeCloseTo(0.95, 5);
    expect(phi(-2.326348)).toBeCloseTo(0.01, 5);
  });
});

describe('scenario simulation', () => {
  it('validates inputs in plain words', () => {
    expect(validateScenario(scenario)).toEqual([]);
    expect(validateScenario({ ...scenario, frequency: { min: 2, mostLikely: 1, max: 3 } })[0]).toMatch(/min ≤ most likely/);
    expect(validateScenario({ ...scenario, magnitude: { distribution: 'lognormal', p05: 10, p95: 5 } })).toHaveLength(1);
  });
  it('matches the analytic mean of a compound Poisson-lognormal', () => {
    const fixed: Scenario = { frequency: { min: 2, mostLikely: 2, max: 2 }, magnitude: { distribution: 'lognormal', p05: 1000, p95: 100_000 } };
    const { mu, sigma } = lognormalParams(1000, 100_000);
    const expected = 2 * Math.exp(mu + (sigma * sigma) / 2);
    const s = summarise(simulate(fixed, 200_000, 1));
    expect(Math.abs(s.mean - expected) / expected).toBeLessThan(0.03);
    expect(s.probabilityOfAnyLoss).toBeCloseTo(1 - Math.exp(-2), 2);
  });
  it('gives a falling exceedance curve and ordered percentiles; same seed, same answer', () => {
    const a = summarise(simulate(scenario, 20_000, 99));
    const b = summarise(simulate(scenario, 20_000, 99));
    expect(a).toEqual(b);
    const p = a.percentiles;
    expect(p.p50 <= p.p90 && p.p90 <= p.p99 && p.p99 <= p.p999).toBe(true);
    for (let i = 1; i < a.exceedance.length; i++) expect(a.exceedance[i]!.probability).toBeLessThanOrEqual(a.exceedance[i - 1]!.probability);
    expect(a.tailMean99).toBeGreaterThanOrEqual(p.p99);
  });
  it('respects a cap on single losses', () => {
    const capped = summarise(simulate({ frequency: { min: 1, mostLikely: 1, max: 1 }, magnitude: { distribution: 'pert', min: 10, mostLikely: 50, max: 100, cap: 60 } }, 10_000, 3));
    expect(capped.percentiles.p999 / 60).toBeLessThan(10); // at most a handful of events, each ≤ 60
  });
});

describe('aggregation', () => {
  it('rejects a correlation matrix that is not positive definite', () => {
    expect(() => cholesky([[1, 0.9, -0.9], [0.9, 1, 0.9], [-0.9, 0.9, 1]])).toThrow('not_positive_definite');
  });
  it('keeps the mean and widens the tail as correlation rises', () => {
    const m1 = simulate(scenario, 20_000, 11);
    const m2 = simulate(scenario, 20_000, 12);
    const ind = summarise(aggregate([m1, m2], [[1, 0], [0, 1]], 20_000, 5));
    const dep = summarise(aggregate([m1, m2], [[1, 0.9], [0.9, 1]], 20_000, 5));
    expect(Math.abs(ind.mean - dep.mean) / ind.mean).toBeLessThan(0.08);
    expect(dep.percentiles.p99).toBeGreaterThan(ind.percentiles.p99);
  });
});

describe('Kupiec back-test', () => {
  it('accepts an exceedance rate near 5% and rejects one far above it', () => {
    expect(kupiec(20, 1, 0.95).reject).toBe(false);
    expect(kupiec(20, 6, 0.95).reject).toBe(true);
    expect(kupiec(10, 0, 0.95).reject).toBe(false);
  });
});
