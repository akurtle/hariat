import type { ChatResponse } from "@hariat/shared";

const PLACES_CREDIT = "Places from OpenStreetMap.";

/**
 * Says who understood the request and where the places came from, so mocked or
 * degraded answers are never presented as AI output.
 */
export function sourceLabel(r: Pick<ChatResponse, "source" | "fallbackReason">): string {
  if (r.source === "ai") return `Understood by Claude. ${PLACES_CREDIT}`;
  switch (r.fallbackReason) {
    case "timeout":
      return `The AI took too long, so this used basic search. ${PLACES_CREDIT}`;
    case "refusal":
      return `The AI declined, so this used basic search. ${PLACES_CREDIT}`;
    case "error":
      return `The AI didn’t respond, so this used basic search. ${PLACES_CREDIT}`;
    default:
      return `Basic search: the AI isn’t set up. ${PLACES_CREDIT}`;
  }
}
