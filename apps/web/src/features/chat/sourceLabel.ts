import type { PlanResponse } from "@hariat/shared";

/**
 * Says who planned the answer and where its data came from, so a fallback is
 * never presented as AI output.
 */
export function sourceLabel(
  r: Pick<PlanResponse, "source" | "plannedBy" | "fallbackReason" | "proposal" | "clarification">,
): string {
  if (r.source === "ai") {
    const places = [...(r.proposal?.stops ?? []), ...(r.clarification?.options ?? [])];
    // Attribution follows the data actually shown.
    const from = places.some((p) => p.provider === "google") ? "Google Maps" : "OpenStreetMap";
    // The server names the model that planned it; older servers didn't, and only had Claude.
    return `Planned by ${r.plannedBy ?? "Claude"}. Places from ${from}; routes and times from Google Routes.`;
  }
  switch (r.fallbackReason) {
    case "timeout":
    case "deadline":
      return "The AI planner took too long, so nothing was planned.";
    case "step_limit":
      return "The AI planner couldn’t finish, so nothing was planned.";
    case "refusal":
      return "The AI planner declined this request.";
    case "error":
      return "The AI planner didn’t respond, so nothing was planned.";
    default:
      return "The AI planner isn’t set up on this server.";
  }
}

/** The step list's name for a model call: "Ollama (qwen3:4b)" → "Ollama"; "Model" if unknown. */
export const modelName = (plannedBy: string | undefined) =>
  plannedBy?.replace(/\s*\(.*\)$/, "") || "Model";
