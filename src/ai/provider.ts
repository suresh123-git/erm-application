import { BedrockRuntimeClient, ConverseCommand } from '@aws-sdk/client-bedrock-runtime';
import type { AppConfig } from '../common/config.js';
import { TASKS, type TaskName } from './tasks.js';

export interface CompletionRequest {
  model: string;
  system: string;
  prompt: string;
  maxTokens: number;
  temperature: number;
  task: string;
  /** Structured input; only the local stub reads it, so its answers can be deterministic. */
  context: unknown;
}
export interface Completion { text: string; inputTokens: number; outputTokens: number }

export interface ModelProvider {
  readonly id: 'stub' | 'bedrock';
  readonly region: string;
  readonly models: { standard: string; fast: string };
  complete(req: CompletionRequest, signal: AbortSignal): Promise<Completion>;
}
export const AI_PROVIDER = Symbol('AI_PROVIDER');

/** Amazon Bedrock through the Converse API, in one region. Credentials come from the task role. */
export class BedrockProvider implements ModelProvider {
  readonly id = 'bedrock' as const;
  private readonly client: BedrockRuntimeClient;
  constructor(readonly region: string, readonly models: { standard: string; fast: string }) {
    this.client = new BedrockRuntimeClient({ region });
  }
  async complete(req: CompletionRequest, signal: AbortSignal): Promise<Completion> {
    const out = await this.client.send(
      new ConverseCommand({
        modelId: req.model,
        system: [{ text: req.system }],
        messages: [{ role: 'user', content: [{ text: req.prompt }] }],
        inferenceConfig: { maxTokens: req.maxTokens, temperature: req.temperature },
      }),
      { abortSignal: signal },
    );
    const text = (out.output?.message?.content ?? []).map((c) => ('text' in c ? c.text : '')).join('');
    return { text, inputTokens: out.usage?.inputTokens ?? 0, outputTokens: out.usage?.outputTokens ?? 0 };
  }
}

/**
 * A local, deterministic stand-in for a model (development and tests). It answers each task from
 * the structured context with simple word overlap. Tests can queue raw replies to check how the
 * gateway handles malformed or made-up answers.
 */
export class StubProvider implements ModelProvider {
  readonly id = 'stub' as const;
  readonly region: string;
  readonly models = { standard: 'stub-standard', fast: 'stub-fast' };
  readonly queue: string[] = [];
  readonly seen: CompletionRequest[] = [];
  private answer: (task: string, context: unknown) => unknown = () => ({});
  constructor(region: string) {
    this.region = region;
  }
  use(answer: (task: string, context: unknown) => unknown) {
    this.answer = answer;
  }
  async complete(req: CompletionRequest): Promise<Completion> {
    this.seen.push(req);
    const text = this.queue.length ? this.queue.shift()! : JSON.stringify(this.answer(req.task, req.context));
    return { text, inputTokens: Math.ceil(req.prompt.length / 4), outputTokens: Math.ceil(text.length / 4) };
  }
}

export function providerFactory(c: AppConfig): ModelProvider | null {
  if (c.AI_PROVIDER === 'bedrock') return new BedrockProvider(c.AI_BEDROCK_REGION, { standard: c.AI_MODEL_STANDARD!, fast: c.AI_MODEL_FAST! });
  if (c.AI_PROVIDER === 'stub') {
    const p = new StubProvider(c.AI_BEDROCK_REGION);
    p.use((task, ctx) => (TASKS[task as TaskName] as { stub(c: unknown): unknown }).stub(ctx));
    return p;
  }
  return null;
}
