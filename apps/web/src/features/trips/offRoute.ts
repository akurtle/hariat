import { EARTH_RADIUS_M, type LatLng } from "@hariat/shared";

/** Metres per degree of latitude (and of longitude at the equator). */
const M_PER_DEG = (Math.PI * EARTH_RADIUS_M) / 180;

/** A fix this many times its own accuracy radius from the line is really off it. */
export const ACCURACY_FACTOR = 1.5;

/**
 * Shortest distance in metres from a point to a polyline. Projects onto a flat
 * plane centred on the point, which is accurate to well under a metre at the few
 * hundred metres that matter here. (Not for routes crossing the antimeridian.)
 */
export function distanceToPathM(p: LatLng, path: LatLng[]): number {
  if (path.length === 0) return Infinity;
  const kx = Math.cos((p.lat * Math.PI) / 180) * M_PER_DEG;
  const xy = (q: LatLng) => ({ x: (q.lng - p.lng) * kx, y: (q.lat - p.lat) * M_PER_DEG });

  let a = xy(path[0]!);
  let best = Math.hypot(a.x, a.y);
  for (let i = 1; i < path.length; i++) {
    const b = xy(path[i]!);
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const len2 = dx * dx + dy * dy;
    // Closest point on segment a-b to the origin (the point itself).
    const t = len2 === 0 ? 0 : Math.min(1, Math.max(0, -(a.x * dx + a.y * dy) / len2));
    best = Math.min(best, Math.hypot(a.x + t * dx, a.y + t * dy));
    a = b;
  }
  return best;
}

export interface OffRouteOptions {
  /** A fix further than this from the route line counts as a miss (at good accuracy). */
  thresholdM: number;
  /** Misses in a row before the traveller counts as off the route. */
  fixes: number;
}

/**
 * Off-route detection for one route line. Once `offRoute` is set it stays set
 * until a new route arrives (a different `path`), so one detour asks for one
 * re-route, not one per GPS fix.
 */
export interface OffRouteState {
  /** The route line the misses were counted against. */
  path: LatLng[] | null;
  /** Consecutive fixes off the line. */
  misses: number;
  offRoute: boolean;
}

export const startOffRoute = (): OffRouteState => ({ path: null, misses: 0, offRoute: false });

/** How far off the line counts as a miss: wider when the fix itself is vague. */
export const missDistanceM = (thresholdM: number, accuracyM: number | null) =>
  Math.max(thresholdM, ACCURACY_FACTOR * (accuracyM ?? 0));

/**
 * Takes one GPS fix. The miss distance grows with the fix's accuracy radius, so
 * a vague fix can't fake a detour, but a large detour is still caught.
 */
export function checkOffRoute(
  state: OffRouteState,
  position: LatLng,
  accuracyM: number | null,
  path: LatLng[] | null,
  { thresholdM, fixes }: OffRouteOptions,
): OffRouteState {
  const s = path === state.path ? state : { path, misses: 0, offRoute: false };
  if (s.offRoute || !path || path.length < 2) return s;

  if (distanceToPathM(position, path) <= missDistanceM(thresholdM, accuracyM)) {
    return s.misses === 0 ? s : { ...s, misses: 0 };
  }
  const misses = s.misses + 1;
  return { path, misses, offRoute: misses >= fixes };
}
