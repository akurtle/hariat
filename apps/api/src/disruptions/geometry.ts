import type { DisruptionGeometry, LatLng } from "@hariat/shared";
import { distanceToPath, metresBetween } from "../routing/geometry";

/** A route line is simplified and roads have width: this close (metres) counts as on it. */
export const BUFFER_M = 30;
/** What's within this distance of the traveller is under the wheels already, not ahead. */
export const PASSED_M = 50;

const toPoint = ([lng, lat]: readonly [number, number]): LatLng => ({ lat, lng });

/** Whether two segments cross (touching at an end is caught by the distance check). */
function cross(a: LatLng, b: LatLng, c: LatLng, d: LatLng): boolean {
  const side = (p: LatLng, q: LatLng, r: LatLng) =>
    Math.sign((q.lng - p.lng) * (r.lat - p.lat) - (q.lat - p.lat) * (r.lng - p.lng));
  return side(a, b, c) * side(a, b, d) < 0 && side(c, d, a) * side(c, d, b) < 0;
}

function segmentDistance(a: LatLng, b: LatLng, c: LatLng, d: LatLng): number {
  if (cross(a, b, c, d)) return 0;
  return Math.min(
    distanceToPath(a, [c, d]),
    distanceToPath(b, [c, d]),
    distanceToPath(c, [a, b]),
    distanceToPath(d, [a, b]),
  );
}

/** Ray casting. Holes count as outside. */
function inPolygon(p: LatLng, rings: LatLng[][]): boolean {
  let inside = false;
  for (const ring of rings) {
    for (let i = 1; i < ring.length; i++) {
      const a = ring[i - 1]!;
      const b = ring[i]!;
      if (
        a.lat > p.lat !== b.lat > p.lat &&
        p.lng < ((b.lng - a.lng) * (p.lat - a.lat)) / (b.lat - a.lat) + a.lng
      ) {
        inside = !inside;
      }
    }
  }
  return inside;
}

const linesOf = (g: DisruptionGeometry): LatLng[][] =>
  g.type === "LineString" ? [g.coordinates.map(toPoint)] : g.coordinates.map((r) => r.map(toPoint));

/** Whether a place is in the area or within the buffer of it. */
export function isAt(p: LatLng, geometry: DisruptionGeometry): boolean {
  const lines = linesOf(geometry);
  if (geometry.type === "Polygon" && inPolygon(p, lines)) return true;
  return lines.some((line) => distanceToPath(p, line) <= BUFFER_M);
}

export function lengthOf(path: LatLng[]): number {
  let m = 0;
  for (let i = 1; i < path.length; i++) m += metresBetween(path[i - 1]!, path[i]!);
  return m;
}

/** The path from `metres` along it. */
export function pathFrom(path: LatLng[], metres: number): LatLng[] {
  let left = metres;
  for (let i = 1; i < path.length; i++) {
    const a = path[i - 1]!;
    const b = path[i]!;
    const d = metresBetween(a, b);
    if (left < d) {
      const t = left / d;
      return [
        { lat: a.lat + (b.lat - a.lat) * t, lng: a.lng + (b.lng - a.lng) * t },
        ...path.slice(i),
      ];
    }
    left -= d;
  }
  return path.slice(-1);
}

/**
 * How far along the path (metres, to the start of a stretch of the line) it first meets the
 * disruption, or null. The first PASSED_M metres don't count: it's too late to turn off there.
 */
export function meetsAt(path: LatLng[], geometry: DisruptionGeometry): number | null {
  const ahead = pathFrom(path, PASSED_M);
  const lines = linesOf(geometry);
  let along = PASSED_M;
  for (let i = 1; i < ahead.length; i++) {
    const a = ahead[i - 1]!;
    const b = ahead[i]!;
    const length = metresBetween(a, b);
    const inside = geometry.type === "Polygon" && inPolygon(a, lines);
    if (inside) return along;
    let hit = false;
    for (const line of lines) {
      for (let j = 1; j < line.length && !hit; j++) {
        hit = segmentDistance(a, b, line[j - 1]!, line[j]!) <= BUFFER_M;
      }
    }
    if (hit) return along + firstNear(a, b, length, geometry);
    along += length;
  }
  return null;
}

/** Where on one long straight stretch the disruption starts, to within about 10 m. */
function firstNear(a: LatLng, b: LatLng, length: number, geometry: DisruptionGeometry): number {
  const steps = Math.min(2_000, Math.ceil(length / 10));
  for (let i = 0; i <= steps; i++) {
    const t = steps === 0 ? 0 : i / steps;
    const p = { lat: a.lat + (b.lat - a.lat) * t, lng: a.lng + (b.lng - a.lng) * t };
    if (isAt(p, geometry)) return length * t;
  }
  return 0;
}

/** The path with a point at least every `step` metres: a straight road has only two corners. */
export function sampled(path: LatLng[], step = 100, max = 500): LatLng[] {
  const gap = Math.max(step, lengthOf(path) / max);
  return path.flatMap((p, i) => {
    const from = path[i - 1];
    if (!from) return [p];
    const n = Math.max(1, Math.ceil(metresBetween(from, p) / gap));
    return Array.from({ length: n }, (_, k) => {
      const t = (k + 1) / n;
      return { lat: from.lat + (p.lat - from.lat) * t, lng: from.lng + (p.lng - from.lng) * t };
    });
  });
}
