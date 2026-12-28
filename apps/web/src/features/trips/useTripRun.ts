import {
  DISRUPTION_LIMITS,
  type EtaForecast,
  type LatLng,
  type Route,
  type SavedTrip,
} from "@hariat/shared";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { config } from "@/config/env";
import { watchRoute } from "./api";
import { addDelays, stillAhead, type Delays, type ShownAlert } from "./disruptions";
import { checkOffRoute, startOffRoute, type OffRouteState } from "./offRoute";
import { addRefresh, progressOf, startPace, type Pace } from "./pace";
import { remainingFrom, type Remaining } from "./remaining";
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
  /** What's left on it from this very position: counts down between refreshes. */
  remaining: Remaining | null;
  /** When you'll likely arrive, from here, given the drive so far. */
  eta: EtaForecast | null;
  routeError: string | null;
  /** Off the route line, and a new route from here is on its way. */
  offRoute: boolean;
  /** Marks the next stop reached by hand (GPS can be off by tens of metres). */
  markHere: () => void;
  /** Disruptions ahead that haven't been dealt with. */
  alerts: ShownAlert[];
  /** The last refresh couldn't read the disruption list. */
  unchecked: boolean;
  /** The arrival range on a route from here, worked out at a given time (ms). */
  etaOf: (route: Route, at: number) => EtaForecast | null;
  /** Puts an alert away: it isn't shown again on this trip. */
  dismiss: (id: string) => void;
  /** Checks now. With an alert's id, that one is looked at afresh. */
  checkAgain: (id?: string) => void;
  /** After a reroute was taken: every other offer was worked out for the old route. */
  rerouted: (id: string) => void;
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
  /** The via points those indices are into: a reroute replaces them. */
  via: SavedTrip["via"] | null;
}

const idle = (key: string | null, stopCount: number | null): RunState => ({
  key,
  progress: stopCount !== null ? startProgress(stopCount) : null,
  checked: null,
  offRoute: startOffRoute(),
  detours: 0,
  skippedVia: new Set(),
  via: null,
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
  const [alerts, setAlerts] = useState<ShownAlert[]>([]);
  const [unchecked, setUnchecked] = useState(false);
  const [checks, setChecks] = useState(0);

  // Adjust state while rendering (React's pattern for state that follows props):
  // a new run starts from the origin with no route yet; a new position may tick off
  // the next stop, or count towards being off the route.
  if (state.key !== key) {
    setState(idle(key, key && trip ? trip.stops.length : null));
    setRoute(null);
    setRouteError(null);
    setPace(startPace());
    setAlerts([]);
    setUnchecked(false);
  } else if (state.progress && trip && state.via !== trip.via) {
    // The trip was read again: another route, or changed stops. Those visited stay visited.
    const reached = Math.min(state.progress.reached, trip.stops.length - 1);
    setState({
      ...state,
      via: trip.via,
      skippedVia: new Set(),
      progress: { reached, stopCount: trip.stops.length },
    });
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
  // Kept for the whole run: one alert per disruption, and what traffic was like before.
  const stopsKey = trip?.stops.map((s) => `${s.lat},${s.lng}`).join(";");
  const shownRef = useRef(new Set<string>());
  const delaysRef = useRef<Delays>(new Map());
  useEffect(() => {
    shownRef.current = new Set();
    delaysRef.current = new Map();
    // Changed stops start it over: a closure put away before may be on the new way too.
  }, [key, stopsKey]);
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
      const left = stops.slice(next);
      watchRoute({
        route: {
          stops: [here, ...left.map(({ lat, lng }) => ({ lat, lng }))],
          mode,
          ...(avoid && avoid.length > 0 && { avoid }),
          ...(ahead.length > 0 && { via: ahead }),
        },
        dwellMinutes: left.map((s) => s.dwellMinutes ?? 0),
        ignore: [...shownRef.current].slice(-DISRUPTION_LIMITS.ignoreMax),
        delaysBefore: left.map((_, i) => delaysRef.current.get(next + i) ?? null),
      })
        .then(({ route: r, alert, ahead: known, checked }) => {
          if (cancelled) return;
          const jam = alert?.kind === "congestion";
          delaysRef.current = addDelays(delaysRef.current, r, next, jam);
          if (alert) shownRef.current.add(alert.id);
          const at = Date.now();
          setAlerts((old) => [
            ...(alert ? [{ alert, stop: next + alert.leg, route: r, at }] : []),
            ...stillAhead(old, next, known, checked).filter((a) => a.alert.id !== alert?.id),
          ]);
          setUnchecked(!checked);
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
  }, [next, hasPosition, stops, mode, avoid, via, detours, checks]);

  // Not while the route is still the one to the stop just reached.
  const current =
    route && trip && next !== null && route.legs.length === trip.stops.length - next ? route : null;
  const remaining = useMemo(
    () => (current && position ? remainingFrom(current, position) : null),
    [current, position],
  );

  const eta = useMemo(() => {
    if (!trip || !route || next === null || !pace.last) return null;
    return tripEta(trip, route, next - 1, pace.last.at, progressOf(pace, route.durationSeconds));
  }, [trip, route, next, pace]);

  const etaOf = useCallback(
    (r: Route, at: number) =>
      trip && next !== null && r.legs.length === trip.stops.length - next
        ? tripEta(trip, r, next - 1, at, progressOf(pace, r.durationSeconds))
        : null,
    [trip, next, pace],
  );
  const dismiss = useCallback(
    (id: string) => setAlerts((old) => old.filter((a) => a.alert.id !== id)),
    [],
  );
  const checkAgain = useCallback(
    (id?: string) => {
      if (id) {
        shownRef.current.delete(id);
        dismiss(id);
      }
      setChecks((n) => n + 1);
    },
    [dismiss],
  );
  const rerouted = useCallback((id: string) => {
    shownRef.current = new Set([id]);
    setAlerts([]);
  }, []);

  return {
    progress,
    next,
    finished: progress ? isFinished(progress) : false,
    route: next === null ? null : route,
    remaining,
    eta: current ? eta : null,
    routeError,
    // Shown until the new route is in (a different path than the one judged off).
    offRoute:
      next !== null &&
      state.key === key &&
      state.offRoute.offRoute &&
      state.offRoute.path === (route?.path ?? null),
    alerts: next === null ? [] : alerts.filter((a) => a.stop >= next),
    unchecked,
    etaOf,
    dismiss,
    checkAgain,
    rerouted,
    markHere: () => setState((s) => (s.progress ? { ...s, progress: markReached(s.progress) } : s)),
  };
}
