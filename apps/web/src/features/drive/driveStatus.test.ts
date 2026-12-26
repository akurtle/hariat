import type { Route } from "@hariat/shared";
import { describe, expect, it } from "vitest";
import type { TripRun } from "@/features/trips/useTripRun";
import { IDLE_SNAPSHOT, type DriveSnapshot } from "./snapshot";
import { driveStatus } from "./driveStatus";
import type { DriveSession } from "./useDrive";

// SYNTHETIC: three stops, a 6 km, 10 minute route.
const route: Route = {
  provider: "google",
  mode: "drive",
  trafficAware: true,
  distanceMeters: 6_000,
  durationSeconds: 600,
  legs: [
    { distanceMeters: 2_000, durationSeconds: 200 },
    { distanceMeters: 4_000, durationSeconds: 400 },
  ],
  path: [],
  warnings: [],
};
const session = (mode: "demo" | "live"): DriveSession => ({
  mode,
  source: {
    kind: "directions",
    key: "k",
    title: "A to C",
    route,
    mode: "drive",
    stops: [
      { name: "A", lat: 0, lng: 0 },
      { name: "B", lat: 0, lng: 0.02 },
      { name: "C", lat: 0, lng: 0.05 },
    ],
  },
});
const snap = (s: Partial<DriveSnapshot>): DriveSnapshot => ({
  ...IDLE_SNAPSHOT,
  session: "demo",
  hasPosition: true,
  lengthM: 6_000,
  ...s,
});
const run = (r: Partial<TripRun>): TripRun => ({
  progress: null,
  next: 1,
  finished: false,
  route: null,
  routeAt: null,
  routeError: null,
  offRoute: false,
  markHere: () => {},
  ...r,
});

describe("driveStatus: demo", () => {
  it("heads for the first stop not yet passed along the line", () => {
    const s = driveStatus(
      session("demo"),
      snap({ leftM: 5_000, toNextM: 1_000, nextOnLine: 0 }),
      null,
    );
    expect(s).toMatchObject({
      next: 1,
      toNextM: 1_000,
      leftM: 5_000,
      arrived: false,
      arrival: null,
    });
  });

  it("prorates Google's duration for the part left, as an estimate", () => {
    const s = driveStatus(session("demo"), snap({ leftM: 3_000, nextOnLine: 1 }), null);
    expect(s.next).toBe(2);
    expect(s.remainingEstimateS).toBe(300);
  });

  it("arrives at the end", () => {
    const s = driveStatus(session("demo"), snap({ leftM: 0, arrived: true }), null);
    expect(s).toMatchObject({ next: null, arrived: true, toNextM: null });
  });
});

describe("driveStatus: live", () => {
  it("waits for a location before saying anything about distance", () => {
    const s = driveStatus(session("live"), snap({ hasPosition: false, leftM: 6_000 }), run({}));
    expect(s.waiting).toBe("location");
    expect(s.leftM).toBeNull();
    expect(s.arrival).toBeNull();
  });

  it("uses the trip run's stop and Google's arrival time once routed from here", () => {
    const at = new Date("2026-12-25T10:00:00Z");
    const s = driveStatus(
      session("live"),
      snap({ leftM: 3_500, toNextM: 500 }),
      run({ next: 2, route: { ...route, durationSeconds: 420 }, routeAt: at }),
    );
    expect(s).toMatchObject({ next: 2, toNextM: 500, leftM: 3_500, waiting: null });
    expect(s.arrival).toEqual({ seconds: 420, from: at });
    // Live never shows a locally estimated time.
    expect(s.remainingEstimateS).toBeNull();
  });

  it("finishes when the trip run says so", () => {
    const s = driveStatus(
      session("live"),
      snap({ leftM: 20 }),
      run({ next: null, finished: true }),
    );
    expect(s).toMatchObject({ arrived: true, next: null, leftM: 0, arrival: null });
  });
});
