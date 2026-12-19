import type { ChatResponse, Place } from "@hariat/shared";
import { describe, expect, it } from "vitest";
import { STOP_COUNT, stopColor, toPins } from "./pins";

const place = (id: string): Place => ({ id, name: id, address: "", lat: 0, lng: 0 });
const response = (...groups: string[][]): ChatResponse => ({
  reply: "",
  source: "basic",
  groups: groups.map((ids, i) => ({ query: `q${i}`, places: ids.map(place) })),
});

describe("toPins", () => {
  it("letters places in order across stops and colours them by stop", () => {
    const pins = toPins(response(["a", "b"], ["c"]));
    expect(pins.map((p) => p.letter)).toEqual(["A", "B", "C"]);
    expect(pins.map((p) => p.groupIndex)).toEqual([0, 0, 1]);
    expect(pins[0]!.color).toBe(stopColor(0));
    expect(pins[2]!.color).toBe(stopColor(1));
  });

  it("keeps keys unique when the same place appears in two stops", () => {
    const keys = toPins(response(["a"], ["a"])).map((p) => p.key);
    expect(new Set(keys).size).toBe(2);
  });

  it("switches to numbers after Z", () => {
    const ids = Array.from({ length: 28 }, (_, i) => `p${i}`);
    const letters = toPins(response(ids)).map((p) => p.letter);
    expect(letters.slice(24)).toEqual(["Y", "Z", "27", "28"]);
  });

  it("returns no pins for an answer without places", () => {
    expect(toPins(response())).toEqual([]);
  });
});

describe("stopColor", () => {
  it("cycles through the design tokens", () => {
    expect(stopColor(0)).toMatch(/^var\(--/);
    expect(stopColor(STOP_COUNT)).toBe(stopColor(0));
  });
});
