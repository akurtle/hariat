import { describe, expect, it } from "vitest";
import {
  angleDelta,
  bearingDeg,
  damp,
  dampAngle,
  distanceM,
  interpolate,
  latFromMercatorY,
  lerpAngle,
  lngFromMercatorX,
  mercatorX,
  mercatorY,
  metersPerPixel,
  normalizeDeg,
} from "./geo";

const STJ = { lat: 47.5615, lng: -52.7126 };

describe("distanceM", () => {
  it("measures a degree of latitude as about 111 km", () => {
    expect(distanceM({ lat: 0, lng: 0 }, { lat: 1, lng: 0 })).toBeCloseTo(111_195, -1);
  });

  it("shrinks a degree of longitude with latitude", () => {
    const d = distanceM(STJ, { lat: STJ.lat, lng: STJ.lng + 1 });
    expect(d).toBeCloseTo(111_195 * Math.cos((STJ.lat * Math.PI) / 180), -2);
  });

  it("is zero for the same point", () => {
    expect(distanceM(STJ, STJ)).toBe(0);
  });
});

describe("bearingDeg", () => {
  it("gives the compass points", () => {
    expect(bearingDeg(STJ, { lat: STJ.lat + 0.01, lng: STJ.lng })).toBeCloseTo(0, 5);
    expect(bearingDeg(STJ, { lat: STJ.lat, lng: STJ.lng + 0.01 })).toBeCloseTo(90, 1);
    expect(bearingDeg(STJ, { lat: STJ.lat - 0.01, lng: STJ.lng })).toBeCloseTo(180, 5);
    expect(bearingDeg(STJ, { lat: STJ.lat, lng: STJ.lng - 0.01 })).toBeCloseTo(270, 1);
  });

  it("follows the great circle, not the rhumb line, over long distances", () => {
    // London to New York sets off west-north-west, though New York is south of London.
    expect(bearingDeg({ lat: 51.5074, lng: -0.1278 }, { lat: 40.7128, lng: -74.006 })).toBeCloseTo(
      288.3,
      0,
    );
  });
});

describe("interpolate", () => {
  it("returns the ends at 0 and 1 and the midpoint between", () => {
    const b = { lat: 47.57, lng: -52.7 };
    const out = { lat: 0, lng: 0 };
    interpolate(STJ, b, 0, out);
    expect(out.lat).toBeCloseTo(STJ.lat, 9);
    expect(out.lng).toBeCloseTo(STJ.lng, 9);
    interpolate(STJ, b, 1, out);
    expect(out.lat).toBeCloseTo(b.lat, 9);
    expect(out.lng).toBeCloseTo(b.lng, 9);
    interpolate(STJ, b, 0.5, out);
    expect(distanceM(STJ, out)).toBeCloseTo(distanceM(out, b), 3);
  });

  it("handles a zero-length segment", () => {
    const out = interpolate(STJ, STJ, 0.5, { lat: 0, lng: 0 });
    expect(out).toEqual({ lat: STJ.lat, lng: STJ.lng });
  });
});

describe("angles", () => {
  it("wraps into [0, 360)", () => {
    expect(normalizeDeg(-10)).toBe(350);
    expect(normalizeDeg(370)).toBe(10);
    expect(normalizeDeg(360)).toBe(0);
  });

  it("turns the short way across north", () => {
    expect(angleDelta(350, 10)).toBe(20);
    expect(angleDelta(10, 350)).toBe(-20);
    expect(lerpAngle(350, 10, 0.5)).toBeCloseTo(0, 9);
  });
});

describe("damp", () => {
  it("is frame-rate independent: one 1/30 s step equals two 1/60 s steps", () => {
    const one = damp(0, 100, 5, 1 / 30);
    const two = damp(damp(0, 100, 5, 1 / 60), 100, 5, 1 / 60);
    expect(one).toBeCloseTo(two, 9);
  });

  it("damps angles across north without spinning round", () => {
    const a = dampAngle(350, 10, 5, 1 / 60);
    expect(angleDelta(350, a)).toBeGreaterThan(0);
    expect(angleDelta(a, 10)).toBeGreaterThan(0);
  });
});

describe("Mercator", () => {
  it("round-trips", () => {
    expect(lngFromMercatorX(mercatorX(STJ.lng))).toBeCloseTo(STJ.lng, 9);
    expect(latFromMercatorY(mercatorY(STJ.lat))).toBeCloseTo(STJ.lat, 9);
  });

  it("puts metres per pixel at about 0.4 at zoom 17 in St. John's", () => {
    expect(metersPerPixel(STJ.lat, 17)).toBeCloseTo(0.4, 1);
  });
});
