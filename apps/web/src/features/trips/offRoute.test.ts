import { describe, expect, it } from "vitest";
import {
  checkOffRoute,
  distanceToPathM,
  missDistanceM,
  startOffRoute,
  type OffRouteState,
} from "./offRoute";
import { metersBetween } from "@hariat/shared";

// SYNTHETIC route around St. John's: east along one latitude, then north.
const W = { lat: 47.56, lng: -52.76 };
const E = { lat: 47.56, lng: -52.74 }; // ~1.5 km east of W
const N = { lat: 47.57, lng: -52.74 }; // ~1.1 km north of E
const path = [W, E, N];

/** A point `m` metres north of `p`. */
const north = (p: { lat: number; lng: number }, m: number) => ({
  lat: p.lat + m / 111_320,
  lng: p.lng,
});
const mid = { lat: 47.56, lng: -52.75 };

const opts = { thresholdM: 50, fixes: 3 };

describe("distanceToPathM", () => {
  it("is zero on the line and measures perpendicular distance off it", () => {
    expect(distanceToPathM(mid, path)).toBeLessThan(0.01);
    expect(distanceToPathM(north(mid, 100), path)).toBeCloseTo(100, 0);
    // Matches the haversine distance to the foot of the perpendicular.
    expect(distanceToPathM(north(mid, 100), path)).toBeCloseTo(
      metersBetween(north(mid, 100), mid),
      0,
    );
  });

  it("measures to the nearest end beyond a segment", () => {
    const west = { lat: 47.56, lng: -52.762 };
    expect(distanceToPathM(west, path)).toBeCloseTo(metersBetween(west, W), 0);
  });

  it("uses the nearest segment", () => {
    const eastOfLeg2 = { lat: 47.565, lng: -52.739 }; // ~75 m east of the northbound leg
    expect(distanceToPathM(eastOfLeg2, path)).toBeCloseTo(75, -1);
  });

  it("handles a single point and an empty path", () => {
    expect(distanceToPathM(north(W, 30), [W])).toBeCloseTo(30, 0);
    expect(distanceToPathM(W, [])).toBe(Infinity);
  });
});

describe("checkOffRoute", () => {
  const feed = (fixes: { p: { lat: number; lng: number }; acc?: number | null }[]) =>
    fixes.reduce<OffRouteState>(
      (s, { p, acc = 10 }) => checkOffRoute(s, p, acc, path, opts),
      startOffRoute(),
    );

  it("flags off-route only after enough misses in a row", () => {
    const off = north(mid, 120);
    expect(feed([{ p: off }, { p: off }]).offRoute).toBe(false);
    expect(feed([{ p: off }, { p: off }, { p: off }]).offRoute).toBe(true);
  });

  it("a fix back on the line resets the count (GPS jitter isn't a detour)", () => {
    const off = north(mid, 120);
    const s = feed([{ p: off }, { p: off }, { p: north(mid, 20) }, { p: off }, { p: off }]);
    expect(s.offRoute).toBe(false);
    expect(s.misses).toBe(2);
  });

  it("needs a bigger miss when the fix is vague", () => {
    expect(missDistanceM(50, 10)).toBe(50);
    expect(missDistanceM(50, 80)).toBe(120);
    expect(missDistanceM(50, null)).toBe(50);

    const off = north(mid, 100);
    // 100 m off with an 80 m accuracy radius isn't a miss, and resets the count.
    expect(feed([{ p: off }, { p: off }, { p: off, acc: 80 }]).misses).toBe(0);
    // A large detour still counts even with vague fixes.
    const far = north(mid, 300);
    expect(
      feed([
        { p: far, acc: 80 },
        { p: far, acc: 80 },
        { p: far, acc: 80 },
      ]).offRoute,
    ).toBe(true);
    // Unknown accuracy is judged on position alone.
    expect(feed([{ p: off, acc: null }, { p: off }, { p: off }]).offRoute).toBe(true);
  });

  it("stays flagged on the same route, and starts over on a new one", () => {
    const off = north(mid, 120);
    const flagged = feed([{ p: off }, { p: off }, { p: off }]);
    expect(checkOffRoute(flagged, mid, 10, path, opts)).toBe(flagged);

    const rerouted = [off, E];
    const s = checkOffRoute(flagged, off, 10, rerouted, opts);
    expect(s).toEqual({ path: rerouted, misses: 0, offRoute: false });
  });

  it("does nothing without a route line", () => {
    const s = startOffRoute();
    expect(checkOffRoute(s, north(mid, 500), 10, null, opts).misses).toBe(0);
    expect(checkOffRoute(s, north(mid, 500), 10, [W], opts).misses).toBe(0);
  });
});
