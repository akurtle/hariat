import type { TripRun } from "@/features/trips/useTripRun";
import type { DriveSnapshot } from "./snapshot";
import type { DriveSession } from "./useDrive";

/**
 * What the drive's panel and map banner say, from the session, the car's
 * snapshot and (live) the trip run. Pure, so the wording rules are tested.
 *
 * The route data has no manoeuvres, so the banner names the next stop rather
 * than inventing turn instructions. Distances left are measured along the
 * provider's own route line. Live arrival is the provider's: when its route
 * was computed plus its duration. The demo has no real clock to arrive by, so
 * it shows the provider's duration for the part left, prorated by distance,
 * and says that it is an estimate.
 */
export interface DriveStatus {
  /** Index into the session's stops of the stop being headed for; null once arrived. */
  next: number | null;
  arrived: boolean;
  toNextM: number | null;
  leftM: number | null;
  /** Live: the provider's arrival time. */
  arrival: { seconds: number; from: Date } | null;
  /** Demo: driving time left at real speed, prorated from the provider's duration. */
  remainingEstimateS: number | null;
  /** Live, before there's a fix or a route from here. */
  waiting: "location" | "route" | null;
}

export function driveStatus(
  session: DriveSession,
  snap: DriveSnapshot,
  run: TripRun | null,
): DriveStatus {
  const stops = session.source.stops;
  if (session.mode === "demo") {
    const arrived = snap.arrived;
    const next = arrived
      ? null
      : Math.min(stops.length - 1, (snap.nextOnLine ?? stops.length - 2) + 1);
    const share = snap.leftM !== null && snap.lengthM ? snap.leftM / snap.lengthM : null;
    return {
      next,
      arrived,
      toNextM: arrived ? null : snap.toNextM,
      leftM: snap.leftM,
      arrival: null,
      remainingEstimateS: share === null ? null : session.source.route.durationSeconds * share,
      waiting: null,
    };
  }

  const arrived = run?.finished ?? false;
  const route = run?.route ?? null;
  const next = arrived ? null : (run?.next ?? 1);
  return {
    next,
    arrived,
    // Along the line once the car is on it; Google's leg distance until then.
    toNextM: arrived
      ? null
      : ((snap.hasPosition ? snap.toNextM : null) ?? route?.legs[0]?.distanceMeters ?? null),
    leftM: arrived ? 0 : snap.hasPosition ? snap.leftM : (route?.distanceMeters ?? null),
    arrival:
      route && run?.routeAt && !arrived
        ? { seconds: route.durationSeconds, from: run.routeAt }
        : null,
    remainingEstimateS: null,
    waiting: arrived ? null : !snap.hasPosition ? "location" : !route ? "route" : null,
  };
}
