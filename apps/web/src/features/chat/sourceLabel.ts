import type { PlanResponse } from "@hariat/shared";

/**
 * Says who planned the answer and where its data came from, so a fallback is
 * never presented as AI output.
 */
export function sourceLabel(r: Pick<PlanResponse, "source" | "fallbackReason">): string {
  if (r.source === "ai") {
    return "Planned by Claude. Places from OpenStreetMap; routes and times from Google Routes.";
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
