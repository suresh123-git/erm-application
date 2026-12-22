import { createHash, randomInt } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { z } from 'zod';
import { AuditService } from '../audit/audit.service.js';
import { canonicalJson as canonical } from '../common/canonical.js';
import { badRequest, conflict, notFound, preconditionFailed } from '../common/errors.js';
import { newId } from '../common/ids.js';
import { NumberRangeService } from '../customizing/customizing.js';
import { Tx } from '../database/db.service.js';
import { assertDifferentActors, AuthzService, coversOrg } from '../iam/authz.service.js';
import { aggregate, cholesky, ENGINE_VERSION, kupiec, percentileOf, quantile, simulate, summarise, validateScenario, type Scenario } from './engine.js';

const nonneg = z.number().min(0).max(1e15);
const range3 = z.object({ min: nonneg, mostLikely: nonneg, max: nonneg });
const magnitude = z.discriminatedUnion('distribution', [
  z.object({ distribution: z.literal('lognormal'), p05: z.number().positive().max(1e15), p95: z.number().positive().max(1e15), cap: z.number().positive().max(1e15).optional() }),
  z.object({ distribution: z.literal('pert'), min: nonneg, mostLikely: nonneg, max: nonneg, cap: z.number().positive().max(1e15).optional() }),
]);
export const scenarioCreate = z.object({
  riskId: z.string().uuid(),
  name: z.string().trim().min(3).max(200),
  kind: z.enum(['inherent', 'residual']).default('residual'),
  currency: z.string().regex(/^[A-Z]{3}$/).default('INR'),
  frequency: range3,
  magnitude,
  rationale: z.string().trim().min(10).max(10_000),
  dataSources: z.string().max(10_000).optional(),
  ownerId: z.string().uuid(),
});
export const scenarioUpdate = scenarioCreate.omit({ riskId: true }).partial();
export const runInput = z.object({ iterations: z.number().int().min(1000).max(200_000).default(20_000), seed: z.number().int().min(0).max(2 ** 32 - 1).optional() });
export const portfolioCreate = z.object({
  name: z.string().trim().min(3).max(200),
  scenarioIds: z.array(z.string().uuid()).min(2).max(50),
  correlations: z.array(z.object({ a: z.string().uuid(), b: z.string().uuid(), rho: z.number().min(-0.99).max(0.99), rationale: z.string().trim().min(5).max(2000) })).max(1225).default([]),
});
export const backtestInput = z.object({ fromYear: z.number().int().min(1990).max(2100), toYear: z.number().int().min(1990).max(2100), confidence: z.number().min(0.8).max(0.999).default(0.95) })
  .refine((b) => b.toYear >= b.fromYear && b.toYear - b.fromYear <= 50, { message: 'toYear must be on or after fromYear, within 50 years' });

/** Work per request is bounded: iterations × scenarios. */
const MAX_WORK = 2_000_000;

const SCOLS = `s.id, s.scenario_no, s.risk_id, s.name, s.kind, s.currency, s.frequency, s.magnitude, s.rationale, s.data_sources, s.status, s.owner_id,
  s.created_by, s.approved_by, s.approved_at, s.version, s.created_at, s.updated_at`;

interface ScenarioRow { id: string; scenarioNo: string; riskId: string; name: string; currency: string; frequency: Scenario['frequency']; magnitude: Scenario['magnitude']; status: string; createdBy: string; version: number; kind: string }

const sha = (v: unknown) => createHash('sha256').update(canonical(v)).digest('hex');

@Injectable()
export class QuantService {
  constructor(
    private readonly audit: AuditService,
    private readonly authz: AuthzService,
    private readonly ranges: NumberRangeService,
  ) {}

  private async riskOrg(q: Tx, user: string, riskId: string) {
    const r = await q.one<{ orgUnitId: string; riskNo: string; title: string }>('SELECT org_unit_id, risk_no, title FROM risk WHERE id = $1', [riskId]);
    if (!r || !(await this.authz.has(q, user, 'RISK', 'DISPLAY', { orgUnitId: r.orgUnitId }))) throw notFound('Risk');
    return r;
  }

  async scenario(q: Tx, user: string, id: string) {
    const s = await q.one<ScenarioRow>(`SELECT ${SCOLS} FROM quant_scenario s WHERE s.id = $1`, [id]);
    if (!s) throw notFound('Scenario');
    const r = await this.riskOrg(q, user, s.riskId).catch(() => {
      throw notFound('Scenario');
    });
    const last = await q.one('SELECT id, iterations, seed, engine_version, results, created_at FROM quant_run WHERE scenario_id = $1 ORDER BY created_at DESC LIMIT 1', [id]);
    return { ...s, risk: { riskNo: r.riskNo, title: r.title, orgUnitId: r.orgUnitId }, lastRun: last };
  }

  list(q: Tx, user: string, riskId?: string) {
    return q.query(
      `SELECT s.id, s.scenario_no, s.risk_id, r.risk_no, s.name, s.kind, s.currency, s.status, s.updated_at,
              (SELECT (qr.results->'summary'->>'mean')::float8 FROM quant_run qr WHERE qr.scenario_id = s.id ORDER BY qr.created_at DESC LIMIT 1) AS last_mean,
              (SELECT (qr.results->'summary'->'percentiles'->>'p99')::float8 FROM quant_run qr WHERE qr.scenario_id = s.id ORDER BY qr.created_at DESC LIMIT 1) AS last_p99
         FROM quant_scenario s JOIN risk r ON r.tenant_id = s.tenant_id AND r.id = s.risk_id
        WHERE ${coversOrg('RISK', 'DISPLAY', 'r.org_unit_id', '$1')} AND ($2::uuid IS NULL OR s.risk_id = $2) AND s.status <> 'retired'
        ORDER BY s.scenario_no`,
      [user, riskId ?? null],
    );
  }

  private check(s: Scenario) {
    const problems = validateScenario(s);
    if (problems.length) throw badRequest('invalid_scenario', problems.join('; '), { problems });
  }

  async create(q: Tx, actor: string, input: z.infer<typeof scenarioCreate>) {
    await this.authz.assert(q, actor, 'QUANT', 'CHANGE');
    await this.riskOrg(q, actor, input.riskId);
    this.check(input);
    const id = newId();
    const no = await this.ranges.next(q, 'QUANT_SCENARIO');
    await q.query(
      `INSERT INTO quant_scenario (tenant_id, id, scenario_no, risk_id, name, kind, currency, frequency, magnitude, rationale, data_sources, owner_id, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)`,
      [q.tenantId, id, no, input.riskId, input.name, input.kind, input.currency, input.frequency, input.magnitude, input.rationale, input.dataSources ?? null, input.ownerId, actor],
    );
    await this.audit.record(q, { objectType: 'QUANT_SCENARIO', objectId: id, action: 'create', after: { scenarioNo: no, ...input } });
    return this.scenario(q, actor, id);
  }

  /** Changing an approved scenario puts it back to draft: its numbers need approving again. */
  async update(q: Tx, actor: string, id: string, version: number, input: z.infer<typeof scenarioUpdate>) {
    await this.authz.assert(q, actor, 'QUANT', 'CHANGE');
    const s = await this.scenario(q, actor, id);
    if (s.status === 'retired') throw conflict('invalid_status', 'The scenario is retired');
    const next = { frequency: input.frequency ?? s.frequency, magnitude: input.magnitude ?? s.magnitude };
    this.check(next);
    const r = await q.one(
      `UPDATE quant_scenario SET name = coalesce($3, name), kind = coalesce($4, kind), currency = coalesce($5, currency), frequency = $6, magnitude = $7,
              rationale = coalesce($8, rationale), data_sources = coalesce($9, data_sources), owner_id = coalesce($10, owner_id),
              status = 'draft', approved_by = NULL, approved_at = NULL, version = version + 1, updated_at = now()
        WHERE id = $1 AND version = $2 RETURNING id`,
      [id, version, input.name ?? null, input.kind ?? null, input.currency ?? null, next.frequency, next.magnitude, input.rationale ?? null, input.dataSources ?? null, input.ownerId ?? null],
    );
    if (!r) throw preconditionFailed();
    await this.audit.record(q, { objectType: 'QUANT_SCENARIO', objectId: id, action: 'update', before: { frequency: s.frequency, magnitude: s.magnitude, status: s.status }, after: { ...input, status: 'draft' } });
    return this.scenario(q, actor, id);
  }

  async approve(q: Tx, actor: string, id: string) {
    await this.authz.assert(q, actor, 'QUANT', 'APPROVE');
    const s = await this.scenario(q, actor, id);
    if (s.status !== 'draft') throw conflict('invalid_status', `Only a draft can be approved (this one is ${s.status})`);
    assertDifferentActors(actor, s.createdBy, 'the person who wrote a scenario cannot approve it');
    if (!s.lastRun) throw conflict('not_run', 'Run the scenario at least once so the approver sees its results');
    await q.query("UPDATE quant_scenario SET status = 'approved', approved_by = $2, approved_at = now(), version = version + 1 WHERE id = $1", [id, actor]);
    await this.audit.record(q, { objectType: 'QUANT_SCENARIO', objectId: id, action: 'update', before: { status: 'draft' }, after: { status: 'approved' } });
    return this.scenario(q, actor, id);
  }

  async retire(q: Tx, actor: string, id: string) {
    await this.authz.assert(q, actor, 'QUANT', 'CHANGE');
    const s = await this.scenario(q, actor, id);
    await q.query("UPDATE quant_scenario SET status = 'retired', version = version + 1 WHERE id = $1", [id]);
    await this.audit.record(q, { objectType: 'QUANT_SCENARIO', objectId: id, action: 'update', before: { status: s.status }, after: { status: 'retired' } });
    return { retired: true };
  }

  private async storeRun(q: Tx, actor: string, row: { scope: 'scenario' | 'portfolio'; scenarioId?: string; portfolioId?: string; inputs: unknown; iterations: number; seed: number; results: unknown; ms: number }) {
    const id = newId();
    await q.query(
      `INSERT INTO quant_run (tenant_id, id, scope, scenario_id, portfolio_id, inputs, inputs_sha256, iterations, seed, engine_version, results, duration_ms, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)`,
      [q.tenantId, id, row.scope, row.scenarioId ?? null, row.portfolioId ?? null, JSON.stringify(row.inputs), sha(row.inputs), row.iterations, row.seed, ENGINE_VERSION, JSON.stringify(row.results), row.ms, actor],
    );
    return id;
  }

  async run(q: Tx, actor: string, id: string, input: z.infer<typeof runInput>) {
    await this.authz.assert(q, actor, 'QUANT', 'RUN');
    const s = await this.scenario(q, actor, id);
    const seed = input.seed ?? randomInt(0, 2 ** 32 - 1);
    const started = Date.now();
    const summary = summarise(simulate(s, input.iterations, seed));
    const inputs = { scenarioId: id, scenarioVersion: s.version, frequency: s.frequency, magnitude: s.magnitude, currency: s.currency };
    const results = { summary, currency: s.currency };
    const runId = await this.storeRun(q, actor, { scope: 'scenario', scenarioId: id, inputs, iterations: input.iterations, seed, results, ms: Date.now() - started });
    return { runId, seed, iterations: input.iterations, engineVersion: ENGINE_VERSION, inputsSha256: sha(inputs), ...results };
  }

  /** Replays a stored run from its saved inputs and seed; the results must match exactly. */
  async reproduce(q: Tx, actor: string, runId: string) {
    await this.authz.assert(q, actor, 'QUANT', 'RUN');
    const r = await q.one<{ scope: string; inputs: { scenarioId?: string; frequency: Scenario['frequency']; magnitude: Scenario['magnitude'] }; iterations: number; seed: string; engineVersion: string; results: { summary: unknown } }>(
      'SELECT scope, inputs, iterations, seed::text, engine_version, results FROM quant_run WHERE id = $1',
      [runId],
    );
    if (!r) throw notFound('Run');
    if (r.inputs.scenarioId) await this.scenario(q, actor, r.inputs.scenarioId);
    if (r.scope !== 'scenario') throw badRequest('unsupported', 'Replay portfolio runs by running the portfolio with the stored seed');
    if (r.engineVersion !== ENGINE_VERSION) return { matches: false, reason: `Stored with engine ${r.engineVersion}; this server runs ${ENGINE_VERSION}` };
    const again = summarise(simulate(r.inputs, r.iterations, Number(r.seed)));
    return { matches: canonical(again) === canonical(r.results.summary), engineVersion: ENGINE_VERSION };
  }

  runs(q: Tx, actor: string, id: string) {
    return this.scenario(q, actor, id).then(() =>
      q.query('SELECT id, iterations, seed::text, engine_version, inputs_sha256, duration_ms, results->\'summary\'->\'percentiles\' AS percentiles, (results->\'summary\'->>\'mean\')::float8 AS mean, created_by, created_at FROM quant_run WHERE scenario_id = $1 ORDER BY created_at DESC LIMIT 100', [id]),
    );
  }

  // ---------- portfolios (QNT-03) ----------

  private matrix(ids: string[], pairs: z.infer<typeof portfolioCreate>['correlations']) {
    const index = new Map(ids.map((id, i) => [id, i]));
    const m: number[][] = ids.map((_, i) => ids.map((__, j) => (i === j ? 1 : 0)));
    const seen = new Set<string>();
    for (const p of pairs) {
      const a = index.get(p.a);
      const b = index.get(p.b);
      if (a === undefined || b === undefined || a === b) throw badRequest('invalid_correlation', 'Each correlation must name two different scenarios of the portfolio');
      const key = [p.a, p.b].sort().join();
      if (seen.has(key)) throw badRequest('invalid_correlation', 'A pair is listed twice');
      seen.add(key);
      m[a]![b] = p.rho;
      m[b]![a] = p.rho;
    }
    return m;
  }

  async createPortfolio(q: Tx, actor: string, input: z.infer<typeof portfolioCreate>) {
    await this.authz.assert(q, actor, 'QUANT', 'CHANGE');
    if (new Set(input.scenarioIds).size !== input.scenarioIds.length) throw badRequest('duplicate_scenario', 'Each scenario may appear once');
    const scenarios = await Promise.all(input.scenarioIds.map((sid) => this.scenario(q, actor, sid)));
    const currencies = new Set(scenarios.map((s) => s.currency));
    if (currencies.size > 1) throw badRequest('mixed_currency', 'All scenarios in a portfolio must use one currency');
    const m = this.matrix(input.scenarioIds, input.correlations);
    this.checkMatrix(m);
    const id = newId();
    await q.query('INSERT INTO quant_portfolio (tenant_id, id, name, currency, scenario_ids, correlations, created_by) VALUES ($1, $2, $3, $4, $5, $6, $7)', [
      q.tenantId, id, input.name, [...currencies][0], input.scenarioIds, JSON.stringify(input.correlations), actor,
    ]);
    await this.audit.record(q, { objectType: 'QUANT_PORTFOLIO', objectId: id, action: 'create', after: { ...input } });
    return this.portfolio(q, actor, id);
  }

  private checkMatrix(m: number[][]) {
    try {
      cholesky(m);
    } catch {
      throw badRequest('inconsistent_correlations', 'These correlations cannot all hold at once (the matrix is not positive definite); lower some of them');
    }
  }

  async portfolio(q: Tx, actor: string, id: string) {
    await this.authz.assert(q, actor, 'QUANT', 'DISPLAY');
    const p = await q.one<{ id: string; name: string; currency: string; scenarioIds: string[]; correlations: z.infer<typeof portfolioCreate>['correlations'] }>(
      'SELECT id, name, currency, scenario_ids, correlations, created_by, created_at, version FROM quant_portfolio WHERE id = $1',
      [id],
    );
    if (!p) throw notFound('Portfolio');
    const last = await q.one('SELECT id, iterations, seed::text, results, created_at FROM quant_run WHERE portfolio_id = $1 ORDER BY created_at DESC LIMIT 1', [id]);
    return { ...p, lastRun: last };
  }

  listPortfolios(q: Tx) {
    return q.query('SELECT id, name, currency, cardinality(scenario_ids) AS scenarios, created_at FROM quant_portfolio ORDER BY created_at DESC');
  }

  /**
   * Simulates each scenario on its own, then aggregates with the stated correlations. Reports the
   * aggregate, each scenario's standalone figures, and the diversification benefit at the 99th
   * and 99.5th percentiles (sum of standalone minus aggregate).
   */
  async runPortfolio(q: Tx, actor: string, id: string, input: z.infer<typeof runInput>) {
    await this.authz.assert(q, actor, 'QUANT', 'RUN');
    const p = await this.portfolio(q, actor, id);
    if (input.iterations * p.scenarioIds.length > MAX_WORK) throw badRequest('too_much_work', `iterations × scenarios must be at most ${MAX_WORK.toLocaleString('en')}`);
    const scenarios = await Promise.all(p.scenarioIds.map((sid) => this.scenario(q, actor, sid)));
    const seed = input.seed ?? randomInt(0, 2 ** 32 - 1);
    const started = Date.now();
    const marginals = scenarios.map((s, i) => simulate(s, input.iterations, (seed + i * 7919) >>> 0));
    const m = this.matrix(p.scenarioIds, p.correlations);
    const total = aggregate(marginals, m, input.iterations, seed);
    const agg = summarise(total);
    const standalone = scenarios.map((s, i) => {
      const sorted = Float64Array.from(marginals[i]!).sort();
      let sum = 0;
      for (const x of sorted) sum += x;
      return { scenarioId: s.id, scenarioNo: s.scenarioNo, name: s.name, mean: Math.round((sum / sorted.length) * 100) / 100, p99: quantile(sorted, 0.99), p995: quantile(sorted, 0.995) };
    });
    const sumP99 = standalone.reduce((a, s) => a + s.p99, 0);
    const sumP995 = standalone.reduce((a, s) => a + s.p995, 0);
    const results = {
      currency: p.currency,
      summary: agg,
      standalone,
      diversification: {
        p99: Math.round((sumP99 - agg.percentiles.p99) * 100) / 100,
        p995: Math.round((sumP995 - agg.percentiles.p995) * 100) / 100,
        p99Pct: sumP99 ? Math.round(((sumP99 - agg.percentiles.p99) / sumP99) * 1000) / 10 : 0,
      },
      assumptions: {
        dependence: 'Gaussian copula on the ranks of annual losses',
        correlations: p.correlations,
        unlistedPairs: 'independent',
      },
    };
    const inputs = { portfolioId: id, scenarios: scenarios.map((s) => ({ id: s.id, version: s.version, frequency: s.frequency, magnitude: s.magnitude })), correlations: p.correlations };
    const runId = await this.storeRun(q, actor, { scope: 'portfolio', portfolioId: id, inputs, iterations: input.iterations, seed, results, ms: Date.now() - started });
    return { runId, seed, iterations: input.iterations, engineVersion: ENGINE_VERSION, ...results };
  }

  // ---------- back-testing (QNT-04) ----------

  /**
   * Compares a scenario with what actually happened: net losses (gross less recoveries) booked on
   * incidents linked to the scenario's risk, in the scenario's currency, year by year. Each year's
   * loss is placed in the simulated distribution; years above the chosen confidence level are
   * exceedances, tested with Kupiec's proportion-of-failures test. Event counts are compared with
   * the frequency range as well.
   */
  async backtest(q: Tx, actor: string, id: string, input: z.infer<typeof backtestInput>) {
    await this.authz.assert(q, actor, 'QUANT', 'RUN');
    const s = await this.scenario(q, actor, id);
    const years = await q.query<{ year: number; net: number; events: number }>(
      `WITH y AS (SELECT generate_series($2::int, $3::int) AS year),
            ev AS (
              SELECT i.id, extract(year FROM coalesce(i.occurred_at, i.detected_at))::int AS year,
                     coalesce(sum(l.amount) FILTER (WHERE l.entry_type = 'gross_loss'), 0)
                       - coalesce(sum(l.amount) FILTER (WHERE l.entry_type IN ('recovery', 'insurance_recovery')), 0) AS net
                FROM incident i JOIN incident_link k ON k.tenant_id = i.tenant_id AND k.incident_id = i.id
                JOIN loss_entry l ON l.tenant_id = i.tenant_id AND l.incident_id = i.id
               WHERE k.linked_type = 'risk' AND k.linked_id = $1 AND k.link_role IN ('realised', 'related') AND l.currency = $4
               GROUP BY i.id, year)
       SELECT y.year, coalesce(sum(ev.net) FILTER (WHERE ev.net > 0), 0)::float8 AS net, count(ev.id) FILTER (WHERE ev.net > 0)::int AS events
         FROM y LEFT JOIN ev ON ev.year = y.year GROUP BY y.year ORDER BY y.year`,
      [s.riskId, input.fromYear, input.toYear, s.currency],
    );
    const seed = 20_260_101;
    const sorted = Float64Array.from(simulate(s, 50_000, seed)).sort();
    const threshold = quantile(sorted, input.confidence);
    const rows = years.map((y) => ({ ...y, percentile: Math.round(percentileOf(sorted, y.net) * 1000) / 1000, exceeds: y.net > threshold }));
    const exceedances = rows.filter((r) => r.exceeds).length;
    const test = kupiec(rows.length, exceedances, input.confidence);
    const events = rows.reduce((a, r) => a + r.events, 0);
    const rate = rows.length ? events / rows.length : 0;
    const f = s.frequency;
    const frequencyCheck = rate < f.min ? 'below_range' : rate > f.max ? 'above_range' : 'within_range';
    const verdict = test.reject ? (exceedances / rows.length > 1 - input.confidence ? 'underestimates' : 'overestimates') : 'consistent';
    const result = {
      scenarioId: id, currency: s.currency, confidence: input.confidence, threshold, years: rows,
      exceedances, expectedExceedances: Math.round(rows.length * (1 - input.confidence) * 100) / 100, kupiec: test,
      observedEventsPerYear: Math.round(rate * 1000) / 1000, frequencyRange: f, frequencyCheck, verdict,
      caveat: rows.length < 10 ? 'Fewer than 10 years of data: the test has little power, so a "consistent" verdict is weak evidence.' : null,
    };
    await this.audit.record(q, { objectType: 'QUANT_SCENARIO', objectId: id, action: 'update', before: null, after: { backtest: { fromYear: input.fromYear, toYear: input.toYear, verdict, exceedances } } });
    return result;
  }
}

/** QNT-04: the model's own documentation, served with the API so it always matches the code. */
export const MODEL_CARD = {
  engineVersion: ENGINE_VERSION,
  purpose: 'Range-based estimates of annual loss for individual risks and portfolios, shown beside the ordinal likelihood-impact matrix. Not a regulatory capital model.',
  method: [
    'Each simulated year draws an event rate from a PERT distribution over the stated frequency range, then a Poisson number of loss events at that rate.',
    'Each event loss is drawn from a lognormal fitted to the stated 5th and 95th percentiles, or from a PERT over a minimum, most likely and maximum; an optional cap limits single losses.',
    'Annual losses are summed per year; percentiles, the mean of the worst 1% of years and a loss exceedance curve are reported.',
    'Portfolios join scenario results with a Gaussian copula on ranks, using the correlations stated per pair; unlisted pairs are independent.',
  ],
  assumptions: [
    'Events within a year are independent of each other and of their sizes.',
    'Ranges reflect calibrated expert judgement or data, recorded in the scenario rationale and data sources.',
    'Correlation is between annual loss ranks; it does not model events that trigger each other within a year.',
  ],
  limitations: [
    'Tail estimates beyond the 99.9th percentile rest heavily on the shape of the magnitude distribution.',
    'Poisson counts above a rate of 50 use a normal approximation.',
    'Back-testing uses losses booked on incidents linked to the risk in the scenario currency; unlinked or unbooked losses are missed.',
  ],
  reproducibility: 'Every run stores its inputs, a SHA-256 of them, the seed and the engine version; POST /v1/quant/runs/:id/reproduce replays it.',
  validation: 'Unit tests check the samplers against analytic means, the normal CDF against reference values, copula behaviour under correlation, and Kupiec test decisions (src/quant/engine.spec.ts).',
};
