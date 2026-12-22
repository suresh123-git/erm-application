import { HttpStatus, Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { APP_CONFIG, AppConfig, residencyProblem } from '../common/config.js';
import { ApiError, conflict } from '../common/errors.js';
import { newId } from '../common/ids.js';
import { Db, Tx } from '../database/db.service.js';
import { AI_PROVIDER, type ModelProvider } from './provider.js';
import { redact, restoreDeep } from './redact.js';
import { InvalidOutput, TASKS, type TaskName } from './tasks.js';

type Ctx<T extends TaskName> = Parameters<(typeof TASKS)[T]['prompt']>[0];
type Out<T extends TaskName> = ReturnType<(typeof TASKS)[T]['validate']>;

/** The first JSON object in a reply (models sometimes wrap it in a code fence). */
export function parseJson(text: string): unknown {
  const s = text.indexOf('{');
  const e = text.lastIndexOf('}');
  if (s < 0 || e <= s) throw new InvalidOutput('no JSON object in the reply');
  try {
    return JSON.parse(text.slice(s, e + 1));
  } catch {
    throw new InvalidOutput('the reply is not valid JSON');
  }
}

/**
 * The only way the platform reaches a model (AIA-01). It checks that AI is on for the platform,
 * the tenant and the task, that the month's token budget has room and that the model runs in an
 * allowed region; removes personal data from the prompt; calls the model with a timeout; checks
 * the answer against the task's schema and grounding rules (retrying once with the reason); puts
 * personal data back; and logs every call, successful or not, in its own transaction.
 */
@Injectable()
export class AiGateway {
  private readonly log = new Logger(AiGateway.name);
  constructor(
    @Inject(APP_CONFIG) private readonly cfg: AppConfig,
    private readonly db: Db,
    @Optional() @Inject(AI_PROVIDER) private readonly provider: ModelProvider | null,
  ) {}

  get available() {
    return !!this.provider;
  }

  async settings(q: Tx) {
    const t = (await q.one<{ aiEnabled: boolean; aiMonthlyTokenLimit: number; aiDisabledTasks: string[] }>('SELECT ai_enabled, ai_monthly_token_limit, ai_disabled_tasks FROM tenant WHERE id = $1', [q.tenantId]))!;
    const used = (await q.one<{ n: string }>("SELECT coalesce(sum(input_tokens + output_tokens), 0)::text AS n FROM ai_call WHERE created_at >= date_trunc('month', now())"))!.n;
    return {
      platform: this.provider ? { provider: this.provider.id, region: this.provider.region, models: this.provider.models, allowedRegions: this.cfg.AI_ALLOWED_REGIONS.split(',') } : null,
      enabled: t.aiEnabled, monthlyTokenLimit: t.aiMonthlyTokenLimit, disabledTasks: t.aiDisabledTasks, tokensUsedThisMonth: Number(used),
    };
  }

  /** Whether a task can run for this tenant now; throws with the reason when it cannot. */
  async assertUsable(q: Tx, task: TaskName) {
    // A platform without AI configured is a state, not a fault: 409 like the tenant switch.
    if (!this.provider) throw conflict('ai_unavailable', 'AI assistance is not configured on this platform');
    const s = await this.settings(q);
    if (!s.enabled) throw conflict('ai_disabled', 'AI assistance is switched off for this organisation');
    if (s.disabledTasks.includes(task)) throw conflict('ai_task_disabled', `AI assistance for ${task.replace(/_/g, ' ')} is switched off`);
    if (s.tokensUsedThisMonth >= s.monthlyTokenLimit) throw new ApiError(HttpStatus.TOO_MANY_REQUESTS, 'ai_budget_exhausted', "This month's AI budget is used up");
    const residency = residencyProblem(this.provider.region, [this.provider.models.standard, this.provider.models.fast], this.cfg.AI_ALLOWED_REGIONS);
    if (residency && this.provider.id !== 'stub') throw new ApiError(HttpStatus.SERVICE_UNAVAILABLE, 'ai_residency', residency);
  }

  async run<T extends TaskName>(q: Tx, user: string, task: T, context: Ctx<T>, purpose: { type: string; id: string }): Promise<{ output: Out<T>; callId: string; model: string }> {
    await this.assertUsable(q, task);
    const def = TASKS[task] as unknown as { tier: 'fast' | 'standard'; maxTokens: number; system: string; prompt(c: unknown): string; schema: { parse(v: unknown): unknown }; validate(o: unknown, c: unknown): unknown };
    const provider = this.provider!;
    const model = provider.models[def.tier];
    const people = (await q.query<{ name: string }>("SELECT name FROM app_user WHERE status = 'active'")).map((u) => u.name);
    const red = redact(def.prompt(context), people);
    let prompt = red.text;
    let lastError = '';
    for (let attempt = 0; attempt < 2; attempt++) {
      const callId = newId();
      const started = Date.now();
      let text = '';
      let usage = { inputTokens: 0, outputTokens: 0 };
      try {
        const res = await provider.complete({ model, system: def.system, prompt, maxTokens: def.maxTokens, temperature: 0, task, context }, AbortSignal.timeout(this.cfg.AI_TIMEOUT_MS));
        text = res.text;
        usage = res;
        const parsed = restoreDeep(def.schema.parse(parseJson(text)), red.map);
        const output = def.validate(parsed, context) as Out<T>;
        await this.record(q, user, { id: callId, task, purpose, model, prompt, response: text, redactions: red.count, usage, ms: Date.now() - started, status: 'ok' });
        return { output, callId, model };
      } catch (err) {
        const invalid = err instanceof InvalidOutput || (err as { name?: string }).name === 'ZodError';
        lastError = invalid ? (err as Error).message.slice(0, 500) : `model call failed: ${(err as Error).message}`.slice(0, 500);
        await this.record(q, user, { id: callId, task, purpose, model, prompt, response: text || null, redactions: red.count, usage, ms: Date.now() - started, status: invalid ? 'invalid_output' : 'error', error: lastError });
        if (!invalid) {
          this.log.warn(`AI call failed (${task}): ${lastError}`);
          throw new ApiError(HttpStatus.BAD_GATEWAY, 'ai_failed', 'The AI service did not answer; try again later');
        }
        prompt = `${red.text}\n\nYour previous reply was rejected: ${lastError}. Answer again, following the rules exactly.`;
      }
    }
    throw new ApiError(HttpStatus.UNPROCESSABLE_ENTITY, 'ai_unusable_answer', `The AI answer could not be used (${lastError}); nothing was suggested`);
  }

  /** Logged in a separate transaction, so a failed request still leaves its record. */
  private record(q: Tx, user: string, c: { id: string; task: string; purpose: { type: string; id: string }; model: string; prompt: string; response: string | null; redactions: number; usage: { inputTokens: number; outputTokens: number }; ms: number; status: string; error?: string }) {
    return this.db.txAs(q.tenantId!, user, (t) =>
      t.query(
        `INSERT INTO ai_call (tenant_id, id, task, purpose_type, purpose_id, provider, model, region, prompt_redacted, response, redactions, input_tokens, output_tokens, latency_ms, status, error, user_id)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17)`,
        [q.tenantId, c.id, c.task, c.purpose.type, c.purpose.id, this.provider!.id, c.model, this.provider!.region, c.prompt, c.response, c.redactions, c.usage.inputTokens, c.usage.outputTokens, c.ms, c.status, c.error ?? null, user],
      ),
    );
  }
}
