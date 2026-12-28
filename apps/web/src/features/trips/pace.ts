import { metersBetween, type LatLng } from "@hariat/shared";

/** Less movement than this between two route refreshes is a stop, not slow driving. */
const MOVED_M = 100;
/** Driving time to compare before it says anything about the rest of the trip. */
const ENOUGH_S = 120;

/** How the drive so far compares with what each route refresh predicted. */
export interface Pace {
  /** Seconds that passed, and seconds the route said that driving would take. */
  observed: number;
  predicted: number;
  last: Refresh | null;
}

export interface Refresh {
  /** The stop being headed for, and the route's time to it. */
  next: number;
  toNextSeconds: number;
  at: number;
  here: LatLng;
}

export const startPace = (): Pace => ({ observed: 0, predicted: 0, last: null });

/** Adds a route refresh. Time spent standing still, or across a stop, isn't counted. */
export function addRefresh(pace: Pace, now: Refresh): Pace {
  const { last } = pace;
  if (!last || last.next !== now.next || metersBetween(last.here, now.here) < MOVED_M) {
    return { ...pace, last: now };
  }
  return {
    observed: pace.observed + (now.at - last.at) / 1000,
    // A detour can leave more to drive than before: no progress was made.
    predicted: pace.predicted + Math.max(0, last.toNextSeconds - now.toNextSeconds),
    last: now,
  };
}

/** For the forecast: observed against predicted, and how much of the driving is done. */
export function progressOf(pace: Pace, remainingSeconds: number) {
  if (pace.predicted < ENOUGH_S) return undefined;
  return {
    ratio: pace.observed / pace.predicted,
    share: pace.predicted / (pace.predicted + remainingSeconds),
  };
}
