import { describe, expect, it } from "vitest";
import { addRefresh, progressOf, startPace, type Refresh } from "./pace";

// SYNTHETIC: a drive north, a refresh a minute.
const at = (minute: number, toNextSeconds: number, next = 1, km = minute): Refresh => ({
  next,
  toNextSeconds,
  at: minute * 60_000,
  here: { lat: 47.5 + km * 0.009, lng: -52.7 },
});
const run = (...refreshes: Refresh[]) => refreshes.reduce(addRefresh, startPace());

describe("pace of the drive so far", () => {
  it("compares the time passed with what the route predicted for it", () => {
    // Four minutes passed; the route got only 160 s shorter: 1.5 times as slow.
    const p = run(at(0, 600), at(1, 560), at(2, 520), at(3, 480), at(4, 440));
    expect(progressOf(p, 480)).toEqual({ ratio: 1.5, share: 0.25 });
  });

  it("says nothing until there's enough driving to judge", () => {
    expect(progressOf(startPace(), 600)).toBeUndefined();
    expect(progressOf(run(at(0, 600), at(1, 540)), 540)).toBeUndefined();
  });

  it("leaves out time standing still and across a stop", () => {
    const standing = run(at(0, 600), at(10, 600, 1, 0.01));
    expect([standing.observed, standing.predicted]).toEqual([0, 0]);
    const acrossStop = run(at(0, 60), at(1, 900, 2));
    expect([acrossStop.observed, acrossStop.predicted]).toEqual([0, 0]);
  });

  it("counts a detour as time without progress", () => {
    const p = run(at(0, 600), at(1, 700));
    expect([p.observed, p.predicted]).toEqual([60, 0]);
  });
});
