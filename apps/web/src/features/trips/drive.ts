import { metersBetween, type DisruptionGeometry, type LatLng } from "@hariat/shared";

/** The simulated drive (demo tools): a pretend position moving along the route line. */
export interface Drive {
  path: LatLng[];
  along: number;
  /** Metres off to the side of the line, once told to leave the route. */
  off: number;
  leaving: boolean;
}

/** About 90 km/h: quick enough to watch, slow enough for the refreshes to keep up. */
export const DRIVE_STEP_M = 25;
const OFF_STEP_M = 40;
const OFF_MAX_M = 160;
const M_PER_DEG = 111_195;

export const startDrive = (path: LatLng[]): Drive => ({ path, along: 0, off: 0, leaving: false });

/** One second later. */
export function stepDrive(d: Drive): Drive {
  return {
    ...d,
    along: Math.min(pathLength(d.path), d.along + DRIVE_STEP_M),
    off: d.leaving ? Math.min(OFF_MAX_M, d.off + OFF_STEP_M) : 0,
  };
}

/** Where the drive is now. */
export function driveAt(d: Drive): LatLng | null {
  const at = pointAlong(d.path, d.along);
  if (!at || d.off === 0) return at;
  // Sideways from the way the road runs here.
  const a = pointAlong(d.path, Math.max(0, d.along - 10))!;
  const b = pointAlong(d.path, d.along + 10)!;
  const east = (b.lng - a.lng) * Math.cos((at.lat * Math.PI) / 180);
  const north = b.lat - a.lat;
  const length = Math.hypot(east, north) || 1;
  return {
    lat: at.lat - (east / length) * (d.off / M_PER_DEG),
    lng: at.lng + ((north / length) * (d.off / M_PER_DEG)) / Math.cos((at.lat * Math.PI) / 180),
  };
}

export function pathLength(path: LatLng[]): number {
  return path.slice(1).reduce((n, p, i) => n + metersBetween(path[i]!, p), 0);
}

/** The point this many metres along a path; its end if it's shorter. */
export function pointAlong(path: LatLng[], metres: number): LatLng | null {
  let left = metres;
  for (let i = 1; i < path.length; i++) {
    const a = path[i - 1]!;
    const b = path[i]!;
    const d = metersBetween(a, b);
    if (left <= d && d > 0) {
      const t = left / d;
      return { lat: a.lat + (b.lat - a.lat) * t, lng: a.lng + (b.lng - a.lng) * t };
    }
    left -= d;
  }
  return path.at(-1) ?? null;
}

/** About 40 m of the route halfway through what's left: where a demo closes the road. */
export function stretchAhead(path: LatLng[]): DisruptionGeometry | null {
  const middle = pathLength(path) / 2;
  const from = pointAlong(path, middle - 20);
  const to = pointAlong(path, middle + 20);
  if (middle < 200 || !from || !to) return null;
  return {
    type: "LineString",
    coordinates: [
      [from.lng, from.lat],
      [to.lng, to.lat],
    ],
  };
}
