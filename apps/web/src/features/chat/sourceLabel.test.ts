import { describe, expect, it } from "vitest";
import { modelName, sourceLabel } from "./sourceLabel";

describe("sourceLabel", () => {
  it("credits Claude and the data sources only when the AI actually planned", () => {
    const label = sourceLabel({ source: "ai" });
    expect(label).toMatch(/^Planned by Claude/);
    expect(label).toMatch(/OpenStreetMap/);
    expect(label).toMatch(/Google Routes/);
  });

  it("names the local model when Ollama planned it", () => {
    const label = sourceLabel({ source: "ai", plannedBy: "Ollama (qwen3:8b)" });
    expect(label).toMatch(/^Planned by Ollama \(qwen3:8b\)\./);
    expect(label).not.toMatch(/Claude/);
  });

  it("credits Google Maps when the places shown came from Google", () => {
    const place = {
      ref: "p1",
      provider: "google" as const,
      providerId: "x",
      name: "Cafe",
      address: "",
      lat: 0,
      lng: 0,
    };
    const label = sourceLabel({
      source: "ai",
      clarification: { question: "Which?", options: [place] },
    });
    expect(label).toMatch(/Places from Google Maps/);
  });

  it.each([
    ["timeout", /took too long/],
    ["deadline", /took too long/],
    ["step_limit", /couldn’t finish/],
    ["refusal", /declined/],
    ["error", /didn’t respond/],
    ["not_configured", /isn’t set up/],
  ] as const)("explains a %s fallback without claiming AI output", (fallbackReason, pattern) => {
    const label = sourceLabel({ source: "fallback", fallbackReason });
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
