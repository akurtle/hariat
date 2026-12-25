import { describe, expect, it } from "vitest";
import type { PlanProgress } from "./api";
import { progressOf } from "./progress";

const start = (kind: "model" | "tool", name?: string): PlanProgress => ({
  type: "start",
  kind,
  ...(name && { name }),
});
const step = (kind: "model" | "tool", name?: string, ok = true): PlanProgress => ({
  type: "step",
  step: { kind, ...(name && { name }), ok, detail: "", latencyMs: 1 },
});

describe("progressOf", () => {
  it("starts before anything has happened", () => {
    expect(progressOf([])).toEqual({ activity: "Starting", done: 0, failed: 0 });
  });

  it("shows the call in flight, the latest one when several run at once", () => {
    expect(progressOf([start("model")])).toMatchObject({ activity: "Thinking", done: 0 });
    expect(
      progressOf([
        start("model"),
        step("model"),
        start("tool", "geocode_place"),
        start("tool", "search_nearby_places"),
      ]),
    ).toMatchObject({ activity: "Searching nearby places", done: 1 });
  });

  it("falls back to the earlier call when the latest finishes, and counts failures", () => {
    expect(
      progressOf([
        start("tool", "geocode_place"),
        start("tool", "compute_route"),
        step("tool", "compute_route", false),
      ]),
    ).toEqual({ activity: "Finding the place", done: 1, failed: 1 });
  });

  it("says it's thinking between calls", () => {
    expect(progressOf([start("tool", "draft_plan"), step("tool", "draft_plan")])).toMatchObject({
      activity: "Thinking",
      done: 1,
    });
  });
});
