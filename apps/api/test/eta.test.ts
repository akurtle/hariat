import { driversText, forecastEta, type EtaInput } from "@hariat/shared";
import { describe, expect, it } from "vitest";
import { coverage, FIT, HELD_OUT } from "../eval/eta/calibrate";
import { fitParams, simulateTrips } from "../eval/eta/simulate";
import { ETA_PARAMS } from "@hariat/shared/eta-params";

// SYNTHETIC trips. 2026-01-07 is a Wednesday; UTC is used as the local clock.
const NOON = Date.parse("2026-01-07T12:00:00Z");
const RUSH = Date.parse("2026-01-07T16:30:00Z");
const leg = (minutes: number, ratio = 1) => ({
  durationSeconds: minutes * 60 * ratio,
  staticDurationSeconds: minutes * 60,
});
const trip = (over: Partial<EtaInput> = {}): EtaInput => ({
  legs: [leg(30)],
  dwellMinutes: [],
  mode: "drive",
  departAt: NOON,
  utcOffsetMinutes: 0,
  seed: "trip-1",
  ...over,
});
const forecast = (over: Partial<EtaInput> = {}) => forecastEta(trip(over))!;
const minutes = (iso: string, from = NOON) => (Date.parse(iso) - from) / 60_000;
const width = (e: { p10: string; p90: string }) => minutes(e.p90) - minutes(e.p10);

describe("arrival range", () => {
  it("is centred on the provider's time, in order, and the same for the same seed", () => {
    const e = forecast();
    expect(minutes(e.p50)).toBeCloseTo(30, 0);
    expect(minutes(e.p10)).toBeLessThan(minutes(e.p50));
    expect(minutes(e.p90)).toBeGreaterThan(minutes(e.p50));
    expect(forecast()).toEqual(e);
    expect(forecast({ seed: "trip-2" }).p10).not.toBe(e.p10);
    expect(forecastEta(trip({ legs: [] }))).toBeNull();
  });

  it("widens with traffic, at rush hour and with stops", () => {
    const calm = width(forecast());
    // The same 30 minutes, all of it traffic.
    expect(width(forecast({ legs: [leg(20, 1.5)] }))).toBeGreaterThan(calm);
    expect(width(forecast({ departAt: RUSH }))).toBeGreaterThan(calm);
    const stop = forecast({ legs: [leg(15), leg(15)], dwellMinutes: [30, null] });
    expect(width(stop)).toBeGreaterThan(calm);
    expect(minutes(stop.p50)).toBeGreaterThan(58);
    expect(width(forecast({ mode: "walk" }))).toBeLessThan(calm);
  });

  it("gives a range for every stop, and waits for one to open", () => {
    const e = forecast({ legs: [leg(10), leg(10)], dwellMinutes: [5, null], waitMinutes: [20, 0] });
    expect(e.stops).toHaveLength(2);
    expect(minutes(e.stops[0]!.p50)).toBeCloseTo(10, 0);
    expect(minutes(e.p50)).toBeCloseTo(45, -0.5);
  });

  it("moves with the drive so far, by no more than half", () => {
    const slow = (share: number) => forecast({ progress: { ratio: 1.5, share } });
    expect(minutes(slow(0.2).p50)).toBeCloseTo(33, 0);
    expect(minutes(slow(0.9).p50)).toBeCloseTo(37.5, 0);
    // One wild reading can't more than double what's left.
    expect(minutes(forecast({ progress: { ratio: 50, share: 0.5 } }).p50)).toBeCloseTo(45, 0);
  });

  it("says in a word whether the deadline holds", () => {
    const by = (m: number) => forecast({ deadlineAt: NOON + m * 60_000 }).deadline;
    expect([by(45), by(30), by(20)]).toEqual(["on_track", "at_risk", "unlikely"]);
    expect(forecast().deadline).toBeUndefined();
  });

  it("names what widens it, biggest first", () => {
    const e = forecast({ legs: [leg(5), leg(40, 1.5)], dwellMinutes: [5, null] });
    expect(driversText(e, ["the cafe", "Avalon Mall"])).toBe("traffic on the way to Avalon Mall");
    const visits = forecast({ legs: [leg(5), leg(5)], dwellMinutes: [45, null] });
    expect(driversText(visits, ["a", "b"])).toBe("the time spent at the stop");
    expect(driversText(forecast({ mode: "walk" }), ["a"])).toBeNull();
  });
});

describe("the prototype's parameters", () => {
  it("are what the committed generator and seed produce", () => {
    expect(fitParams(simulateTrips(FIT.trips, FIT.seed))).toEqual(ETA_PARAMS);
  });

  it("never narrow the range for heavier traffic", () => {
    for (const s of Object.values(ETA_PARAMS.leg)) {
      expect(s.moderate).toBeGreaterThanOrEqual(s.light);
      expect(s.heavy).toBeGreaterThanOrEqual(s.moderate);
    }
  });

  it("cover about 80% of simulated trips they weren't fitted on", () => {
    const { inside } = coverage(simulateTrips(HELD_OUT.trips, HELD_OUT.seed));
    expect(inside).toBeGreaterThan(0.76);
    expect(inside).toBeLessThan(0.84);
  });
});
