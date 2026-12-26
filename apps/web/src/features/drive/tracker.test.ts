import { describe, expect, it } from "vitest";
import { angleDelta, distanceM } from "./geo";
import { VehicleTracker } from "./tracker";

// SYNTHETIC: 1 km north, a right-angle turn, 500 m east (St. John's).
const A = { lat: 47.56, lng: -52.76 };
const north = (p: { lat: number; lng: number }, m: number) => ({
  lat: p.lat + m / 111_195,
  lng: p.lng,
});
const east = (p: { lat: number; lng: number }, m: number) => ({
  lat: p.lat,
  lng: p.lng + m / (111_195 * Math.cos((p.lat * Math.PI) / 180)),
});
const D = north(A, 1000);
const path = [A, north(A, 30), north(A, 900), D, east(D, 500)];

/** Runs the tracker for `seconds` at 60 fps, returning the frames' headings. */
function play(t: VehicleTracker, seconds: number, startMs = 0): number[] {
  const headings: number[] = [];
  const dt = 1 / 60;
  for (let i = 0; i < seconds * 60; i++)
    headings.push(t.update(dt, startMs + i * dt * 1000).heading);
  return headings;
}

describe("demo mode", () => {
  const demo = () => {
    const t = new VehicleTracker("demo");
    t.demoBaseMps = 15;
    t.demoFactor = 4;
    t.setRoute(path);
    return t;
  };

  it("starts at the origin, facing down the road, with a position to show", () => {
    const t = demo();
    expect(t.hasPosition).toBe(true);
    expect(distanceM(t.rendered, A)).toBeLessThan(0.01);
    expect(Math.abs(angleDelta(0, t.initialHeading))).toBeLessThan(1);
  });

  it("stays put until played, then follows the route geometry", () => {
    const t = demo();
    play(t, 1);
    expect(t.renderAlong).toBe(0);
    t.setPlaying(true);
    play(t, 5);
    expect(t.renderAlong).toBeGreaterThan(100);
    // On the road: due north of A by the distance travelled.
    expect(distanceM(t.rendered, north(A, t.renderAlong))).toBeLessThan(0.5);
  });

  it("turns smoothly at the corner: no frame turns more than a few degrees", () => {
    const t = demo();
    t.setPlaying(true);
    const headings = play(t, 40);
    let worst = 0;
    for (let i = 1; i < headings.length; i++) {
      worst = Math.max(worst, Math.abs(angleDelta(headings[i - 1]!, headings[i]!)));
    }
    expect(worst).toBeLessThan(4);
    expect(headings.at(-1)!).toBeCloseTo(90, 0);
  });

  it("slows for the turn", () => {
    const t = demo();
    t.setPlaying(true);
    play(t, 12); // well up the straight
    const straight = t.frame.speedMps;
    while (t.renderAlong < 985) play(t, 1 / 60);
    expect(t.frame.speedMps).toBeLessThan(straight * 0.8);
  });

  it("stops at the destination and says so", () => {
    const t = demo();
    t.setPlaying(true);
    play(t, 120);
    expect(t.arrived).toBe(true);
    expect(t.playing).toBe(false);
    expect(t.renderAlong).toBeCloseTo(t.line!.length, 6);
  });

  it("restarts from the origin", () => {
    const t = demo();
    t.setPlaying(true);
    play(t, 10);
    t.restart();
    expect(t.renderAlong).toBe(0);
    expect(t.frame.teleported || t.update(1 / 60, 0).teleported).toBe(true);
  });
});

describe("live mode", () => {
  const live = () => {
    const t = new VehicleTracker("live");
    t.setRoute(path);
    return t;
  };

  it("shows nothing until the first fix, then snaps it onto the road", () => {
    const t = live();
    expect(t.hasPosition).toBe(false);
    const fix = east(north(A, 400), 8); // 8 m beside the road
    t.fix(fix, 10, 0);
    expect(t.hasPosition).toBe(true);
    expect(t.raw).toEqual(fix);
    expect(t.navSnapped).toBe(true);
    expect(t.navAlong).toBeCloseTo(400, 0);
    expect(distanceM(t.rendered, north(A, 400))).toBeLessThan(1);
  });

  it("keeps raw, navigation and rendered positions apart, easing the rendered one", () => {
    const t = live();
    t.fix(north(A, 100), 5, 0);
    play(t, 0.2, 0);
    t.fix(north(A, 115), 5, 1000);
    expect(t.navAlong).toBeCloseTo(115, 0);
    expect(t.renderAlong).toBeLessThan(115);
    play(t, 1, 1000);
    expect(t.renderAlong).toBeGreaterThan(110);
  });

  it("ignores a single GPS jump, but believes it when it repeats", () => {
    const t = live();
    t.fix(north(A, 100), 5, 0);
    t.fix(north(A, 110), 5, 1000);
    t.fix(north(A, 800), 5, 2000); // 690 m in a second
    expect(t.navAlong).toBeCloseTo(110, 0);
    t.fix(north(A, 805), 5, 3000);
    expect(t.navAlong).toBeCloseTo(805, 0);
  });

  it("holds still for small backward jitter instead of reversing", () => {
    const t = live();
    t.fix(north(A, 200), 5, 0);
    t.fix(north(A, 192), 5, 1000);
    expect(t.navAlong).toBeCloseTo(200, 0);
  });

  it("draws the car at the raw fix when it's genuinely off the route", () => {
    const t = live();
    t.fix(north(A, 300), 5, 0);
    const off = east(north(A, 310), 120);
    t.fix(off, 5, 1000);
    expect(t.navSnapped).toBe(false);
    play(t, 3, 1000);
    expect(distanceM(t.rendered, off)).toBeLessThan(2);
  });

  it("carries on from where it is when the route changes (a re-route)", () => {
    const t = live();
    t.fix(north(A, 500), 5, 0);
    play(t, 1, 0);
    const before = { ...t.rendered };
    // The new route starts at the car and goes the rest of the way.
    t.setRoute([north(A, 500), D, east(D, 500)]);
    expect(t.renderAlong).toBeCloseTo(0, 0);
    t.update(1 / 60, 1016);
    expect(distanceM(t.rendered, before)).toBeLessThan(1);
  });

  it("flags a far jump so the camera glides rather than cuts", () => {
    const t = live();
    t.fix(north(A, 10), 5, 0);
    expect(t.update(1 / 60, 0).teleported).toBe(true); // the first fix
    expect(t.update(1 / 60, 16).teleported).toBe(false);
  });
});
