import type { DisruptionAlert, EtaForecast, Route } from "@hariat/shared";
import { describe, expect, it } from "vitest";
import {
  addDelays,
  adviceOf,
  changeOf,
  deadlineChange,
  stillAhead,
  titleOf,
  whereOf,
  type ShownAlert,
} from "./disruptions";
import { driveAt, pathLength, pointAlong, startDrive, stepDrive, stretchAhead } from "./drive";

const route = (over: Partial<Route> = {}): Route => ({
  provider: "google",
  mode: "drive",
  trafficAware: true,
  distanceMeters: 5000,
  durationSeconds: 600,
  legs: [],
  path: [],
  warnings: [],
  ...over,
});
const alert = (over: Partial<DisruptionAlert> = {}): DisruptionAlert => ({
  id: "x",
  kind: "closure",
  severity: "high",
  source: "SIMULATED",
  description: null,
  leg: 0,
  metersAhead: 2300,
  outcome: "no_way_round",
  ...over,
});
const shown = (over: Partial<DisruptionAlert> = {}, stop = 1): ShownAlert => ({
  alert: alert(over),
  stop,
  route: route(),
  at: 0,
});

describe("disruption card words", () => {
  it("says what's ahead and where", () => {
    expect(titleOf(alert(), "the mall")).toBe("Road closed ahead");
    expect(whereOf(alert(), "the mall")).toBe("On the way to the mall, 2.3 km ahead.");
    expect(titleOf(alert({ kind: "fuel_unavailable" }), "Irving")).toBe(
      "There may be no fuel at Irving",
    );
    expect(whereOf(alert({ kind: "congestion", addedDelaySeconds: 420 }), "the mall")).toMatch(
      /Traffic has added about 7 min/,
    );
  });

  it("gives the provider's difference for a way round, and never a guess without one", () => {
    const other = route({ durationSeconds: 840, distanceMeters: 6200 });
    expect(adviceOf(shown({ outcome: "reroute", reroute: { id: "r", route: other } }))).toBe(
      "Another route avoids it: 4 min longer, 1.2 km more to drive.",
    );
    expect(changeOf(route(), route({ durationSeconds: 610 }))).toBe("about the same time");
    expect(adviceOf(shown())).toMatch(/No route around it found.*isn't known/);
    expect(adviceOf(shown({ outcome: "info", source: "USER" }))).toMatch(/Nobody has confirmed/);
  });

  it("warns when the change costs the deadline", () => {
    const eta = (deadline?: EtaForecast["deadline"]) => ({ deadline }) as EtaForecast;
    expect(deadlineChange(eta("on_track"), eta("at_risk"))).toEqual({
      text: "With it, your deadline would be at risk.",
      worse: true,
    });
    expect(deadlineChange(eta("at_risk"), eta("at_risk"))!.worse).toBe(false);
    expect(deadlineChange(eta(), eta())).toBeNull();
  });
});

describe("alerts on screen", () => {
  it("drops one that's passed or over, but not because the list couldn't be read", () => {
    const now = [shown({ id: "a" }, 1), shown({ id: "b" }, 2)];
    const ids = (s: ShownAlert[]) => s.map((x) => x.alert.id);
    expect(ids(stillAhead(now, 2, ["a", "b"], true))).toEqual(["b"]);
    expect(ids(stillAhead(now, 1, ["b"], true))).toEqual(["b"]);
    expect(ids(stillAhead(now, 1, [], false))).toEqual(["a", "b"]);
    // Congestion isn't in the list: it lasts until its leg is done.
    expect(stillAhead([shown({ kind: "congestion" }, 2)], 2, [], true)).toHaveLength(1);
  });

  it("remembers the least delay per stop, and starts over after an alert", () => {
    const at = (...delays: number[]) =>
      route({
        legs: delays.map((d) => ({
          distanceMeters: 1,
          durationSeconds: 300 + d,
          staticDurationSeconds: 300,
        })),
      });
    let d = addDelays(new Map(), at(60, 0), 1, false);
    d = addDelays(d, at(20, 90), 1, false);
    expect([...d]).toEqual([
      [1, 20],
      [2, 0],
    ]);
    // Heading for stop 2 now, where traffic has built up and been reported.
    d = addDelays(d, at(500), 2, true);
    expect(d.get(2)).toBe(500);
  });
});

describe("simulated drive", () => {
  const path = [
    { lat: 47.56, lng: -52.74 },
    { lat: 47.56, lng: -52.72 },
  ];

  it("moves along the line and stops at its end", () => {
    let d = startDrive(path);
    for (let i = 0; i < 4; i++) d = stepDrive(d);
    expect(driveAt(d)!.lat).toBeCloseTo(47.56, 6);
    expect(pathLength([path[0]!, driveAt(d)!])).toBeCloseTo(100, 0);
    for (let i = 0; i < 100; i++) d = stepDrive(d);
    expect(driveAt(d)).toEqual(path[1]);
  });

  it("leaves the route sideways when told to", () => {
    let d = { ...startDrive(path), leaving: true };
    for (let i = 0; i < 5; i++) d = stepDrive(d);
    const off = driveAt(d)!;
    expect(pathLength([pointAlong(path, d.along)!, off])).toBeCloseTo(160, 0);
  });

  it("closes a stretch of the road ahead, but not right at the end", () => {
    const g = stretchAhead(path)!;
    expect(g.coordinates).toHaveLength(2);
    expect(stretchAhead([path[0]!, { lat: 47.56, lng: -52.739 }])).toBeNull();
  });
});
