import { describe, expect, it } from "vitest";
import {
  AVATARS,
  buildShadowQuad,
  FLOATS_PER_VERTEX,
  PERSON_HEIGHT_M,
  type Avatar,
} from "./avatars";

const KINDS: Avatar[] = ["car", "bike", "person"];

function extent(mesh: Float32Array) {
  const e = { maxX: 0, maxY: 0, minZ: Infinity, maxZ: -Infinity };
  for (let i = 0; i < mesh.length; i += FLOATS_PER_VERTEX) {
    e.maxX = Math.max(e.maxX, Math.abs(mesh[i]!));
    e.maxY = Math.max(e.maxY, Math.abs(mesh[i + 1]!));
    e.minZ = Math.min(e.minZ, mesh[i + 2]!);
    e.maxZ = Math.max(e.maxZ, mesh[i + 2]!);
  }
  return e;
}

/** Vertices whose animation weights (swing, spin) are non-zero. */
function animated(mesh: Float32Array, slot: 9 | 10): number {
  let n = 0;
  for (let i = 0; i < mesh.length; i += FLOATS_PER_VERTEX) if (mesh[i + slot] !== 0) n++;
  return n;
}

describe.each(KINDS)("%s mesh", (kind) => {
  const spec = AVATARS[kind];
  const mesh = spec.build();
  const vertices = mesh.length / FLOATS_PER_VERTEX;

  it("is whole triangles, and small", () => {
    expect(Number.isInteger(vertices)).toBe(true);
    expect(vertices % 3).toBe(0);
    expect(vertices).toBeLessThan(2_000);
  });

  it("stands on the ground within its footprint, facing +y", () => {
    const e = extent(mesh);
    expect(e.minZ).toBeCloseTo(0, 3);
    expect(e.maxY).toBeLessThanOrEqual(spec.lengthM / 2 + 0.05);
    expect(e.maxX).toBeLessThanOrEqual(spec.widthM / 2 + 0.05);
  });

  it("has unit normals and colours in 0..1", () => {
    for (let i = 0; i < mesh.length; i += FLOATS_PER_VERTEX) {
      expect(Math.hypot(mesh[i + 3]!, mesh[i + 4]!, mesh[i + 5]!)).toBeCloseTo(1, 4);
      for (let c = 6; c < 9; c++) {
        expect(mesh[i + c]).toBeGreaterThanOrEqual(0);
        expect(mesh[i + c]).toBeLessThanOrEqual(1);
      }
    }
  });
});

describe("avatar animation", () => {
  it("keeps the car rigid", () => {
    const car = AVATARS.car.build();
    expect(animated(car, 9) + animated(car, 10)).toBe(0);
  });

  it("swings the walker's limbs, about pivots on their own body", () => {
    const person = AVATARS.person.build();
    expect(animated(person, 9)).toBeGreaterThan(0);
    expect(animated(person, 10)).toBe(0);
    for (let i = 0; i < person.length; i += FLOATS_PER_VERTEX) {
      if (person[i + 9] === 0) continue;
      expect(person[i + 12]).toBeGreaterThan(0.5);
      expect(person[i + 12]).toBeLessThan(PERSON_HEIGHT_M);
    }
  });

  it("rolls the bike's wheels about their axles and pumps the rider's legs", () => {
    const bike = AVATARS.bike.build();
    expect(animated(bike, 10)).toBeGreaterThan(0);
    expect(animated(bike, 9)).toBeGreaterThan(0);
    for (let i = 0; i < bike.length; i += FLOATS_PER_VERTEX) {
      if (bike[i + 10] === 0) continue;
      // Every rolling vertex lies within one wheel radius of its own axle.
      const r = Math.hypot(bike[i + 1]! - bike[i + 11]!, bike[i + 2]! - bike[i + 12]!);
      expect(r).toBeLessThanOrEqual(0.341);
    }
  });

  it("has a two-triangle unit shadow quad", () => {
    expect(buildShadowQuad()).toHaveLength(6 * 4);
  });
});
