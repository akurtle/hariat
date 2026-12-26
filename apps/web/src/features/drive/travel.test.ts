import { describe, expect, it } from "vitest";
import { VehicleTracker } from "./tracker";
import { gaitSwing, stepGait, TRAVEL, travelProfile, type Gait } from "./travel";

const fresh = (): Gait => ({ phase: 0, stride: 0, spin: 0 });

function run(g: Gait, mode: keyof typeof TRAVEL, speed: number, seconds: number, fps = 60) {
  for (let i = 0; i < seconds * fps; i++) stepGait(g, TRAVEL[mode], speed, 1 / fps);
}

describe("travel profiles", () => {
  it("draws a car, a cyclist and a walker, each nearer the camera than the last", () => {
    expect(travelProfile("drive").avatar).toBe("car");
    expect(travelProfile("bicycle").avatar).toBe("bike");
    expect(travelProfile("walk").avatar).toBe("person");
    expect(TRAVEL.bicycle.zoomOffset).toBeGreaterThan(TRAVEL.drive.zoomOffset);
    expect(TRAVEL.walk.zoomOffset).toBeGreaterThan(TRAVEL.bicycle.zoomOffset);
  });

  it("reads walking GPS more tightly than driving GPS", () => {
    const walk = { ...TRAVEL.walk.tracker };
    expect(walk.maxSpeedMps).toBeLessThan(TRAVEL.bicycle.tracker.maxSpeedMps!);
    expect(walk.backtrackM).toBeLessThan(TRAVEL.bicycle.tracker.backtrackM!);
  });
});

describe("gait", () => {
  it("stands still with no speed, and the car never moves its parts", () => {
    const g = fresh();
    run(g, "walk", 0, 2);
    expect(gaitSwing(g, TRAVEL.walk)).toBe(0);
    const car = fresh();
    run(car, "drive", 15, 2);
    expect(car).toEqual(fresh());
  });

  it("swings a walker's limbs at their stride while walking", () => {
    const g = fresh();
    let peak = 0;
    for (let i = 0; i < 180; i++) {
      stepGait(g, TRAVEL.walk, 1.4, 1 / 60);
      peak = Math.max(peak, Math.abs(gaitSwing(g, TRAVEL.walk)));
    }
    expect(peak).toBeGreaterThan(TRAVEL.walk.swingRad * 0.8);
    expect(peak).toBeLessThanOrEqual(TRAVEL.walk.swingRad);
  });

  it("caps the cadence, so a fast demo doesn't flail", () => {
    const slow = fresh();
    const fast = fresh();
    // Count phase wraps over 4 s at real pace and at 25×.
    const cycles = (g: Gait, speed: number) => {
      let wraps = 0;
      let last = g.phase;
      for (let i = 0; i < 240; i++) {
        stepGait(g, TRAVEL.walk, speed, 1 / 60);
        if (g.phase < last) wraps++;
        last = g.phase;
      }
      return wraps;
    };
    expect(cycles(slow, 1.4)).toBeGreaterThanOrEqual(3);
    expect(cycles(fast, 35)).toBeLessThanOrEqual(TRAVEL.walk.maxGaitHz * 4 + 1);
  });

  it("rolls bike wheels by the distance covered, up to a cap", () => {
    const g = fresh();
    stepGait(g, TRAVEL.bicycle, 3.4, 0.1);
    expect(g.spin).toBeCloseTo((3.4 / 0.34) * 0.1, 6);
    const fast = fresh();
    stepGait(fast, TRAVEL.bicycle, 100, 0.1);
    expect(fast.spin).toBeCloseTo(3 * 2 * Math.PI * 0.1, 6);
  });

  it("is frame-rate independent", () => {
    const a = fresh();
    const b = fresh();
    run(a, "walk", 1.2, 1, 30);
    run(b, "walk", 1.2, 1, 120);
    expect(a.phase).toBeCloseTo(b.phase, 6);
    expect(a.stride).toBeCloseTo(b.stride, 2);
  });
});

describe("tracker at walking pace", () => {
  // A straight street, north, about 400 m.
  const path = [
    { lat: 47.56, lng: -52.71 },
    { lat: 47.5636, lng: -52.71 },
  ];
  const north = (m: number) => ({ lat: 47.56 + m / 111_195, lng: -52.71 });

  it("holds a walker against a GPS jump a driving profile would believe", () => {
    const walker = new VehicleTracker("live", TRAVEL.walk.tracker);
    const driver = new VehicleTracker("live", TRAVEL.drive.tracker);
    for (const t of [walker, driver]) {
      t.setRoute(path);
      t.fix(north(50), 5, 0);
      t.fix(north(51.4), 5, 1_000);
      // 60 m in one second: a car's pace, not a walker's.
      t.fix(north(111.4), 5, 2_000);
    }
    expect(walker.navAlong).toBeLessThan(60);
    expect(driver.navAlong).toBeGreaterThan(100);
  });

  it("walks a demo route at the route's own pace", () => {
    const t = new VehicleTracker("demo", TRAVEL.walk.tracker);
    t.setRoute(path);
    t.demoBaseMps = 1.4;
    t.demoFactor = 1;
    t.setPlaying(true);
    for (let i = 0; i < 600; i++) t.update(1 / 60, i * 16.7);
    // Ten seconds from a standing start: a little under 14 m.
    expect(t.navAlong).toBeGreaterThan(10);
    expect(t.navAlong).toBeLessThan(14.1);
  });
});
