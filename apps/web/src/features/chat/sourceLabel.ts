import type { PlanResponse } from "@hariat/shared";

/** Planner tools that get their numbers from Google Routes. */
const ROUTING_TOOLS: ReadonlySet<string> = new Set(["compute_route", "optimize_trip", "save_trip"]);

/**
 * Says who planned the answer and where its data came from, so a fallback is
 * never presented as AI output.
 */
export function sourceLabel(
  r: Pick<
    PlanResponse,
    "source" | "plannedBy" | "fallbackReason" | "proposal" | "clarification" | "steps"
  >,
): string {
  if (r.source === "ai") {
    const places = [...(r.proposal?.stops ?? []), ...(r.clarification?.options ?? [])];
    // Attribution follows the data actually used: nothing is credited for a plain reply.
    const has = (provider: string) => places.some((p) => p.provider === provider);
    const from = [has("google") && "Google Maps", has("photon") && "OpenStreetMap"].filter(Boolean);
    const routed = r.steps.some((s) => s.ok && s.name && ROUTING_TOOLS.has(s.name));
    const credits = [
      from.length > 0 && `places from ${from.join(" and ")}`,
      routed && "routes and times from Google Routes",
    ].filter((c) => c !== false);
    const sources = credits.join("; ");
    // The server names the model that planned it.
    const planned = `Planned by ${r.plannedBy ?? "the AI planner"}.`;
    return sources ? `${planned} ${sources[0]!.toUpperCase()}${sources.slice(1)}.` : planned;
  }
  switch (r.fallbackReason) {
    case "timeout":
    case "deadline":
      return "The AI planner took too long, so nothing was planned.";
    case "step_limit":
      return "The AI planner couldn’t finish, so nothing was planned.";
    case "budget":
      return "Today’s AI allowance is used up, so nothing was planned.";
    case "refusal":
      return "The AI planner declined this request.";
    case "error":
      return "The AI planner is unavailable, so nothing was planned.";
    default:
      return "The AI planner isn’t set up on this server.";
  }
}

/** The step list's name for a model call: "Ollama (qwen3:4b)" → "Ollama"; "Model" if unknown. */
export const modelName = (plannedBy: string | undefined) =>
  plannedBy?.replace(/\s*\(.*\)$/, "") || "Model";
