import { randomUUID } from "node:crypto";
import { performance } from "node:perf_hooks";
import type { ChatRequest, ChatResponse, SearchGroup } from "@hariat/shared";
import { billable, type Spender, type TokenBudget } from "../ai/budget";
import type { Geocoder } from "./geocode";
import { PROMPT_VERSION, type Parser } from "./parse";
import type { ChatTrace, TraceSink } from "./trace";

export type ChatHandler = (req: ChatRequest, who?: Spender) => Promise<ChatResponse>;

export interface ChatDeps {
  parse: Parser;
  geocode: Geocoder;
  /** Model tokens per person per day; past it, `overBudget` reads the message instead. */
  budget?: { tokens: TokenBudget; overBudget: Parser };
  /** Optional: records one redacted row per request. Never delays or fails the reply. */
  trace?: TraceSink;
}

export function createChatHandler(deps: ChatDeps): ChatHandler {
  const record = (t: ChatTrace) => {
    if (!deps.trace) return;
    deps.trace(t).catch((err: unknown) => {
      console.warn(`trace write failed (${(err as Error).name})`);
    });
  };

  return async ({ message, history, center }, who = {}) => {
    const traceId = randomUUID();
    const started = performance.now();
    try {
      const allowed = (await deps.budget?.tokens.allows(who).catch(() => true)) ?? true;
      const parse = allowed ? deps.parse : deps.budget!.overBudget;
      const parsed = await parse(message, history);
      if (parsed.usage) {
        deps.budget?.tokens.spend(who, billable(parsed.usage)).catch((err: unknown) => {
          console.warn(`token budget not updated (${(err as Error).name})`);
        });
      }
      const groups = await Promise.all(
        parsed.queries.map(async (query): Promise<SearchGroup> => {
          try {
            return { query, places: await deps.geocode(query, center) };
          } catch {
            return { query, places: [], failed: true };
          }
        }),
      );

      const resultCount = groups.reduce((n, g) => n + g.places.length, 0);
      record({
        traceId,
        outcome: resultCount > 0 ? "ok" : "no_results",
        latencyMs: performance.now() - started,
        source: parsed.source,
        fallbackReason: parsed.fallbackReason,
        searchCount: groups.length,
        resultCount,
        failedSearches: groups.filter((g) => g.failed).length,
        model: parsed.usage?.model,
        tokensIn: parsed.usage?.tokensIn,
        tokensOut: parsed.usage?.tokensOut,
        promptVersion: parsed.source === "ai" ? PROMPT_VERSION : undefined,
      });

      return {
        reply: parsed.reply,
        source: parsed.source,
        fallbackReason: parsed.fallbackReason,
        groups,
      };
    } catch (err) {
      record({
        traceId,
        outcome: "error",
        latencyMs: performance.now() - started,
        searchCount: 0,
        resultCount: 0,
        failedSearches: 0,
      });
      throw err;
    }
  };
}
