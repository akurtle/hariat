import type { ViaPoint } from "@hariat/shared";
import { describe, expect, it } from "vitest";
import { skippedVia, viaAhead } from "./via";

// SYNTHETIC: a three-stop trip (legs 0 and 1) with a via point on each leg.
const V0: ViaPoint = { leg: 0, lat: 47.565, lng: -52.72 };
const V1: ViaPoint = { leg: 1, lat: 47.58, lng: -52.69 };
const VIA = [V0, V1];
const NONE: ReadonlySet<number> = new Set();

describe("viaAhead", () => {
  it("keeps every via point at the start, legs counted from here", () => {
    expect(viaAhead(VIA, 1, NONE)).toEqual([V0, V1]);
  });

  it("drops the legs behind and renumbers the rest from here", () => {
    expect(viaAhead(VIA, 2, NONE)).toEqual([{ ...V1, leg: 0 }]);
  });

  it("leaves out via points already passed or skipped", () => {
    expect(viaAhead(VIA, 1, new Set([0]))).toEqual([V1]);
  });
});

describe("skippedVia", () => {
  it("skips a via point once you've passed close to it", () => {
    const far = { lat: 47.56, lng: -52.75 };
    expect(skippedVia(VIA, NONE, far, 0, 50, false)).toBe(NONE);
    expect([...skippedVia(VIA, NONE, V0, 0, 50, false)]).toEqual([0]);
  });

  it("after a detour, drops the via points of that leg only", () => {
    const anywhere = { lat: 47.5, lng: -52.8 };
    expect([...skippedVia(VIA, NONE, anywhere, 0, 50, true)]).toEqual([0]);
    expect([...skippedVia(VIA, new Set([0]), anywhere, 1, 50, true)]).toEqual([0, 1]);
  });
});
