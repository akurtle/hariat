import type Anthropic from "@anthropic-ai/sdk";
import type { ModelRequest, PlannerModel } from "./model";

/**
 * The planner on a local model served by Ollama (`MODEL_PROVIDER=ollama`).
 *
 * The planner loop speaks Anthropic's message format: content blocks, `tool_use` and
 * `tool_result`. This adapter translates that to Ollama's `/api/chat` and the reply back,
 * so the loop, the plan checks, the solver and the confirmation step run unchanged. What
 * Ollama doesn't have is dropped: prompt caching, effort, refusal fallbacks and strict tool
 * grammars. Without strict tools the model's arguments aren't constrained, so every call
 * relies on the server-side argument validation that already runs on each tool call.
 * See DECISIONS 10.
 */

export interface OllamaModelOptions {
  /** Base URL of the Ollama server, e.g. http://localhost:11434. */
  baseUrl: string;
  /** A model with tool calling, as `ollama list` names it, e.g. "qwen3:8b". */
  model: string;
  /** Most tokens to generate per call (Ollama's num_predict). */
  maxTokens: number;
  /** Ollama's `think` flag; left out when undefined, since some models reject it. */
  think?: boolean;
  /** How long Ollama keeps the model loaded after a call, e.g. "30m". */
  keepAlive: string;
  /**
   * Context window, tokens (Ollama's num_ctx). Ollama's default (4,096 on many installs)
   * is smaller than the planner's system prompt and tools, and Ollama drops the overflow
   * without an error, so the model would never see some instructions or tools.
   */
  numCtx: number;
  /** Tests pass a fake. */
  fetch?: typeof fetch;
}

/** A message in Ollama's chat format. */
export interface OllamaMessage {
  role: "system" | "user" | "assistant" | "tool";
  content: string;
  tool_calls?: { function: { name: string; arguments: Record<string, unknown> } }[];
  /** On a tool result: which tool it answers (Ollama has no call ids). */
  tool_name?: string;
}

interface OllamaTool {
  type: "function";
  function: { name: string; description: string; parameters: unknown };
}

/** The parts of an Ollama /api/chat reply the planner uses, checked. */
export function parseOllamaReply(body: unknown) {
  const b = body as {
    model?: unknown;
    message?: { content?: unknown; tool_calls?: unknown };
    done_reason?: unknown;
    prompt_eval_count?: unknown;
    eval_count?: unknown;
  };
  if (!b || typeof b !== "object" || !b.message || typeof b.message !== "object") {
    throw new OllamaError("Ollama sent a reply without a message", "bad_reply");
  }
  const calls = Array.isArray(b.message.tool_calls) ? b.message.tool_calls : [];
  return {
    model: typeof b.model === "string" ? b.model : "",
    content: typeof b.message.content === "string" ? b.message.content : "",
    toolCalls: calls.map((c: unknown) => {
      const fn = (c as { function?: { name?: unknown; arguments?: unknown } }).function;
      return { name: typeof fn?.name === "string" ? fn.name : "", arguments: fn?.arguments };
    }),
    doneReason: typeof b.done_reason === "string" ? b.done_reason : "",
    inputTokens: typeof b.prompt_eval_count === "number" ? b.prompt_eval_count : 0,
    outputTokens: typeof b.eval_count === "number" ? b.eval_count : 0,
  };
}

export type OllamaReply = ReturnType<typeof parseOllamaReply>;

/** A failed Ollama call. `code` is safe to log; the message never holds conversation text. */
export class OllamaError extends Error {
  override name = "OllamaError";
  constructor(
    message: string,
    readonly code: "unreachable" | "http" | "bad_reply" | "bad_tool_call" | "timeout",
    readonly status?: number,
  ) {
    super(message);
  }
}

/** Ollama's own words when its parser can't read the tool call a model wrote. */
const UNREADABLE_CALL = /expected element type|XML syntax error|tool call/i;

/**
 * Sent with the one retry after an unreadable tool call. It names the slip seen on qwen3.5:9b
 * ("=draft_plan>" for "<function=draft_plan>"); the same request without it, or with a vaguer
 * note, mostly fails the same way again (DECISIONS 10).
 */
export const BAD_TOOL_CALL_NOTE =
  "[Your last tool call could not be read, so nothing ran: its opening tag was incomplete. " +
  "Write the call again, with the full opening tag <function=NAME> on the line after " +
  "<tool_call>, for example <function=draft_plan>.]";

/** The tools as Ollama function definitions: the same names, descriptions and schemas. */
export function toOllamaTools(tools: Anthropic.Beta.BetaTool[]): OllamaTool[] {
  return tools.map((t) => ({
    type: "function",
    function: { name: t.name, description: t.description ?? "", parameters: t.input_schema },
  }));
}

const textOf = (content: string | { type: string; text?: string }[] | undefined): string =>
  typeof content === "string"
    ? content
    : (content ?? []).flatMap((b) => (b.type === "text" && b.text ? [b.text] : [])).join("\n");

/**
 * The conversation in Ollama's format. Thinking blocks are dropped (they belong to the model
 * that wrote them); each tool result becomes a `tool` message named after the call it answers,
 * in the order of the calls.
 */
export function toOllamaMessages(
  system: string,
  messages: Anthropic.Beta.BetaMessageParam[],
): OllamaMessage[] {
  const out: OllamaMessage[] = [{ role: "system", content: system }];
  const toolNames = new Map<string, string>();
  for (const m of messages) {
    if (typeof m.content === "string") {
      out.push({ role: m.role, content: m.content });
      continue;
    }
    const blocks = m.content ?? [];
    if (m.role === "assistant") {
      const text: string[] = [];
      const calls: NonNullable<OllamaMessage["tool_calls"]> = [];
      for (const b of blocks) {
        if (b.type === "text") text.push(b.text);
        else if (b.type === "tool_use") {
          toolNames.set(b.id, b.name);
          calls.push({
            function: { name: b.name, arguments: (b.input ?? {}) as Record<string, unknown> },
          });
        }
      }
      out.push({
        role: "assistant",
        content: text.join("\n\n"),
        ...(calls.length && { tool_calls: calls }),
      });
      continue;
    }
    const text: string[] = [];
    for (const b of blocks) {
      if (b.type === "tool_result") {
        const body = textOf(b.content as Parameters<typeof textOf>[0]);
        out.push({
          role: "tool",
          content: b.is_error ? `Error: ${body}` : body,
          ...(toolNames.has(b.tool_use_id) && { tool_name: toolNames.get(b.tool_use_id)! }),
        });
      } else if (b.type === "text") text.push(b.text);
    }
    if (text.length) out.push({ role: "user", content: text.join("\n\n") });
  }
  return out;
}

/**
 * Tool arguments as an object. Some models send them as a JSON string; anything that doesn't
 * parse to an object is passed on as is, and the tool's own validation rejects it.
 */
function argumentsOf(raw: unknown): unknown {
  if (typeof raw !== "string") return raw ?? {};
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    return raw;
  }
}

let callCounter = 0;

/** Ollama's reply as the assistant message the planner loop reads. */
export function fromOllamaReply(reply: OllamaReply, model: string): Anthropic.Beta.BetaMessage {
  const content: Anthropic.Beta.BetaContentBlock[] = [];
  const text = reply.content.trim();
  if (text) content.push({ type: "text", text, citations: null });
  for (const call of reply.toolCalls) {
    // Ollama has no call ids; the loop needs one to pair each result with its call.
    content.push({
      type: "tool_use",
      id: `toolu_ollama_${Date.now().toString(36)}_${(callCounter++).toString(36)}`,
      name: call.name,
      input: argumentsOf(call.arguments),
    });
  }
  return {
    id: `msg_ollama_${Date.now().toString(36)}`,
    type: "message",
    role: "assistant",
    model: reply.model || model,
    content,
    stop_reason: reply.toolCalls.length
      ? "tool_use"
      : reply.doneReason === "length"
        ? "max_tokens"
        : "end_turn",
    stop_sequence: null,
    stop_details: null,
    container: null,
    context_management: null,
    diagnostics: null,
    usage: {
      input_tokens: reply.inputTokens,
      output_tokens: reply.outputTokens,
      cache_creation: null,
      cache_creation_input_tokens: 0,
      cache_read_input_tokens: 0,
      fallback_credit: null,
      inference_geo: null,
      iterations: null,
      output_tokens_details: null,
      server_tool_use: null,
      service_tier: null,
      speed: null,
    },
  };
}

/** POSTs to Ollama with a timeout, turning every failure into an OllamaError. */
async function post(
  opts: OllamaModelOptions,
  path: string,
  body: unknown,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<unknown> {
  const timeout = AbortSignal.timeout(timeoutMs);
  const doFetch = opts.fetch ?? fetch;
  let res: Response;
  try {
    res = await doFetch(new URL(path, opts.baseUrl), {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
      signal: signal ? AbortSignal.any([timeout, signal]) : timeout,
    });
  } catch (err) {
    if (timeout.aborted) throw new OllamaError("Ollama didn't answer in time", "timeout");
    if (signal?.aborted) throw err;
    throw new OllamaError(`Can't reach Ollama at ${opts.baseUrl}`, "unreachable");
  }
  if (!res.ok) {
    // Ollama's error body names the problem ("model 'x' not found"); keep it short.
    const detail = await res.text().then(
      (t) => t.slice(0, 200),
      () => "",
    );
    throw new OllamaError(
      `Ollama answered ${res.status}: ${detail}`,
      res.status === 500 && UNREADABLE_CALL.test(detail) ? "bad_tool_call" : "http",
      res.status,
    );
  }
  try {
    return (await res.json()) as unknown;
  } catch {
    if (timeout.aborted) throw new OllamaError("Ollama didn't answer in time", "timeout");
    throw new OllamaError("Ollama sent a reply that isn't JSON", "bad_reply");
  }
}

/** The planner model on Ollama. */
export function createOllamaModel(opts: OllamaModelOptions): PlannerModel {
  return async ({ system, tools, messages, timeoutMs, signal }: ModelRequest) => {
    const body = await post(
      opts,
      "/api/chat",
      {
        model: opts.model,
        messages: toOllamaMessages(system, messages),
        tools: toOllamaTools(tools),
        stream: false,
        keep_alive: opts.keepAlive,
        options: { num_predict: opts.maxTokens, num_ctx: opts.numCtx },
        ...(opts.think !== undefined && { think: opts.think }),
      },
      timeoutMs,
      signal,
    );
    return fromOllamaReply(parseOllamaReply(body), opts.model);
  };
}

/**
 * Loads the model into memory, so the first planner turn doesn't wait for it: a chat call
 * with no messages loads the model and returns at once. Loading a model from disk can take
 * many seconds, longer than a turn's whole budget.
 */
export async function warmUpOllama(
  opts: OllamaModelOptions,
  timeoutMs: number,
): Promise<{ ms: number }> {
  const started = performance.now();
  await post(
    opts,
    "/api/chat",
    // The same num_ctx as the turns, or Ollama reloads the model on the first one.
    {
      model: opts.model,
      messages: [],
      keep_alive: opts.keepAlive,
      options: { num_ctx: opts.numCtx },
    },
    timeoutMs,
  );
  return { ms: Math.round(performance.now() - started) };
}
