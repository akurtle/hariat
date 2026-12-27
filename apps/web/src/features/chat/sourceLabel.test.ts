import { describe, expect, it } from "vitest";
import type { PlanStep } from "@hariat/shared";
import { modelName, sourceLabel } from "./sourceLabel";

const place = (provider: "google" | "photon") => ({
  ref: "p1",
  provider,
  providerId: "x",
  name: "Cafe",
  address: "",
  lat: 0,
  lng: 0,
});
const tool = (name: string, ok = true): PlanStep => ({
  kind: "tool",
  name,
  ok,
  detail: "",
  latencyMs: 5,
});
const ask = (provider: "google" | "photon") => ({
  question: "Which?",
  options: [place(provider)],
});

describe("sourceLabel", () => {
  it("credits only the data the answer used", () => {
    // A plain question back: no places, no routes.
    expect(sourceLabel({ source: "ai", plannedBy: "Claude", steps: [] })).toBe(
      "Planned by Claude.",
    );
    expect(
      sourceLabel({ source: "ai", steps: [tool("optimize_trip")], clarification: ask("photon") }),
    ).toBe(
      "Planned by the AI planner. Places from OpenStreetMap; routes and times from Google Routes.",
    );
  });

  it("doesn't credit Google Routes for a routing call that failed", () => {
    const label = sourceLabel({ source: "ai", steps: [tool("compute_route", false)] });
    expect(label).not.toMatch(/Google Routes/);
  });

  it("names the local model when Ollama planned it", () => {
    const label = sourceLabel({ source: "ai", plannedBy: "Ollama (qwen3:8b)", steps: [] });
    expect(label).toMatch(/^Planned by Ollama \(qwen3:8b\)\./);
    expect(label).not.toMatch(/Claude/);
  });

  it("credits Google Maps when the places shown came from Google", () => {
    const label = sourceLabel({ source: "ai", steps: [], clarification: ask("google") });
    expect(label).toMatch(/Places from Google Maps/);
  });

  it.each([
    ["timeout", /took too long/],
    ["deadline", /took too long/],
    ["step_limit", /couldn’t finish/],
    ["budget", /allowance is used up/],
    ["refusal", /declined/],
    ["error", /is unavailable/],
    ["not_configured", /isn’t set up/],
  ] as const)("explains a %s fallback without claiming AI output", (fallbackReason, pattern) => {
    const label = sourceLabel({ source: "fallback", fallbackReason, steps: [] });
    expect(label).toMatch(pattern);
    expect(label).not.toMatch(/Planned by/);
  });
});

describe("modelName", () => {
  it("names the model in the step list by provider, never assuming Claude", () => {
    expect(modelName("Ollama (qwen3:4b)")).toBe("Ollama");
    expect(modelName("Claude")).toBe("Claude");
    expect(modelName(undefined)).toBe("Model");
  });
});
