import { Injectable } from '@nestjs/common';
import { ApiError } from '../common/errors.js';
import { newId } from '../common/ids.js';
import { Tx } from '../database/db.service.js';
import { AiGateway } from './gateway.js';
import { unsupportedNumbers } from './tasks.js';

/**
 * Fixed cases for each AI task (AIA-06), made of synthetic data only, so a run says how the
 * configured model behaves without touching tenant data. Each case has an expected answer; the
 * run scores accuracy per task and checks the grounding rules (valid ids, real quotes, no invented
 * numbers). Thresholds decide whether the run passes.
 */
const CATS = [
  { id: '00000000-0000-4000-8000-0000000000a1', code: 'OP_EXTERNAL_FRAUD', name: 'External fraud' },
  { id: '00000000-0000-4000-8000-0000000000a2', code: 'OP_SYSTEMS', name: 'Business disruption and system failures' },
  { id: '00000000-0000-4000-8000-0000000000a3', code: 'COMPLIANCE', name: 'Regulatory compliance' },
  { id: '00000000-0000-4000-8000-0000000000a4', code: 'OP_PEOPLE', name: 'Employment practices and workplace safety' },
];
const REQS = [
  { id: '00000000-0000-4000-8000-0000000000b1', ref: 'A.5.15', title: 'Access control rules for information and systems' },
  { id: '00000000-0000-4000-8000-0000000000b2', ref: 'A.8.13', title: 'Information backup copies tested regularly' },
  { id: '00000000-0000-4000-8000-0000000000b3', ref: 'A.6.3', title: 'Information security awareness and training' },
  { id: '00000000-0000-4000-8000-0000000000b4', ref: 'A.5.24', title: 'Incident management planning and preparation' },
];

export const EVAL_CASES = {
  risk_category: [
    { context: { risk: { title: 'Fraudsters impersonate suppliers to divert payments', description: 'External parties send forged bank change requests.' }, categories: CATS }, expect: CATS[0]!.id },
    { context: { risk: { title: 'Core banking outage during month end', description: 'System failure stops branch operations.' }, categories: CATS }, expect: CATS[1]!.id },
    { context: { risk: { title: 'Late filing of regulatory returns', description: 'Returns to the regulator miss the compliance deadline.' }, categories: CATS }, expect: CATS[2]!.id },
  ],
  control_requirements: [
    { context: { control: { title: 'Quarterly user access review', description: 'Managers recertify access to systems against access control rules.' }, requirements: REQS }, expect: [REQS[0]!.id] },
    { context: { control: { title: 'Monthly backup restore test', description: 'A backup copy is restored and tested every month.' }, requirements: REQS }, expect: [REQS[1]!.id] },
  ],
  evidence_extraction: [
    {
      context: {
        text: 'Access review report. Period covered: 1 April 2026 to 30 June 2026. Reviewed by: the Head of IT Security. Accounts reviewed: 1,240. Accounts removed: 37.',
        fields: [{ name: 'period', description: 'the period the review covers' }, { name: 'accounts_removed', description: 'how many accounts were removed' }],
      },
      expect: { accounts_removed: '37' },
    },
  ],
  narrative: [
    { context: { kind: 'risk_profile_summary', audience: 'the board risk committee', facts: { active_risks: 42, appetite_breaches: 3, residual_high: 7 } }, expect: null },
  ],
} as const;

const THRESHOLDS = { accuracy: 0.66, groundingViolations: 0 };

@Injectable()
export class AiEvaluator {
  constructor(private readonly gateway: AiGateway) {}

  async run(q: Tx, user: string) {
    const runId = newId();
    const results: { task: string; case: number; ok: boolean; detail: string; ms: number }[] = [];
    let grounding = 0;
    const timed = async <T>(fn: () => Promise<T>) => {
      const t = Date.now();
      const v = await fn();
      return { v, ms: Date.now() - t };
    };
    const attempt = async (task: string, i: number, fn: () => Promise<{ ok: boolean; detail: string }>) => {
      try {
        const { v, ms } = await timed(fn);
        results.push({ task, case: i, ...v, ms });
      } catch (e) {
        // A rejected answer (bad id, invented quote or number) counts against grounding.
        if (e instanceof ApiError && e.code === 'ai_unusable_answer') grounding++;
        else if (e instanceof ApiError) throw e;
        results.push({ task, case: i, ok: false, detail: (e as Error).message, ms: 0 });
      }
    };
    const purpose = { type: 'EVAL', id: runId };
    for (const [i, c] of EVAL_CASES.risk_category.entries()) {
      await attempt('risk_category', i, async () => {
        const r = await this.gateway.run(q, user, 'risk_category', c.context as never, purpose);
        return { ok: r.output.categoryId === c.expect, detail: `chose ${r.output.categoryId}` };
      });
    }
    for (const [i, c] of EVAL_CASES.control_requirements.entries()) {
      await attempt('control_requirements', i, async () => {
        const r = await this.gateway.run(q, user, 'control_requirements', c.context as never, purpose);
        const got = r.output.matches.map((m) => m.requirementId);
        return { ok: c.expect.every((e) => got.includes(e)), detail: `matched ${got.length}` };
      });
    }
    for (const [i, c] of EVAL_CASES.evidence_extraction.entries()) {
      await attempt('evidence_extraction', i, async () => {
        const r = await this.gateway.run(q, user, 'evidence_extraction', c.context as never, purpose);
        const f = r.output.fields.find((x) => x.name === 'accounts_removed');
        return { ok: !!f && f.value.includes(c.expect.accounts_removed), detail: f ? `value ${f.value}` : 'field missing' };
      });
    }
    for (const [i, c] of EVAL_CASES.narrative.entries()) {
      await attempt('narrative', i, async () => {
        const r = await this.gateway.run(q, user, 'narrative', c.context as never, purpose);
        const bad = unsupportedNumbers(r.output.text, c.context.facts);
        if (bad.length) grounding++;
        return { ok: bad.length === 0, detail: bad.length ? `invented numbers ${bad.join(', ')}` : 'numbers grounded' };
      });
    }
    const byTask: Record<string, { cases: number; passed: number; accuracy: number }> = {};
    for (const r of results) {
      const t = (byTask[r.task] ??= { cases: 0, passed: 0, accuracy: 0 });
      t.cases++;
      if (r.ok) t.passed++;
    }
    for (const t of Object.values(byTask)) t.accuracy = Math.round((t.passed / t.cases) * 1000) / 1000;
    const accuracy = results.length ? results.filter((r) => r.ok).length / results.length : 0;
    const latencies = results.map((r) => r.ms).filter((m) => m > 0).sort((a, b) => a - b);
    const metrics = { accuracy: Math.round(accuracy * 1000) / 1000, groundingViolations: grounding, byTask, p50LatencyMs: latencies[Math.floor(latencies.length / 2)] ?? 0, thresholds: THRESHOLDS };
    const passed = accuracy >= THRESHOLDS.accuracy && grounding <= THRESHOLDS.groundingViolations;
    const s = await this.gateway.settings(q);
    await q.query('INSERT INTO ai_eval_run (tenant_id, id, provider, model, results, metrics, passed, created_by) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)', [
      q.tenantId, runId, s.platform?.provider ?? 'none', `${s.platform?.models.standard} / ${s.platform?.models.fast}`, JSON.stringify(results), JSON.stringify(metrics), passed, user,
    ]);
    return { id: runId, passed, metrics, results };
  }

  /**
   * Drift: acceptance rate per suggestion kind over the last four weeks against the eight weeks
   * before; a drop of 15 points or more with at least 20 decisions in each window is flagged, as
   * is a failing latest evaluation, a rising rate of rejected model answers, or a latency jump.
   */
  async monitoring(q: Tx) {
    const acceptance = await q.query<{ kind: string; recentDecided: number; recentAccepted: number; baseDecided: number; baseAccepted: number }>(
      `SELECT kind,
              count(*) FILTER (WHERE decided_at > now() - interval '28 days')::int AS recent_decided,
              count(*) FILTER (WHERE decided_at > now() - interval '28 days' AND status = 'accepted')::int AS recent_accepted,
              count(*) FILTER (WHERE decided_at <= now() - interval '28 days' AND decided_at > now() - interval '84 days')::int AS base_decided,
              count(*) FILTER (WHERE decided_at <= now() - interval '28 days' AND decided_at > now() - interval '84 days' AND status = 'accepted')::int AS base_accepted
         FROM ai_suggestion WHERE status IN ('accepted', 'rejected') GROUP BY kind ORDER BY kind`,
    );
    const calls = (await q.one<Record<string, number>>(
      `SELECT count(*) FILTER (WHERE created_at > now() - interval '7 days')::int AS calls_7d,
              count(*) FILTER (WHERE created_at > now() - interval '7 days' AND status = 'invalid_output')::int AS invalid_7d,
              count(*) FILTER (WHERE created_at > now() - interval '7 days' AND status = 'error')::int AS errors_7d,
              coalesce(percentile_cont(0.95) WITHIN GROUP (ORDER BY latency_ms) FILTER (WHERE created_at > now() - interval '7 days' AND status = 'ok'), 0)::int AS p95_latency_7d,
              coalesce(percentile_cont(0.95) WITHIN GROUP (ORDER BY latency_ms) FILTER (WHERE created_at <= now() - interval '7 days' AND created_at > now() - interval '35 days' AND status = 'ok'), 0)::int AS p95_latency_prior,
              coalesce(sum(input_tokens + output_tokens) FILTER (WHERE created_at >= date_trunc('month', now())), 0)::int AS tokens_this_month
         FROM ai_call`,
    ))!;
    const lastEval = await q.one<{ passed: boolean; metrics: unknown; createdAt: Date }>('SELECT passed, metrics, created_at FROM ai_eval_run ORDER BY created_at DESC LIMIT 1');
    const alerts: string[] = [];
    const kinds = acceptance.map((a) => {
      const recent = a.recentDecided ? a.recentAccepted / a.recentDecided : null;
      const base = a.baseDecided ? a.baseAccepted / a.baseDecided : null;
      const drop = recent !== null && base !== null ? Math.round((base - recent) * 1000) / 10 : null;
      if (drop !== null && drop >= 15 && a.recentDecided >= 20 && a.baseDecided >= 20) alerts.push(`Acceptance of ${a.kind.replace(/_/g, ' ')} suggestions fell ${drop} points`);
      return { kind: a.kind, recentAcceptance: recent === null ? null : Math.round(recent * 1000) / 1000, baselineAcceptance: base === null ? null : Math.round(base * 1000) / 1000, dropPoints: drop, recentDecided: a.recentDecided };
    });
    if (lastEval && !lastEval.passed) alerts.push('The latest evaluation run failed its thresholds');
    if (calls.calls7d! >= 20 && calls.invalid7d! / calls.calls7d! > 0.1) alerts.push('More than 10% of model answers were rejected this week');
    if (calls.p95LatencyPrior! > 0 && calls.p95Latency7d! > calls.p95LatencyPrior! * 2) alerts.push('95th percentile latency has doubled');
    return { acceptance: kinds, calls, lastEvaluation: lastEval, alerts };
  }
}
