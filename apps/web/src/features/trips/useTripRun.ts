import type { LatLng, Route, RouteAvoid, TravelMode } from "@hariat/shared";
import { useEffect, useRef, useState } from "react";
import { config } from "@/config/env";
import { fetchRoute } from "@/features/directions/api";
import { checkOffRoute, startOffRoute, type OffRouteState } from "./offRoute";
import {
  advance,
  isFinished,
  markReached,
  nextStop,
  startProgress,
  type Progress,
} from "./progress";

/**
 * What a run needs from a trip. A saved trip has all of it; the 3D Drive tab
 * runs a route from the Directions form through the same logic.
 */
export interface RunnableTrip {
  id: string;
  stops: readonly LatLng[];
  mode: TravelMode;
  avoid?: readonly RouteAvoid[];
}

export interface TripRun {
  progress: Progress | null;
  /** Index of the stop being headed for, or null once arrived (or not running). */
  next: number | null;
  finished: boolean;
  /** Route from where you are now through the stops still ahead (live traffic). */
  route: Route | null;
  /** When `route` was computed, for "arrive around �". */
  routeAt: Date | null;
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
}

const idle = (key: string | null, stopCount: number | null): RunState => ({
  key,
  progress: stopCount !== null ? startProgress(stopCount) : null,
  checked: null,
  offRoute: startOffRoute(),
  detours: 0,
});

/**
 * Trip mode: follows the position, ticks stops off within config.trips.arriveRadiusM,
 * and refreshes the remaining route from the current position every
 * config.trips.rerouteMs, whenever a stop is reached, and as soon as the position
 * leaves the route line (config.trips.offRoute). The position goes to the API (and
 * Google Routes) for those refreshes only; it isn't stored.
 */
export function useTripRun(
  trip: RunnableTrip | null,
  running: boolean,
  position: LatLng | null,
  /** Accuracy radius of `position` in metres, if the browser gave one. */
  accuracyM: number | null = null,
): TripRun {
  const key = running && trip ? trip.id : null;
  const [state, setState] = useState<RunState>(() => idle(null, null));
  const [route, setRoute] = useState<Route | null>(null);
  const [routeAt, setRouteAt] = useState<Date | null>(null);
  const [routeError, setRouteError] = useState<string | null>(null);

  // Adjust state while rendering (React's pattern for state that follows props):
  // a new run starts from the origin with no route yet; a new position may tick off
  // the next stop, or count towards being off the route.
  if (state.key !== key) {
    setState(idle(key, key && trip ? trip.stops.length : null));
    setRoute(null);
    setRouteError(null);
  } else if (state.progress && trip && position && position !== state.checked) {
    const offRoute = checkOffRoute(
      state.offRoute,
      position,
      accuracyM,
      route?.path ?? null,
      config.trips.offRoute,
    );
    setState({
      ...state,
      progress: advance(state.progress, position, trip.stops, config.trips.arriveRadiusM),
      checked: position,
      offRoute,
      detours: state.detours + (offRoute.offRoute && !state.offRoute.offRoute ? 1 : 0),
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
      fetchRoute({
        stops: [here, ...stops.slice(next).map(({ lat, lng }) => ({ lat, lng }))],
        mode,
        ...(avoid && avoid.length > 0 && { avoid: [...avoid] }),
      })
        .then((r) => {
          if (cancelled) return;
          setRoute(r);
          setRouteAt(new Date());
          setRouteError(null);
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
  }, [next, hasPosition, stops, mode, avoid, detours]);

  return {
    progress,
    next,
    finished: progress ? isFinished(progress) : false,
    route: next === null ? null : route,
    routeAt: next === null ? null : routeAt,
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
