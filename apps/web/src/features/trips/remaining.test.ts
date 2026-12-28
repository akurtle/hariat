import type { Route } from "@hariat/shared";
import { describe, expect, it } from "vitest";
import { remainingFrom } from "./remaining";

const at = (lng: number, lat = 0) => ({ lat, lng });
const route = (over: Partial<Route> = {}): Route => ({
  provider: "google",
  mode: "drive",
  trafficAware: true,
  distanceMeters: 2000,
  durationSeconds: 200,
  legs: [{ distanceMeters: 2000, durationSeconds: 200 }],
  path: [at(0), at(0.01), at(0.02)],
  warnings: [],
  ...over,
});

describe("remainingFrom", () => {
  it("is the provider's own numbers at the start of the route", () => {
    expect(remainingFrom(route(), at(0))).toEqual({
      nextMeters: 2000,
      nextSeconds: 200,
      totalMeters: 2000,
      totalSeconds: 200,
    });
  });

  it("counts down along the line, also from a little beside it", () => {
    expect(remainingFrom(route(), at(0.005, 0.0001)).nextMeters).toBeCloseTo(1500, 0);
    expect(remainingFrom(route(), at(0.015)).nextSeconds).toBeCloseTo(50, 0);
    expect(remainingFrom(route(), at(0.03)).nextMeters).toBeCloseTo(0);
  });

  it("isn't fooled by a later leg that comes back along the same road", () => {
    const there = { distanceMeters: 1000, durationSeconds: 100 };
    const r = route({ legs: [there, there], path: [at(0), at(0.01), at(0)] });
    const left = remainingFrom(r, at(0.0025));
    expect(left.nextMeters).toBeCloseTo(750, 0);
    expect(left.totalMeters).toBeCloseTo(1750, 0);
    expect(left.totalSeconds).toBeCloseTo(175, 0);
  });

  it("shows the whole route when there's no line to measure along", () => {
    expect(remainingFrom(route({ path: [] }), at(0.01)).nextMeters).toBe(2000);
  });
});
