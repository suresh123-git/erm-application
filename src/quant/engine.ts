/**
 * Monte Carlo engine for range-based risk scenarios (QNT-01..03).
 *
 * A scenario says how often a loss event happens in a year (a range for the rate) and how large
 * each loss is (a range or a 90% interval). We simulate many years: draw the rate, draw the number
 * of events, draw each event's loss, and add them up. The sorted annual losses give the loss
 * exceedance curve and the percentiles.
 *
 * Everything is driven by one seeded generator, so the same inputs and seed always give the same
 * numbers; a run is reproducible and auditable. ENGINE_VERSION changes whenever results would.
 */
export const ENGINE_VERSION = 'qnt-1.0.0';

export interface Range3 { min: number; mostLikely: number; max: number }
export type Magnitude =
  | { distribution: 'lognormal'; p05: number; p95: number; cap?: number }
  | { distribution: 'pert'; min: number; mostLikely: number; max: number; cap?: number };
export interface Scenario { frequency: Range3; magnitude: Magnitude }

// ---------- random numbers ----------

/** sfc32 seeded through splitmix32: fast, good quality, fully reproducible across platforms. */
export function rng(seed: number) {
  let s = seed >>> 0;
  const split = () => {
    s = (s + 0x9e3779b9) >>> 0;
    let z = s;
    z = Math.imul(z ^ (z >>> 16), 0x85ebca6b) >>> 0;
    z = Math.imul(z ^ (z >>> 13), 0xc2b2ae35) >>> 0;
    return (z ^ (z >>> 16)) >>> 0;
  };
  let a = split(), b = split(), c = split(), d = split();
  const next = () => {
    a >>>= 0; b >>>= 0; c >>>= 0; d >>>= 0;
    const t = (((a + b) >>> 0) + d) >>> 0;
    d = (d + 1) >>> 0;
    a = b ^ (b >>> 9);
    b = (c + (c << 3)) >>> 0;
    c = ((c << 21) | (c >>> 11)) >>> 0;
    c = (c + t) >>> 0;
    return t / 4294967296;
  };
  for (let i = 0; i < 12; i++) next();
  // Never exactly 0, so logs are safe.
  return () => {
    let u = next();
    while (u === 0) u = next();
    return u;
  };
}

export function normal(u: () => number) {
  return Math.sqrt(-2 * Math.log(u())) * Math.cos(2 * Math.PI * u());
}

/** Marsaglia–Tsang gamma, shape k > 0, scale 1. */
function gamma(u: () => number, k: number): number {
  if (k < 1) return gamma(u, k + 1) * Math.pow(u(), 1 / k);
  const d = k - 1 / 3;
  const c = 1 / Math.sqrt(9 * d);
  for (;;) {
    let x: number, v: number;
    do {
      x = normal(u);
      v = 1 + c * x;
    } while (v <= 0);
    v = v * v * v;
    const w = u();
    if (w < 1 - 0.0331 * x ** 4 || Math.log(w) < 0.5 * x * x + d * (1 - v + Math.log(v))) return d * v;
  }
}

/** PERT (beta) on [min, max] with the given mode. A degenerate range returns the point. */
export function pert(u: () => number, r: Range3) {
  if (r.max === r.min) return r.min;
  const a = 1 + (4 * (r.mostLikely - r.min)) / (r.max - r.min);
  const b = 1 + (4 * (r.max - r.mostLikely)) / (r.max - r.min);
  const x = gamma(u, a);
  const y = gamma(u, b);
  return r.min + (x / (x + y)) * (r.max - r.min);
}

/** Poisson count: Knuth for small rates, a rounded normal approximation above 50. */
export function poisson(u: () => number, lambda: number) {
  if (lambda <= 0) return 0;
  if (lambda > 50) return Math.max(0, Math.round(lambda + Math.sqrt(lambda) * normal(u)));
  const l = Math.exp(-lambda);
  let k = 0;
  let p = 1;
  do {
    k++;
    p *= u();
  } while (p > l);
  return k - 1;
}

const Z95 = 1.6448536269514722;
export function lognormalParams(p05: number, p95: number) {
  const mu = (Math.log(p05) + Math.log(p95)) / 2;
  const sigma = (Math.log(p95) - Math.log(p05)) / (2 * Z95);
  return { mu, sigma };
}

function magnitudeSampler(m: Magnitude) {
  if (m.distribution === 'lognormal') {
    const { mu, sigma } = lognormalParams(m.p05, m.p95);
    return (u: () => number) => Math.min(Math.exp(mu + sigma * normal(u)), m.cap ?? Infinity);
  }
  return (u: () => number) => Math.min(pert(u, m), m.cap ?? Infinity);
}

/** Checks a scenario; returns problems in plain words. */
export function validateScenario(s: Scenario): string[] {
  const p: string[] = [];
  const r3 = (r: Range3, what: string) => {
    if (!(r.min <= r.mostLikely && r.mostLikely <= r.max)) p.push(`${what}: min ≤ most likely ≤ max`);
    if (r.min < 0) p.push(`${what}: values cannot be negative`);
  };
  r3(s.frequency, 'frequency');
  if (s.frequency.max > 10_000) p.push('frequency: more than 10,000 events a year is out of range for this model');
  if (s.magnitude.distribution === 'lognormal') {
    if (!(s.magnitude.p05 > 0 && s.magnitude.p95 > s.magnitude.p05)) p.push('magnitude: 0 < 5th percentile < 95th percentile');
  } else r3(s.magnitude, 'magnitude');
  if (s.magnitude.cap !== undefined && s.magnitude.cap <= 0) p.push('magnitude: the cap must be positive');
  return p;
}

/** Simulated annual losses for one scenario, in iteration order (not sorted). */
export function simulate(s: Scenario, iterations: number, seed: number): Float64Array {
  const u = rng(seed);
  const mag = magnitudeSampler(s.magnitude);
  const out = new Float64Array(iterations);
  for (let i = 0; i < iterations; i++) {
    const lambda = pert(u, s.frequency);
    const n = poisson(u, lambda);
    let total = 0;
    for (let k = 0; k < n; k++) total += mag(u);
    out[i] = total;
  }
  return out;
}

// ---------- results ----------

export function quantile(sorted: Float64Array, p: number) {
  if (!sorted.length) return 0;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil(p * sorted.length) - 1));
  return sorted[idx]!;
}

export interface Summary {
  iterations: number;
  mean: number;
  stdDev: number;
  probabilityOfAnyLoss: number;
  percentiles: Record<'p50' | 'p75' | 'p90' | 'p95' | 'p99' | 'p995' | 'p999', number>;
  /** Expected shortfall: the mean of the worst 1% of years. */
  tailMean99: number;
  /** Loss exceedance curve: the chance a year's loss exceeds each threshold. */
  exceedance: { loss: number; probability: number }[];
}

const round = (x: number) => Math.round(x * 100) / 100;

export function summarise(samples: Float64Array, points = 40): Summary {
  const sorted = Float64Array.from(samples).sort();
  const n = sorted.length;
  let sum = 0;
  let nonzero = 0;
  for (const x of sorted) {
    sum += x;
    if (x > 0) nonzero++;
  }
  const mean = sum / n;
  let sq = 0;
  for (const x of sorted) sq += (x - mean) ** 2;
  const tailStart = Math.min(n - 1, Math.floor(0.99 * n));
  let tail = 0;
  for (let i = tailStart; i < n; i++) tail += sorted[i]!;
  // Thresholds spaced on a log scale from the median of positive losses up to the maximum.
  const positive = sorted.filter((x) => x > 0);
  const exceedance: { loss: number; probability: number }[] = [];
  if (positive.length) {
    const lo = Math.max(positive[0]!, 1);
    const hi = positive[positive.length - 1]!;
    for (let i = 0; i < points; i++) {
      const loss = lo * Math.pow(hi / lo, i / (points - 1 || 1));
      // Count of samples strictly above the threshold, by binary search.
      let a = 0;
      let b = n;
      while (a < b) {
        const m = (a + b) >> 1;
        if (sorted[m]! <= loss) a = m + 1;
        else b = m;
      }
      exceedance.push({ loss: round(loss), probability: Math.round(((n - a) / n) * 1e6) / 1e6 });
    }
  }
  return {
    iterations: n,
    mean: round(mean),
    stdDev: round(Math.sqrt(sq / n)),
    probabilityOfAnyLoss: Math.round((nonzero / n) * 1e6) / 1e6,
    percentiles: {
      p50: round(quantile(sorted, 0.5)), p75: round(quantile(sorted, 0.75)), p90: round(quantile(sorted, 0.9)), p95: round(quantile(sorted, 0.95)),
      p99: round(quantile(sorted, 0.99)), p995: round(quantile(sorted, 0.995)), p999: round(quantile(sorted, 0.999)),
    },
    tailMean99: round(tail / (n - tailStart)),
    exceedance,
  };
}

// ---------- aggregation (QNT-03) ----------

/** Cholesky factor of a correlation matrix; throws if it is not positive definite. */
export function cholesky(m: number[][]): number[][] {
  const n = m.length;
  const l = Array.from({ length: n }, () => new Array<number>(n).fill(0));
  for (let i = 0; i < n; i++) {
    for (let j = 0; j <= i; j++) {
      let s = m[i]![j]!;
      for (let k = 0; k < j; k++) s -= l[i]![k]! * l[j]![k]!;
      if (i === j) {
        if (s <= 1e-12) throw new Error('not_positive_definite');
        l[i]![i] = Math.sqrt(s);
      } else l[i]![j] = s / l[j]![j]!;
    }
  }
  return l;
}

/** Standard normal CDF (Abramowitz–Stegun 7.1.26 on erf; error < 1.5e-7). */
export function phi(x: number) {
  const t = 1 / (1 + 0.3275911 * Math.abs(x) / Math.SQRT2);
  const y = 1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-(x * x) / 2);
  return x >= 0 ? (1 + y) / 2 : (1 - y) / 2;
}

/**
 * Aggregates annual losses of several scenarios with a Gaussian copula: each scenario keeps its own
 * simulated distribution, and the stated correlation matrix sets how often bad years coincide.
 * With no correlation the losses are independent; with 1 they move together. The correlation is
 * between ranks of annual losses, an assumption the user states and the result reports.
 */
export function aggregate(marginals: Float64Array[], correlation: number[][], iterations: number, seed: number) {
  const k = marginals.length;
  const sorted = marginals.map((m) => Float64Array.from(m).sort());
  const l = cholesky(correlation);
  const u = rng(seed ^ 0x5bd1e995);
  const total = new Float64Array(iterations);
  const z = new Array<number>(k);
  for (let i = 0; i < iterations; i++) {
    for (let a = 0; a < k; a++) z[a] = normal(u);
    let sum = 0;
    for (let a = 0; a < k; a++) {
      let c = 0;
      for (let b = 0; b <= a; b++) c += l[a]![b]! * z[b]!;
      const p = phi(c);
      const s = sorted[a]!;
      sum += s[Math.min(s.length - 1, Math.floor(p * s.length))]!;
    }
    total[i] = sum;
  }
  return total;
}

// ---------- back-testing (QNT-04) ----------

/**
 * Kupiec's proportion-of-failures test: given n observed years and x years whose loss exceeded the
 * model's p-quantile, is the exceedance rate consistent with 1 - p? Returns the likelihood ratio
 * and whether it rejects at 95% (chi-square with one degree of freedom, 3.841).
 */
export function kupiec(n: number, x: number, p: number) {
  if (n === 0) return { lr: 0, reject: false };
  const q = 1 - p;
  const r = x / n;
  const xlog = (c: number, v: number) => (c === 0 ? 0 : c * Math.log(v));
  const lr = -2 * (xlog(n - x, 1 - q) + xlog(x, q)) + 2 * (xlog(n - x, 1 - r) + xlog(x, r));
  return { lr: Math.round(lr * 1000) / 1000, reject: lr > 3.841 };
}

/** Where an observed annual loss falls in a simulated distribution (0–1). */
export function percentileOf(sorted: Float64Array, value: number) {
  let a = 0;
  let b = sorted.length;
  while (a < b) {
    const m = (a + b) >> 1;
    if (sorted[m]! <= value) a = m + 1;
    else b = m;
  }
  return a / sorted.length;
}
