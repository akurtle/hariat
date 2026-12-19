import { describe, expect, it } from "vitest";
import { parseList, parseLngLat, parseNumber } from "./parse";

describe("parseLngLat", () => {
  it("turns 'lat,lng' into MapLibre's [lng, lat]", () => {
    expect(parseLngLat("X", "47.5615, -52.7126")).toEqual([-52.7126, 47.5615]);
  });

  it("returns null when unset, so the map shows the world", () => {
    expect(parseLngLat("X", undefined)).toBeNull();
    expect(parseLngLat("X", "  ")).toBeNull();
  });

  it.each(["47.5", "a,b", "1,2,3", "91,0", "0,181"])("rejects %j and names the variable", (raw) => {
    expect(() => parseLngLat("VITE_MAP_CENTER", raw)).toThrow(/VITE_MAP_CENTER/);
  });
});

describe("parseNumber", () => {
  it("parses numbers and falls back when unset", () => {
    expect(parseNumber("X", "12.5", 1)).toBe(12.5);
    expect(parseNumber("X", undefined, 3)).toBe(3);
    expect(parseNumber("X", "", 3)).toBe(3);
  });

  it("rejects non-numbers", () => {
    expect(() => parseNumber("VITE_MAP_ZOOM", "twelve", 1)).toThrow(/VITE_MAP_ZOOM/);
  });
});

describe("parseList", () => {
  it("splits on | and trims, dropping blanks", () => {
    expect(parseList(" a | b ||c ", [])).toEqual(["a", "b", "c"]);
  });

  it("uses the fallback when unset or empty", () => {
    expect(parseList(undefined, ["x"])).toEqual(["x"]);
    expect(parseList(" | ", ["x"])).toEqual(["x"]);
  });
});
