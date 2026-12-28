import type { EtaForecast, LatLng, Route, SavedTrip } from "@hariat/shared";
import { useEffect, useMemo, useRef, useState } from "react";
import { config } from "@/config/env";
import { fetchRoute } from "@/features/directions/api";
import { checkOffRoute, startOffRoute, type OffRouteState } from "./offRoute";
import { addRefresh, progressOf, startPace, type Pace } from "./pace";
import { tripEta } from "./useTrips";
import { skippedVia, viaAhead } from "./via";
import {
  advance,
  isFinished,
  markReached,
  nextStop,
  startProgress,
  type Progress,
} from "./progress";

export interface TripRun {
  progress: Progress | null;
  /** Index of the stop being headed for, or null once arrived (or not running). */
  next: number | null;
  finished: boolean;
  /** Route from where you are now through the stops still ahead (live traffic). */
  route: Route | null;
  /** When you'll likely arrive, from here, given the drive so far. */
  eta: EtaForecast | null;
  routeError: string | null;
  /** Off the route line, and a new route from here is on its way. */
  offRoute: boolean;
  /** Marks the next stop reached by hand (GPS can be off by tens of metres). */
  markHere: () => void;
}

interface RunState {
  /** The trip being run; progress resets when it changes or a new run starts. */
  key: string | null;
  progress: Progress | null;
  /** The position progress was last checked against. */
  checked: LatLng | null;
  offRoute: OffRouteState;
  /** Times this run has gone off the route; each one asks for a re-route. */
  detours: number;
  /** The trip's via points left behind: passed, or on a leg left by a detour. */
  skippedVia: ReadonlySet<number>;
}

const idle = (key: string | null, stopCount: number | null): RunState => ({
  key,
  progress: stopCount !== null ? startProgress(stopCount) : null,
  checked: null,
  offRoute: startOffRoute(),
  detours: 0,
  skippedVia: new Set(),
});

/**
 * Trip mode: follows the position, ticks stops off within config.trips.arriveRadiusM,
 * and refreshes the remaining route from the current position every
 * config.trips.rerouteMs, whenever a stop is reached, and as soon as the position
 * leaves the route line (config.trips.offRoute). The position goes to the API (and
 * Google Routes) for those refreshes only; it isn't stored.
 */
export function useTripRun(
  trip: SavedTrip | null,
  running: boolean,
  position: LatLng | null,
  /** Accuracy radius of `position` in metres, if the browser gave one. */
  accuracyM: number | null = null,
): TripRun {
  const key = running && trip ? trip.id : null;
  const [state, setState] = useState<RunState>(() => idle(null, null));
  const [route, setRoute] = useState<Route | null>(null);
  const [routeError, setRouteError] = useState<string | null>(null);
  const [pace, setPace] = useState<Pace>(startPace);

  // Adjust state while rendering (React's pattern for state that follows props):
  // a new run starts from the origin with no route yet; a new position may tick off
  // the next stop, or count towards being off the route.
  if (state.key !== key) {
    setState(idle(key, key && trip ? trip.stops.length : null));
    setRoute(null);
    setRouteError(null);
    setPace(startPace());
  } else if (state.progress && trip && position && position !== state.checked) {
    const offRoute = checkOffRoute(
      state.offRoute,
      position,
      accuracyM,
      route?.path ?? null,
      config.trips.offRoute,
    );
    const detoured = offRoute.offRoute && !state.offRoute.offRoute;
    const leg = (nextStop(state.progress) ?? 1) - 1;
    setState({
      ...state,
      progress: advance(state.progress, position, trip.stops, config.trips.arriveRadiusM),
      checked: position,
      offRoute,
      detours: state.detours + (detoured ? 1 : 0),
      skippedVia: skippedVia(
        trip.via,
        state.skippedVia,
        position,
        leg,
        config.trips.arriveRadiusM,
        detoured,
      ),
    });
  }

  const progress = state.key === key ? state.progress : null;
  const next = progress ? nextStop(progress) : null;
  const hasPosition = position !== null;

  // The re-route timer reads the latest position without restarting on every fix.
  const positionRef = useRef(position);
  useEffect(() => {
    positionRef.current = position;
  }, [position]);

  // Re-route from here: now (first fix, a stop was reached, or off the route), then
  // on a timer. Off-route re-routes are spaced by offRoute.minGapMs to cap Routes calls.
  const stops = trip?.stops;
  const mode = trip?.mode;
  const avoid = trip?.avoid;
  const via = trip?.via;
  // Read by the timer like the position: a via point passed changes the next re-route only.
  const skippedRef = useRef<ReadonlySet<number>>(new Set());
  const skipped = state.key === key ? state.skippedVia : null;
  useEffect(() => {
    skippedRef.current = skipped ?? new Set();
  }, [skipped]);
  const detours = state.key === key ? state.detours : 0;
  const lastRerouteAt = useRef(0);
  const detoursHandled = useRef(detours);
  useEffect(() => {
    if (next === null || !hasPosition || !stops || !mode) return;
    let cancelled = false;
    const reroute = () => {
      const here = positionRef.current;
      if (!here) return;
      lastRerouteAt.current = Date.now();
      const ahead = via ? viaAhead(via, next, skippedRef.current) : [];
      fetchRoute({
        stops: [here, ...stops.slice(next).map(({ lat, lng }) => ({ lat, lng }))],
        mode,
        ...(avoid && avoid.length > 0 && { avoid }),
        ...(ahead.length > 0 && { via: ahead }),
      })
        .then((r) => {
          if (cancelled) return;
          setRoute(r);
          setRouteError(null);
          const toNextSeconds = r.legs[0]?.durationSeconds ?? 0;
          setPace((p) => addRefresh(p, { next, toNextSeconds, at: Date.now(), here }));
        })
        .catch((err: unknown) => {
          if (!cancelled) setRouteError(err instanceof Error ? err.message : "Routing failed.");
        });
    };
    // Only a new detour waits; a new run resets detours to 0 and starts at once.
    const forDetour = detours > detoursHandled.current;
    detoursHandled.current = detours;
    const wait = forDetour
      ? Math.max(0, lastRerouteAt.current + config.trips.offRoute.minGapMs - Date.now())
      : 0;
    const first = setTimeout(reroute, wait);
    const timer = setInterval(reroute, config.trips.rerouteMs);
    return () => {
      cancelled = true;
      clearTimeout(first);
      clearInterval(timer);
    };
  }, [next, hasPosition, stops, mode, avoid, via, detours]);

  const eta = useMemo(() => {
    if (!trip || !route || next === null || !pace.last) return null;
    return tripEta(trip, route, next - 1, pace.last.at, progressOf(pace, route.durationSeconds));
  }, [trip, route, next, pace]);

  return {
    progress,
    next,
    finished: progress ? isFinished(progress) : false,
    route: next === null ? null : route,
    // Not while the route is still the one to the stop just reached.
    eta:
      route && trip && next !== null && route.legs.length === trip.stops.length - next ? eta : null,
    routeError,
    // Shown until the new route is in (a different path than the one judged off).
    offRoute:
      next !== null &&
      state.key === key &&
      state.offRoute.offRoute &&
      state.offRoute.path === (route?.path ?? null),
    markHere: () => setState((s) => (s.progress ? { ...s, progress: markReached(s.progress) } : s)),
  };
}
