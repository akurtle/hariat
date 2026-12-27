import { describe, expect, it } from "vitest";
import { barWidths, ms, tokens } from "./format";

describe("trace numbers", () => {
  it("reads short times in ms and long ones in seconds", () => {
    expect([ms(0), ms(999), ms(3_450), ms(null)]).toEqual(["0 ms", "999 ms", "3.5 s", "–"]);
    expect([tokens(12), tokens(6_840)]).toEqual(["12", "6.8k"]);
  });

  it("measures bars against the slowest call, and never hides one that ran", () => {
    const calls = [4_000, 1_000, 2, null].map((latencyMs) => ({ latencyMs }));
    expect(barWidths(calls)).toEqual([100, 25, 1, 0]);
    expect(barWidths([])).toEqual([]);
  });
});
