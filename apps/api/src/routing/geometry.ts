import { EARTH_RADIUS_M, type LatLng } from "@hariat/shared";

/**
 * Small, flat-earth geometry for ranking places against a route. Over a city's
 * distances an equirectangular projection is within a fraction of a percent,
 * which is plenty for ordering search results.
 */

const RAD = Math.PI / 180;

/** Metres east and north of `origin`. */
function project(p: LatLng, origin: LatLng) {
  return {
    x: (p.lng - origin.lng) * RAD * Math.cos(origin.lat * RAD) * EARTH_RADIUS_M,
    y: (p.lat - origin.lat) * RAD * EARTH_RADIUS_M,
  };
}

export function metresBetween(a: LatLng, b: LatLng): number {
  const { x, y } = project(b, a);
  return Math.hypot(x, y);
}

/** Shortest distance from a point to a path (a polyline), in metres. */
export function distanceToPath(p: LatLng, path: LatLng[]): number {
  if (path.length === 0) return Infinity;
  if (path.length === 1) return metresBetween(p, path[0]!);
  let best = Infinity;
  for (let i = 1; i < path.length; i++) {
    const a = project(path[i - 1]!, p);
    const b = project(path[i]!, p);
    // The point is the origin of this projection: find the closest point on segment a–b to it.
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const len2 = dx * dx + dy * dy;
    const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, -(a.x * dx + a.y * dy) / len2));
    best = Math.min(best, Math.hypot(a.x + t * dx, a.y + t * dy));
  }
  return best;
}

/** The point halfway along a path, by distance travelled. */
export function midpointOf(path: LatLng[]): LatLng | undefined {
  if (path.length <= 1) return path[0];
  const legs = path.slice(1).map((p, i) => metresBetween(path[i]!, p));
  let left = legs.reduce((n, d) => n + d, 0) / 2;
  for (let i = 0; i < legs.length; i++) {
    if (left <= legs[i]! || i === legs.length - 1) {
      const t = legs[i]! === 0 ? 0 : Math.min(1, left / legs[i]!);
      const a = path[i]!;
      const b = path[i + 1]!;
      return { lat: a.lat + (b.lat - a.lat) * t, lng: a.lng + (b.lng - a.lng) * t };
    }
    left -= legs[i]!;
  }
  return path.at(-1);
}

/** Places sorted by how far they sit from the route, closest first (a stable sort). */
export function byDistanceToPath<T extends LatLng>(places: T[], path: LatLng[]): T[] {
  return places
    .map((p) => ({ p, d: distanceToPath(p, path) }))
    .sort((a, b) => a.d - b.d)
    .map(({ p }) => p);
}
