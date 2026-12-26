import Anthropic from "@anthropic-ai/sdk";
import { FALLBACK_BETA, type Effort } from "../ai/anthropic";
import { OllamaError } from "./ollama";

export interface ModelRequest {
  system: string;
  tools: Anthropic.Beta.BetaTool[];
  messages: Anthropic.Beta.BetaMessageParam[];
  /** This call's share of the turn's time budget. */
  timeoutMs: number;
  /** Aborts the call: the traveller has gone (closed the stream). */
  signal?: AbortSignal;
}

/** One step of the planner: send the conversation, get the next assistant message. */
export type PlannerModel = (req: ModelRequest) => Promise<Anthropic.Beta.BetaMessage>;

export interface AnthropicModelOptions {
  model: string;
  effort: Effort;
  maxTokens: number;
}

const EPHEMERAL = { type: "ephemeral" } as const;

/**
 * The request settings every planner call shares. The warm-up sends exactly these, so the
 * cache entry it writes is the one real calls read (effort is part of the cached prompt).
 */
function base(opts: AnthropicModelOptions, system: string, tools: Anthropic.Beta.BetaTool[]) {
  return {
    model: opts.model,
    // Tools render before the system prompt, so this breakpoint caches both: the part
    // every session shares.
    system: [{ type: "text" as const, text: system, cache_control: EPHEMERAL }],
    tools,
    // Thinking is always on for this model; effort sets how much.
    output_config: { effort: opts.effort },
    // If a safety classifier declines, the API retries on its recommended fallback model.
    betas: [FALLBACK_BETA],
    fallbacks: "default" as const,
  };
}

/** The model is behind this interface so tests and evals can script it. */
export function createAnthropicModel(opts: AnthropicModelOptions): PlannerModel {
  // No SDK retries: a retry would blow the time budget. The loop decides instead.
  const client = new Anthropic({ maxRetries: 0 });
  return ({ system, tools, messages, timeoutMs, signal }) =>
    client.beta.messages.create(
      {
        ...base(opts, system, tools),
        max_tokens: opts.maxTokens,
        messages,
        // A second, moving breakpoint on the latest block: each step of a turn (and the
        // next turn, within 5 minutes) reads the conversation so far from the cache.
        cache_control: EPHEMERAL,
      },
      { timeout: timeoutMs, ...(signal && { signal }) },
    );
}

export interface WarmUpResult {
  ms: number;
  cacheWriteTokens: number;
  cacheReadTokens: number;
}

/**
 * Sends the planner's system prompt and tools with max_tokens 0: nothing is generated, but
 * the API compiles the strict tools' grammar and writes the prompt cache. Without it the first
 * real request after a start (or after the tools change) waits for both, which measured about
 * 8 s on top of a normal call and pushed it past the 10 s budget. See DECISIONS 29.
 */
export async function warmUpModel(
  opts: AnthropicModelOptions,
  system: string,
  tools: Anthropic.Beta.BetaTool[],
  timeoutMs: number,
): Promise<WarmUpResult> {
  const client = new Anthropic({ maxRetries: 0 });
  const started = performance.now();
  // No top-level cache_control: that would key the cache to this placeholder message.
  const res = await client.beta.messages.create(
    {
      ...base(opts, system, tools),
      max_tokens: 0,
      messages: [{ role: "user", content: "warm-up" }],
    },
    { timeout: timeoutMs },
  );
  return {
    ms: Math.round(performance.now() - started),
    cacheWriteTokens: res.usage.cache_creation_input_tokens ?? 0,
    cacheReadTokens: res.usage.cache_read_input_tokens ?? 0,
  };
}

/** True for failures that mean "the model didn't answer in time". */
export const isModelTimeout = (err: unknown) =>
  err instanceof Anthropic.APIConnectionTimeoutError ||
  (err instanceof OllamaError && err.code === "timeout");
