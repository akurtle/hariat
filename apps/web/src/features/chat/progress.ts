import type { PlanProgress } from "./api";

/** What a planner turn is doing right now, for the line under the typing dots. */
export interface Progress {
  /** "Searching nearby places", or "Thinking" between tool calls. */
  activity: string;
  /** Model and tool calls finished so far. */
  done: number;
  failed: number;
}

const ACTIVITY: Record<string, string> = {
  draft_plan: "Writing the plan",
  geocode_place: "Finding the place",
  search_nearby_places: "Searching nearby places",
  compute_route: "Working out the route",
  estimate_stop_duration: "Estimating time at each stop",
  optimize_trip: "Comparing options",
  ask_clarification: "Preparing a question",
  save_trip: "Preparing the trip",
  offer_preference: "Noting your preference",
};

const labelOf = (kind: "model" | "tool", name?: string) =>
  kind === "model" ? "Thinking" : (ACTIVITY[name ?? ""] ?? "Working");

/**
 * Folds the turn's events into the latest activity still running. Several tool
 * calls can run at once; the one started last is shown.
 */
export function progressOf(events: PlanProgress[]): Progress {
  const running: string[] = [];
  let done = 0;
  let failed = 0;
  for (const e of events) {
    if (e.type === "start") {
      running.push(labelOf(e.kind, e.name));
      continue;
    }
    done++;
    if (!e.step.ok) failed++;
    const i = running.lastIndexOf(labelOf(e.step.kind, e.step.name));
    if (i >= 0) running.splice(i, 1);
  }
  return { activity: running.at(-1) ?? (events.length ? "Thinking" : "Starting"), done, failed };
}
