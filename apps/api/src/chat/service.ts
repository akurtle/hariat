import type { ChatRequest, ChatResponse, SearchGroup } from "@hariat/shared";
import type { Geocoder } from "./geocode";
import type { Parser } from "./parse";

export type ChatHandler = (req: ChatRequest) => Promise<ChatResponse>;

export function createChatHandler(deps: { parse: Parser; geocode: Geocoder }): ChatHandler {
  return async ({ message, history, center }) => {
    const parsed = await deps.parse(message, history);
    const groups = await Promise.all(
      parsed.queries.map(async (query): Promise<SearchGroup> => {
        try {
          return { query, places: await deps.geocode(query, center) };
        } catch {
          return { query, places: [], failed: true };
        }
      }),
    );
    return {
      reply: parsed.reply,
      source: parsed.source,
      fallbackReason: parsed.fallbackReason,
      groups,
    };
  };
}
