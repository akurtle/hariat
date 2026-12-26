import { metersBetween, type LatLng } from "@hariat/shared";

/**
 * How far through the trip the traveller is. `reached` is the index of the last
 * stop reached: 0 at the start (the origin counts as reached), the last index
 * when they've arrived.
 */
export interface Progress {
  reached: number;
  stopCount: number;
}

export const startProgress = (stopCount: number): Progress => ({ reached: 0, stopCount });

/** The stop being headed for, or null once the destination is reached. */
export const nextStop = (p: Progress): number | null =>
  p.reached < p.stopCount - 1 ? p.reached + 1 : null;

export const isFinished = (p: Progress) => nextStop(p) === null;

/** Marks the next stop reached (the "I'm here" button). */
export function markReached(p: Progress): Progress {
  const next = nextStop(p);
  return next === null ? p : { ...p, reached: next };
}

/**
 * Advances when the position is within `radiusM` of the next stop. Only the next
 * stop counts, so passing near a later stop on the way doesn't skip one.
 */
export function advance(
  p: Progress,
  position: LatLng,
  stops: readonly LatLng[],
  radiusM: number,
): Progress {
  const next = nextStop(p);
  if (next === null) return p;
  return metersBetween(position, stops[next]!) <= radiusM ? { ...p, reached: next } : p;
}
