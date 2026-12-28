import { EARTH_RADIUS_M, type LatLng, type Route } from "@hariat/shared";

const M_PER_DEG = (Math.PI * EARTH_RADIUS_M) / 180;

/** What's left of a route: to the next stop, and to the end (driving only). */
export interface Remaining {
  nextMeters: number;
  nextSeconds: number;
  totalMeters: number;
  totalSeconds: number;
}

/**
 * What's left right now, between route refreshes: the provider's numbers, less the share
 * of the first leg's line already behind this position. No request is made. `route` starts
 * where the last refresh was, and its first leg ends at the next stop.
 */
export function remainingFrom(route: Route, position: LatLng): Remaining {
  const leg = route.legs[0] ?? route;
  const legShare = route.distanceMeters > 0 ? leg.distanceMeters / route.distanceMeters : 1;
  const left = 1 - doneShare(route.path, position, Math.min(1, legShare));
  const nextMeters = leg.distanceMeters * left;
  const nextSeconds = leg.durationSeconds * left;
  return {
    nextMeters,
    nextSeconds,
    totalMeters: route.distanceMeters - leg.distanceMeters + nextMeters,
    totalSeconds: route.durationSeconds - leg.durationSeconds + nextSeconds,
  };
}

/**
 * How much of the first leg is behind the position, 0 to 1. The leg is the first `legShare`
 * of the line; later legs aren't searched, as they may come back along the same road.
 */
function doneShare(path: LatLng[], p: LatLng, legShare: number): number {
  // A flat plane centred on the position, as in offRoute.ts.
  const kx = Math.cos((p.lat * Math.PI) / 180) * M_PER_DEG;
  const points = path.map((q) => ({ x: (q.lng - p.lng) * kx, y: (q.lat - p.lat) * M_PER_DEG }));
  const lengths = points.slice(1).map((b, i) => Math.hypot(b.x - points[i]!.x, b.y - points[i]!.y));
  const legLength = lengths.reduce((n, l) => n + l, 0) * legShare;
  if (legLength === 0) return 0;

  let before = 0;
  let nearest = Infinity;
  let along = 0;
  for (let i = 0; i < lengths.length && before < legLength; i++) {
    const a = points[i]!;
    const b = points[i + 1]!;
    const length = lengths[i]!;
    if (length === 0) continue;
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const end = Math.min(1, (legLength - before) / length);
    const t = Math.min(end, Math.max(0, -(a.x * dx + a.y * dy) / (length * length)));
    const distance = Math.hypot(a.x + t * dx, a.y + t * dy);
    if (distance < nearest) {
      nearest = distance;
      along = before + t * length;
    }
    before += length;
  }
  return Math.min(1, along / legLength);
}
