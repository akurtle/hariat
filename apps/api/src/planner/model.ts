import Anthropic from "@anthropic-ai/sdk";

export interface ModelRequest {
  system: string;
  tools: Anthropic.Beta.BetaTool[];
  messages: Anthropic.Beta.BetaMessageParam[];
  /** This call's share of the turn's time budget. */
  timeoutMs: number;
}

/** One step of the planner: send the conversation, get the next assistant message. */
export type PlannerModel = (req: ModelRequest) => Promise<Anthropic.Beta.BetaMessage>;

export interface AnthropicModelOptions {
  model: string;
  effort: "low" | "medium" | "high" | "xhigh" | "max";
  maxTokens: number;
}

/** The model is behind this interface so tests and evals can script it. */
export function createAnthropicModel(opts: AnthropicModelOptions): PlannerModel {
  // No SDK retries: a retry would blow the time budget. The loop decides instead.
  const client = new Anthropic({ maxRetries: 0 });
  return ({ system, tools, messages, timeoutMs }) =>
    client.beta.messages.create(
      {
        model: opts.model,
        max_tokens: opts.maxTokens,
        system,
        tools,
        messages,
        // Thinking is always on for this model; effort sets how much.
        output_config: { effort: opts.effort },
        // If a safety classifier declines, the API retries on its recommended fallback model.
        betas: ["server-side-fallback-2026-07-01"],
        fallbacks: "default",
      },
      { timeout: timeoutMs },
    );
}

/** True for failures that mean "the model didn't answer in time". */
export const isModelTimeout = (err: unknown) => err instanceof Anthropic.APIConnectionTimeoutError;
