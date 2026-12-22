import type { LatLng, Route, SavedTrip } from "@hariat/shared";
import { useEffect, useRef, useState } from "react";
import { config } from "@/config/env";
import { fetchRoute } from "@/features/directions/api";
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
  routeError: string | null;
  /** Marks the next stop reached by hand (GPS can be off by tens of metres). */
  markHere: () => void;
}

interface RunState {
  /** The trip being run; progress resets when it changes or a new run starts. */
  key: string | null;
  progress: Progress | null;
  /** The position progress was last checked against. */
  checked: LatLng | null;
}

/**
 * Trip mode: follows the position, ticks stops off within config.trips.arriveRadiusM,
 * and refreshes the remaining route from the current position every
 * config.trips.rerouteMs and whenever a stop is reached. The position goes to the
 * API (and Google Routes) for those refreshes only; it isn't stored.
 */
export function useTripRun(
  trip: SavedTrip | null,
  running: boolean,
  position: LatLng | null,
): TripRun {
  const key = running && trip ? trip.id : null;
  const [state, setState] = useState<RunState>({ key: null, progress: null, checked: null });
  const [route, setRoute] = useState<Route | null>(null);
  const [routeError, setRouteError] = useState<string | null>(null);

  // Adjust state while rendering (React's pattern for state that follows props):
  // a new run starts from the origin; a new position may tick off the next stop.
  if (state.key !== key) {
    setState({
      key,
      progress: key && trip ? startProgress(trip.stops.length) : null,
      checked: null,
    });
  } else if (state.progress && trip && position && position !== state.checked) {
    setState({
      key,
      progress: advance(state.progress, position, trip.stops, config.trips.arriveRadiusM),
      checked: position,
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

  // Re-route from here: now (first fix, or a stop was reached), then on a timer.
  const stops = trip?.stops;
  const mode = trip?.mode;
  useEffect(() => {
    if (next === null || !hasPosition || !stops || !mode) return;
    let cancelled = false;
    const reroute = () => {
      const here = positionRef.current;
      if (!here) return;
      fetchRoute({
        stops: [here, ...stops.slice(next).map(({ lat, lng }) => ({ lat, lng }))],
        mode,
      })
        .then((r) => {
          if (cancelled) return;
          setRoute(r);
          setRouteError(null);
        })
        .catch((err: unknown) => {
          if (!cancelled) setRouteError(err instanceof Error ? err.message : "Routing failed.");
        });
    };
    reroute();
    const timer = setInterval(reroute, config.trips.rerouteMs);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [next, hasPosition, stops, mode]);

  return {
    progress,
    next,
    finished: progress ? isFinished(progress) : false,
    route: next === null ? null : route,
    routeError,
    markHere: () => setState((s) => (s.progress ? { ...s, progress: markReached(s.progress) } : s)),
  };
}
