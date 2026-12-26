import type { LatLng } from "@hariat/shared";
import { angleDelta, bearingDeg, clamp, distanceM, interpolate, mercatorX, mercatorY } from "./geo";

/** A point on the route line, reused between frames to avoid allocation. */
export interface LinePoint extends LatLng {
  /** Bearing of the segment the point is on. */
  bearing: number;
  /** Index of that segment's first vertex. */
  index: number;
}

export const linePoint = (): LinePoint => ({ lat: 0, lng: 0, bearing: 0, index: 0 });

export interface Projection {
  /** Metres along the line to the closest point. */
  along: number;
  /** Metres from the projected point to the line. */
  offsetM: number;
}

/** Metres per degree of latitude, for the local flat projection in `project`. */
const M_PER_DEG = 111_320;

/**
 * The routing provider's polyline, indexed by distance so a position can move
 * along the real road geometry. Vertices are not assumed to be evenly spaced:
 * cumulative geodesic distances are precomputed once and looked up by binary
 * search. Consecutive duplicate vertices are dropped (zero-length segments have
 * no bearing).
 */
export class RouteLine {
  readonly points: readonly LatLng[];
  /** Metres from the start to each vertex. */
  readonly cumulative: Float64Array;
  readonly length: number;
  private readonly bearings: Float64Array;
  private readonly scratchA = linePoint();
  private readonly scratchB = linePoint();

  constructor(path: readonly LatLng[]) {
    const pts: LatLng[] = [];
    for (const p of path) {
      const last = pts[pts.length - 1];
      if (!last || distanceM(last, p) > 0.05) pts.push({ lat: p.lat, lng: p.lng });
    }
    this.points = pts;
    this.cumulative = new Float64Array(Math.max(1, pts.length));
    this.bearings = new Float64Array(Math.max(1, pts.length));
    for (let i = 1; i < pts.length; i++) {
      this.cumulative[i] = this.cumulative[i - 1]! + distanceM(pts[i - 1]!, pts[i]!);
      this.bearings[i - 1] = bearingDeg(pts[i - 1]!, pts[i]!);
    }
    if (pts.length > 1) this.bearings[pts.length - 1] = this.bearings[pts.length - 2]!;
    this.length = this.cumulative[pts.length - 1] ?? 0;
  }

  /** A line needs two distinct points to be driven along. */
  get usable(): boolean {
    return this.points.length >= 2;
  }

  /** Index of the segment containing distance `d` (binary search). */
  segmentAt(d: number): number {
    const c = this.cumulative;
    const last = this.points.length - 2;
    if (last < 0) return 0;
    if (d <= 0) return 0;
    if (d >= this.length) return last;
    let lo = 0;
    let hi = last;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (c[mid]! <= d) lo = mid;
      else hi = mid - 1;
    }
    return lo;
  }

  /** The point `d` metres along the line (clamped to its ends), written into `out`. */
  pointAt(d: number, out: LinePoint): LinePoint {
    const pts = this.points;
    if (pts.length === 0) return out;
    if (pts.length === 1) {
      out.lat = pts[0]!.lat;
      out.lng = pts[0]!.lng;
      out.bearing = 0;
      out.index = 0;
      return out;
    }
    const i = this.segmentAt(d);
    const start = this.cumulative[i]!;
    const len = this.cumulative[i + 1]! - start;
    const t = len > 0 ? clamp((d - start) / len, 0, 1) : 0;
    interpolate(pts[i]!, pts[i + 1]!, t, out);
    out.bearing = this.bearings[i]!;
    out.index = i;
    return out;
  }

  /**
   * The direction of travel at `d`, taken across a window from `behindM` back to
   * `aheadM` forward. Sampling across the window rounds off the line's sharp
   * vertices, so a heading never snaps at a corner.
   */
  headingAt(d: number, behindM: number, aheadM: number): number {
    if (!this.usable) return 0;
    const a = this.pointAt(d - behindM, this.scratchA);
    const b = this.pointAt(d + aheadM, this.scratchB);
    if (distanceM(a, b) < 0.5) return this.bearings[this.segmentAt(d)]!;
    return bearingDeg(a, b);
  }

  /**
   * The sharpest change of heading within the next `rangeM`, in degrees (0 on a
   * straight road). Used to slow the demo car and swing the camera before a turn.
   */
  turnAhead(d: number, rangeM: number, stepM = 10): number {
    if (!this.usable) return 0;
    const now = this.headingAt(d, 0, stepM);
    let worst = 0;
    for (let s = stepM; s <= rangeM && d + s < this.length; s += stepM) {
      worst = Math.max(worst, Math.abs(angleDelta(now, this.headingAt(d + s, 0, stepM))));
    }
    return worst;
  }

  /**
   * The closest point on the line to `p`. Searching only the window
   * [fromM, toM] keeps a looping route (or one that passes itself) from
   * snapping to the wrong pass.
   */
  project(p: LatLng, fromM = 0, toM = Infinity): Projection {
    if (!this.usable)
      return { along: 0, offsetM: this.points[0] ? distanceM(p, this.points[0]) : Infinity };
    const kx = Math.cos((p.lat * Math.PI) / 180) * M_PER_DEG;
    const pts = this.points;
    const first = this.segmentAt(Math.max(0, fromM));
    const last = toM >= this.length ? pts.length - 2 : this.segmentAt(toM);
    let best = Infinity;
    let along = 0;
    let ax = (pts[first]!.lng - p.lng) * kx;
    let ay = (pts[first]!.lat - p.lat) * M_PER_DEG;
    for (let i = first; i <= last; i++) {
      const bx = (pts[i + 1]!.lng - p.lng) * kx;
      const by = (pts[i + 1]!.lat - p.lat) * M_PER_DEG;
      const dx = bx - ax;
      const dy = by - ay;
      const len2 = dx * dx + dy * dy;
      const t = len2 === 0 ? 0 : clamp(-(ax * dx + ay * dy) / len2, 0, 1);
      const dist = Math.hypot(ax + t * dx, ay + t * dy);
      if (dist < best) {
        best = dist;
        const segLen = this.cumulative[i + 1]! - this.cumulative[i]!;
        along = this.cumulative[i]! + t * segLen;
      }
      ax = bx;
      ay = by;
    }
    return { along, offsetM: best };
  }

  /** Distances along the line of each stop, in order: each searched after the one before. */
  stopsAlong(stops: readonly LatLng[]): number[] {
    let from = 0;
    return stops.map((s) => {
      const { along } = this.project(s, from);
      from = along;
      return along;
    });
  }

  /** The part of the line from `d` to the end, as [lng, lat] pairs for GeoJSON. */
  coordinatesFrom(d: number): [number, number][] {
    if (!this.usable) return [];
    const at = this.pointAt(d, this.scratchA);
    const out: [number, number][] = [[at.lng, at.lat]];
    for (let i = at.index + 1; i < this.points.length; i++) {
      out.push([this.points[i]!.lng, this.points[i]!.lat]);
    }
    if (out.length === 1) out.push([at.lng, at.lat]);
    return out;
  }

  /** The part of the line from the start to `d`, as [lng, lat] pairs for GeoJSON. */
  coordinatesTo(d: number): [number, number][] {
    if (!this.usable) return [];
    const at = this.pointAt(d, this.scratchA);
    const out: [number, number][] = [];
    for (let i = 0; i <= at.index; i++) out.push([this.points[i]!.lng, this.points[i]!.lat]);
    out.push([at.lng, at.lat]);
    return out;
  }

  /** Bounding box in Mercator units, from distance `d` to the end. */
  mercatorBounds(d = 0): { minX: number; minY: number; maxX: number; maxY: number } {
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const [lng, lat] of this.coordinatesFrom(d)) {
      const x = mercatorX(lng);
      const y = mercatorY(lat);
      minX = Math.min(minX, x);
      maxX = Math.max(maxX, x);
      minY = Math.min(minY, y);
      maxY = Math.max(maxY, y);
    }
    return { minX, minY, maxX, maxY };
  }
}
