import { describe, expect, it } from "vitest";
import { metersBetween } from "@hariat/shared";
import { advance, isFinished, markReached, nextStop, startProgress } from "./progress";

// SYNTHETIC points around St. John's.
const A = { lat: 47.5613, lng: -52.7539 };
const B = { lat: 47.5658, lng: -52.7076 };
const C = { lat: 47.5701, lng: -52.6819 };
const nearB = { lat: 47.5662, lng: -52.7076 }; // ~45 m north of B

describe("trip progress", () => {
  it("measures straight-line distance", () => {
    expect(metersBetween(A, A)).toBe(0);
    expect(metersBetween(B, nearB)).toBeGreaterThan(40);
    expect(metersBetween(B, nearB)).toBeLessThan(50);
    expect(Math.round(metersBetween(A, B) / 100) / 10).toBeCloseTo(3.5, 1);
  });

  it("starts with the origin reached and heads for the first stop", () => {
    const p = startProgress(3);
    expect(nextStop(p)).toBe(1);
    expect(isFinished(p)).toBe(false);
  });

  it("advances only when close to the next stop", () => {
    const p = startProgress(3);
    expect(advance(p, A, [A, B, C], 75)).toEqual(p);
    expect(nextStop(advance(p, nearB, [A, B, C], 75))).toBe(2);
    expect(advance(p, nearB, [A, B, C], 30)).toEqual(p);
  });

  it("doesn't skip a stop when passing near a later one first", () => {
    const p = startProgress(3);
    expect(advance(p, C, [A, B, C], 75)).toEqual(p);
  });

  it("finishes at the destination, and the I'm-here button can't go past it", () => {
    let p = startProgress(2);
    p = markReached(p);
    expect(isFinished(p)).toBe(true);
    expect(markReached(p)).toEqual(p);
    expect(advance(p, B, [A, B], 75)).toEqual(p);
  });
});
