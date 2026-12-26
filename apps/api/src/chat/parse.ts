import Anthropic from "@anthropic-ai/sdk";
import { betaZodOutputFormat } from "@anthropic-ai/sdk/helpers/beta/zod";
import type { FallbackReason, ParseSource } from "@hariat/shared";
import { z } from "zod";
import { FALLBACK_BETA, type Effort } from "../ai/anthropic";

export interface ParsedRequest {
  reply: string;
  /** Geocoder queries, in the order the user wants to visit them. */
  queries: string[];
  source: ParseSource;
  fallbackReason?: FallbackReason;
  /** Set when Claude answered: the model that replied (may be a fallback) and token counts. */
  usage?: { model: string; tokensIn: number; tokensOut: number };
}

/** Bump when the system prompt or output schema changes, so traces can be compared by version. */
export const PROMPT_VERSION = "parse-v1";

export type Parser = (message: string, history: string[]) => Promise<ParsedRequest>;

export interface BasicParseOptions {
  maxSearches: number;
}

export interface AiParserOptions extends BasicParseOptions {
  model: string;
  effort: Effort;
  maxTokens: number;
  timeoutMs: number;
}

// ---------------------------------------------------------------------------
// Basic parser: no AI. Strips filler phrases and splits "A then B".
// ---------------------------------------------------------------------------

const LEAD_IN =
  /^(?:please\s+|hey\s+|hi\s+)*(?:can you\s+|could you\s+|i want to\s+|i'd like to\s+|i need to\s+)?(?:find(?: me)?|show(?: me)?|search(?: for)?|look for|where(?:'s| is)|take me to|navigate to|directions to|go to|get me to|head to)\s+/i;
const NEAR_ME = /\s*\b(?:near me|nearby|around here|close by)\b\s*/gi;
const SMALL_TALK = /^(?:hi|hello|hey|thanks|thank you|ok|okay|yes|no|help)$/i;

export function basicParse(
  message: string,
  { maxSearches }: BasicParseOptions,
  fallbackReason?: FallbackReason,
): ParsedRequest {
  const queries = message
    .split(/\s*(?:,?\s+and then\s+|,?\s+then\s+|;)\s*/i)
    .map((part) =>
      part
        .replace(LEAD_IN, "")
        .replace(NEAR_ME, " ")
        // Not "the": it's part of names like "The Rooms".
        .replace(/^(?:a|an|some)\s+/i, "")
        .replace(/[?.!]+$/, "")
        .trim(),
    )
    .filter((q) => q.length > 1 && !SMALL_TALK.test(q))
    .slice(0, maxSearches);

  const reply =
    queries.length === 0
      ? "Tell me a place, an address or a kind of spot, like “coffee” or “the library”."
      : `Searching for ${queries.map((q) => `“${q}”`).join(", then ")}.`;

  return { reply, queries, source: "basic", fallbackReason };
}

// ---------------------------------------------------------------------------
// AI parser: Claude reads the request and returns structured searches only.
// It never sees or produces coordinates; the geocoder supplies every place.
// ---------------------------------------------------------------------------

const Intent = z.object({
  reply: z.string(),
  searches: z.array(z.string()),
});

const systemPrompt = (
  maxSearches: number,
) => `You help a traveller find places on a map. Turn their message into geocoder searches.

- searches: short queries a map search box understands: a place name, an address, or a kind of place ("coffee", "pharmacy"). Use at most ${maxSearches}, in the order the traveller wants to visit them. Searches run near the area the traveller is viewing, so drop phrases like "near me".
- reply: one short, friendly sentence saying what you'll look for. If the message names no place, ask what they're looking for and leave searches empty.
- You cannot see search results. Never state coordinates, distances, travel times, traffic, opening hours or any fact about a place.`;

export function createAiParser(opts: AiParserOptions): Parser {
  // One attempt within the time budget, then the basic parser takes over.
  const client = new Anthropic({ timeout: opts.timeoutMs, maxRetries: 0 });
  const system = systemPrompt(opts.maxSearches);
  const fallback = (message: string, reason: FallbackReason) => basicParse(message, opts, reason);

  return async (message, history) => {
    const context = history.length
      ? `Earlier messages from the traveller, oldest first:\n${history.map((h) => `- ${h}`).join("\n")}\n\n`
      : "";
    try {
      const response = await client.beta.messages.parse({
        model: opts.model,
        max_tokens: opts.maxTokens,
        // Thinking is always on for current models; effort sets how much.
        output_config: { effort: opts.effort, format: betaZodOutputFormat(Intent) },
        // If a safety classifier declines, the API retries on its recommended fallback model.
        betas: [FALLBACK_BETA],
        fallbacks: "default",
        system,
        messages: [{ role: "user", content: `${context}New message: ${message}` }],
      });

      if (response.stop_reason === "refusal") return fallback(message, "refusal");
      const intent = response.parsed_output;
      if (!intent) return fallback(message, "error");

      const queries = intent.searches
        .map((q) => q.trim())
        .filter(Boolean)
        .slice(0, opts.maxSearches);
      return {
        reply: intent.reply.trim(),
        queries,
        source: "ai",
        usage: {
          model: response.model,
          tokensIn: response.usage.input_tokens,
          tokensOut: response.usage.output_tokens,
        },
      };
    } catch (err) {
      const timedOut = err instanceof Anthropic.APIConnectionTimeoutError;
      // Log the failure kind only, never the user's message.
      console.warn(
        `AI parse failed (${timedOut ? "timeout" : (err as Error).name}); using basic parser`,
      );
      return fallback(message, timedOut ? "timeout" : "error");
    }
  };
}
