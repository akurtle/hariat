import { describe, expect, it } from "vitest";
import { angleDelta, distanceM } from "./geo";
import { linePoint, RouteLine } from "./routeLine";

// SYNTHETIC roads in St. John's, with deliberately uneven vertex spacing.
const A = { lat: 47.56, lng: -52.76 };
const north = (p: { lat: number; lng: number }, m: number) => ({
  lat: p.lat + m / 111_195,
  lng: p.lng,
});
const east = (p: { lat: number; lng: number }, m: number) => ({
  lat: p.lat,
  lng: p.lng + m / (111_195 * Math.cos((p.lat * Math.PI) / 180)),
});

// 1 km north in three uneven pieces, then a right-angle turn and 500 m east.
const B = north(A, 30);
const C = north(A, 900);
const D = north(A, 1000);
const E = east(D, 500);
const path = [A, B, C, D, E];

describe("RouteLine", () => {
  const line = new RouteLine(path);

  it("measures its length along the geodesic", () => {
    expect(line.length).toBeCloseTo(1500, -1);
    expect(line.cumulative[3]).toBeCloseTo(1000, 0);
  });

  it("drops duplicate vertices (zero-length segments have no bearing)", () => {
    const dup = new RouteLine([A, A, B, B, C]);
    expect(dup.points).toHaveLength(3);
  });

  it("finds a point by distance on unevenly spaced segments", () => {
    const out = linePoint();
    line.pointAt(450, out);
    expect(distanceM(A, out)).toBeCloseTo(450, 0);
    expect(out.index).toBe(1);
    expect(out.bearing).toBeCloseTo(0, 3);
    line.pointAt(1250, out);
    expect(distanceM(D, out)).toBeCloseTo(250, 0);
    expect(out.bearing).toBeCloseTo(90, 0);
  });

  it("clamps past either end", () => {
    const out = linePoint();
    expect(distanceM(line.pointAt(-50, out), A)).toBeLessThan(0.01);
    line.pointAt(99_999, out);
    expect(distanceM(out, E)).toBeLessThan(0.01);
  });

  it("rounds the heading off at a sharp corner instead of snapping", () => {
    const before = line.headingAt(980, 3, 10);
    const at = line.headingAt(1000, 10, 10);
    const after = line.headingAt(1020, 3, 10);
    expect(before).toBeCloseTo(0, 0);
    expect(after).toBeCloseTo(90, 0);
    // Half-way round the corner, not either side of it.
    expect(at).toBeGreaterThan(30);
    expect(at).toBeLessThan(60);
  });

  it("sees a turn coming", () => {
    expect(line.turnAhead(500, 45)).toBeLessThan(1);
    expect(line.turnAhead(970, 45)).toBeGreaterThan(80);
  });

  it("projects a nearby fix onto the line", () => {
    const fix = east(north(A, 600), 12); // 12 m beside the road, 600 m along
    const p = line.project(fix);
    expect(p.along).toBeCloseTo(600, 0);
    expect(p.offsetM).toBeCloseTo(12, 0);
  });

  it("keeps a projection inside a window, so a route that doubles back can't steal it", () => {
    // Out 500 m north and back the same way: the same point is 200 m and 800 m along.
    const back = new RouteLine([A, north(A, 500), north(A, 0.5)]);
    const fix = north(A, 200);
    expect(back.project(fix, 700, 1000).along).toBeCloseTo(800, 0);
    expect(back.project(fix, 0, 300).along).toBeCloseTo(200, 0);
  });

  it("places stops along the line in order", () => {
    const [b, d, e] = line.stopsAlong([north(A, 400), D, E]);
    expect(b).toBeCloseTo(400, 0);
    expect(d).toBeCloseTo(1000, 0);
    expect(e).toBeCloseTo(1500, -1);
  });

  it("splits the line at a distance for the driven / ahead layers", () => {
    const done = line.coordinatesTo(1250);
    const ahead = line.coordinatesFrom(1250);
    expect(done[0]).toEqual([A.lng, A.lat]);
    expect(done.at(-1)).toEqual(ahead[0]);
    expect(ahead.at(-1)).toEqual([E.lng, E.lat]);
    expect(ahead).toHaveLength(2);
  });

  it("is unusable with fewer than two distinct points", () => {
    expect(new RouteLine([A]).usable).toBe(false);
    expect(new RouteLine([A, A]).usable).toBe(false);
    expect(Math.abs(angleDelta(0, line.headingAt(10, 0, 5)))).toBeLessThan(0.01);
  });
});
