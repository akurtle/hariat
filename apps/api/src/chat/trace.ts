import type { FallbackReason, ParseSource } from "@hariat/shared";
import type { Db } from "../db/client";
import { agentTraces } from "../db/schema";

/**
 * One row per chat request, for latency, fallback and cost analysis.
 * Redacted by construction: there is no field for the message, the history,
 * the search text, the map centre or any place, so none of it can be stored.
 */
export interface ChatTrace {
  traceId: string;
  outcome: "ok" | "no_results" | "error";
  latencyMs: number;
  source?: ParseSource;
  fallbackReason?: FallbackReason;
  searchCount: number;
  resultCount: number;
  failedSearches: number;
  model?: string;
  tokensIn?: number;
  tokensOut?: number;
  promptVersion?: string;
}

export type TraceSink = (trace: ChatTrace) => Promise<void>;

export function createDbTraceSink(db: Db): TraceSink {
  return async (t) => {
    await db.insert(agentTraces).values({
      traceId: t.traceId,
      step: 0,
      kind: "chat",
      // Counts and enums only; see ChatTrace.
      argsRedacted: {
        source: t.source ?? null,
        searchCount: t.searchCount,
        resultCount: t.resultCount,
        failedSearches: t.failedSearches,
      },
      outcome: t.outcome,
      errorCode: t.fallbackReason ?? null,
      latencyMs: Math.round(t.latencyMs),
      model: t.model ?? null,
      tokensIn: t.tokensIn ?? null,
      tokensOut: t.tokensOut ?? null,
      promptVersion: t.promptVersion ?? null,
    });
  };
}
