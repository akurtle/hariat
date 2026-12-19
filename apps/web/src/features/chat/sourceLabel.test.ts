import { describe, expect, it } from "vitest";
import { sourceLabel } from "./sourceLabel";

describe("sourceLabel", () => {
  it("credits Claude only when the AI actually answered", () => {
    expect(sourceLabel({ source: "ai" })).toMatch(/^Understood by Claude/);
  });

  it.each([
    ["timeout", /took too long/],
    ["refusal", /declined/],
    ["error", /didn’t respond/],
    ["not_configured", /isn’t set up/],
  ] as const)("explains a %s fallback as basic search", (fallbackReason, pattern) => {
    const label = sourceLabel({ source: "basic", fallbackReason });
    expect(label).toMatch(pattern);
    expect(label).toMatch(/basic search/i);
    expect(label).not.toMatch(/Claude/);
  });

  it("always credits OpenStreetMap", () => {
    expect(sourceLabel({ source: "ai" })).toMatch(/OpenStreetMap/);
    expect(sourceLabel({ source: "basic" })).toMatch(/OpenStreetMap/);
  });
});
