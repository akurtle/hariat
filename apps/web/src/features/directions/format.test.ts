import { describe, expect, it } from "vitest";
import { formatArrival, formatDistance, formatDuration } from "./format";

describe("formatDistance", () => {
  it.each([
    [0, "0 m"],
    [44, "40 m"],
    [999, "1.0 km"],
    [1000, "1.0 km"],
    [5210, "5.2 km"],
    [12_600, "13 km"],
  ])("%i m → %s", (m, text) => {
    expect(formatDistance(m)).toBe(text);
  });
});

describe("formatDuration", () => {
  it.each([
    [10, "1 min"],
    [742, "12 min"],
    [3600, "1 h"],
    [5400, "1 h 30 min"],
  ])("%i s → %s", (s, text) => {
    expect(formatDuration(s)).toBe(text);
  });
});

describe("formatArrival", () => {
  it("adds the duration to now", () => {
    const now = new Date(2026, 11, 22, 15, 50);
    expect(formatArrival(15 * 60, now, "en-CA")).toMatch(/^4:05\s?p\.?m\.?$/i);
  });
});
