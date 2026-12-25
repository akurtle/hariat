import { describe, expect, it } from "vitest";
import { byDistanceToPath, distanceToPath, midpointOf } from "../src/routing/geometry";

// SYNTHETIC points around St. John's.
const A = { lat: 47.5636, lng: -52.7104 };
const B = { lat: 47.5606, lng: -52.7516 };

describe("route geometry", () => {
  it("measures the distance from a point to the closest part of a route", () => {
    const onTheLine = { lat: 47.5621, lng: -52.731 };
    expect(distanceToPath(onTheLine, [A, B])).toBeLessThan(20);
    // Behind the start: the distance is to the start itself, not the extended line.
    const behind = { lat: 47.5629, lng: -52.7079 };
    expect(distanceToPath(behind, [A, B])).toBeGreaterThan(150);
    expect(distanceToPath(behind, [A, B])).toBeLessThan(250);
  });

  it("finds the point halfway along by distance", () => {
    const mid = midpointOf([A, B])!;
    expect(mid.lat).toBeCloseTo(47.5621, 4);
    expect(mid.lng).toBeCloseTo(-52.731, 3);
    expect(midpointOf([A])).toEqual(A);
    expect(midpointOf([])).toBeUndefined();
  });

  it("orders places by how far they sit from the route", () => {
    const nearStartBehind = { id: "behind", lat: 47.5629, lng: -52.7079 };
    const onTheWay = { id: "on-the-way", lat: 47.5622, lng: -52.733 };
    const offToTheSide = { id: "side", lat: 47.575, lng: -52.73 };
    expect(
      byDistanceToPath([nearStartBehind, offToTheSide, onTheWay], [A, B]).map((p) => p.id),
    ).toEqual(["on-the-way", "behind", "side"]);
  });
});
