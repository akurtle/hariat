import {
  forecastEta,
  type EtaForecast,
  type Route,
  type SavedTrip,
  type SavedTripSummary,
} from "@hariat/shared";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { fetchRoute } from "@/features/directions/api";
import { pinLetter, stopColor, type Pin } from "@/features/places/pins";
import type { ShownAlert } from "./disruptions";
import { isUnsaved, takeOffer } from "./unsaved";
import { deleteAllTrips, deleteTrip, getTrip, listTrips, setTripStatus, takeReroute } from "./api";

export type TripsScreen = "list" | "detail" | "running";

export interface TripsState {
  screen: TripsScreen;
  trips: SavedTripSummary[] | null;
  listError: string | null;
  loadingList: boolean;
  trip: SavedTrip | null;
  tripError: string | null;
  /** The trip's route right now, with live traffic: refreshed when the trip is opened. */
  route: Route | null;
  /** When it would arrive, leaving now. */
  eta: EtaForecast | null;
  routeError: string | null;
  loadingRoute: boolean;
  /** An action on the open trip is in flight (start, finish, delete). */
  busy: boolean;
  pins: Pin[];
  refresh: () => void;
  open: (id: string) => void;
  back: () => void;
  /** Forgets everything (another person is using the app now). */
  reset: () => void;
  /** Deletes every saved trip. */
  removeAll: () => Promise<void>;
  remove: () => Promise<void>;
  /** Marks the trip started; `inApp` also switches to trip mode. */
  start: (inApp: boolean) => Promise<void>;
  /** Runs a trip that isn't saved, straight away (see unsaved.ts). */
  startUnsaved: (trip: SavedTrip) => void;
  finish: () => Promise<void>;
  /** Reads the open trip again, after the planner changed it. Trip mode carries on. */
  reloadTrip: () => Promise<void>;
  /** Takes a route offered on a disruption card. False if it couldn't be taken. */
  acceptReroute: (shown: ShownAlert) => Promise<boolean>;
  /** Leaves trip mode without finishing the trip. */
  leaveTripMode: () => void;
}

const message = (err: unknown) => (err instanceof Error ? err.message : "Something went wrong.");

export function useTrips(active: boolean): TripsState {
  const [screen, setScreen] = useState<TripsScreen>("list");
  const [trips, setTrips] = useState<SavedTripSummary[] | null>(null);
  const [listError, setListError] = useState<string | null>(null);
  const [loadingList, setLoadingList] = useState(false);
  const [trip, setTrip] = useState<SavedTrip | null>(null);
  const [tripError, setTripError] = useState<string | null>(null);
  const [route, setRoute] = useState<Route | null>(null);
  const [routeAt, setRouteAt] = useState(0);
  const [routeError, setRouteError] = useState<string | null>(null);
  const [loadingRoute, setLoadingRoute] = useState(false);
  const [busy, setBusy] = useState(false);
  // Ignore answers for a trip that's no longer the open one.
  const openId = useRef<string | null>(null);

  // Bumped by refresh(); the effect below does the loading.
  const [reload, setReload] = useState(0);
  const refresh = useCallback(() => {
    setLoadingList(true);
    setListError(null);
    setReload((n) => n + 1);
  }, []);

  // Load the list whenever the tab is opened (so a trip saved in Ask shows up) or refreshed.
  useEffect(() => {
    if (!active || screen !== "list") return;
    let cancelled = false;
    listTrips()
      .then((r) => {
        if (cancelled) return;
        setTrips(r.trips);
        setListError(null);
      })
      .catch((err: unknown) => !cancelled && setListError(message(err)))
      .finally(() => !cancelled && setLoadingList(false));
    return () => {
      cancelled = true;
    };
  }, [active, screen, reload]);

  const open = useCallback((id: string) => {
    openId.current = id;
    setScreen("detail");
    setTrip(null);
    setTripError(null);
    setRoute(null);
    setRouteError(null);
    // The last trip's route may still be on its way; its answer will be ignored.
    setLoadingRoute(false);
    getTrip(id)
      .then((t) => {
        if (openId.current !== id) return;
        setTrip(t);
        setLoadingRoute(true);
        return fetchRoute({
          stops: t.stops.map(({ lat, lng }) => ({ lat, lng })),
          mode: t.mode,
          ...(t.avoid.length > 0 && { avoid: t.avoid }),
          // The route chosen at Confirm, not Google's default.
          ...(t.via.length > 0 && { via: t.via }),
        })
          .then((r) => {
            if (openId.current !== id) return;
            setRoute(r);
            setRouteAt(Date.now());
          })
          .catch((err: unknown) => openId.current === id && setRouteError(message(err)))
          .finally(() => openId.current === id && setLoadingRoute(false));
      })
      .catch((err: unknown) => openId.current === id && setTripError(message(err)));
  }, []);

  const back = useCallback(() => {
    openId.current = null;
    setScreen("list");
    setTrip(null);
    setRoute(null);
    setLoadingRoute(false);
  }, []);

  const reset = useCallback(() => {
    back();
    setTrips(null);
    setListError(null);
    setTripError(null);
  }, [back]);

  const removeAll = useCallback(async () => {
    setBusy(true);
    setListError(null);
    try {
      await deleteAllTrips();
      setTrips([]);
    } catch (err) {
      setListError(message(err));
    } finally {
      setBusy(false);
    }
  }, []);

  /** Runs an action on the open trip; errors show on the trip, not as a crash. */
  const act = useCallback(
    async (run: (t: SavedTrip) => Promise<void>) => {
      if (!trip) return;
      setBusy(true);
      setTripError(null);
      try {
        await run(trip);
      } catch (err) {
        setTripError(message(err));
      } finally {
        setBusy(false);
      }
    },
    [trip],
  );

  const remove = useCallback(
    () =>
      act(async (t) => {
        await deleteTrip(t.id);
        back();
      }),
    [act, back],
  );

  const start = useCallback(
    (inApp: boolean) =>
      act(async (t) => {
        setTrip(await setTripStatus(t.id, "active"));
        if (inApp) setScreen("running");
      }),
    [act],
  );

  const startUnsaved = useCallback((t: SavedTrip) => {
    openId.current = null;
    setTrip(t);
    setTripError(null);
    setRoute(null);
    setRouteError(null);
    setLoadingRoute(false);
    setScreen("running");
  }, []);

  const finish = useCallback(
    () =>
      act(async (t) => {
        if (isUnsaved(t)) return back();
        setTrip(await setTripStatus(t.id, "completed"));
        setScreen("detail");
      }),
    [act, back],
  );

  const reloadTrip = useCallback(
    () =>
      act(async (t) => {
        if (!isUnsaved(t)) setTrip(await getTrip(t.id));
      }),
    [act],
  );

  /** Takes a route offered on a disruption card. False if it couldn't be taken. */
  const acceptReroute = useCallback(
    async (shown: ShownAlert) => {
      let taken = false;
      await act(async (t) => {
        setTrip(
          isUnsaved(t) ? takeOffer(t, shown) : await takeReroute(t.id, shown.alert.reroute!.id),
        );
        taken = true;
      });
      return taken;
    },
    [act],
  );

  const leaveTripMode = useCallback(() => setScreen("detail"), []);

  const eta = useMemo(
    () => (trip && route ? tripEta(trip, route, 0, routeAt) : null),
    [trip, route, routeAt],
  );
  const pins = useMemo(() => (trip ? tripPins(trip) : []), [trip]);

  return {
    screen,
    trips,
    listError,
    loadingList,
    trip,
    tripError,
    route,
    eta,
    routeError,
    loadingRoute,
    busy,
    pins,
    refresh,
    open,
    back,
    reset,
    removeAll,
    remove,
    start,
    startUnsaved,
    finish,
    reloadTrip,
    acceptReroute,
    leaveTripMode,
  };
}

/** The arrival range for the stops after `reached`, on a route leaving at `departAt`. */
export function tripEta(
  trip: SavedTrip,
  route: Route,
  reached: number,
  departAt: number,
  progress?: { ratio: number; share: number },
): EtaForecast | null {
  const deadline = trip.deadlineAt ? Date.parse(trip.deadlineAt) : null;
  return forecastEta({
    legs: route.legs,
    dwellMinutes: trip.stops.slice(reached + 1).map((s) => s.dwellMinutes),
    mode: trip.mode,
    departAt,
    utcOffsetMinutes: -new Date(departAt).getTimezoneOffset(),
    seed: trip.id,
    // Yesterday's deadline says nothing about starting the trip again today.
    deadlineAt: deadline && deadline > departAt ? deadline : null,
    ...(progress && { progress }),
  });
}

/** A, B, C… in the same colours as the proposal card and the Directions form. */
export function tripPins(trip: SavedTrip): Pin[] {
  return trip.stops.map((s, i) => ({
    key: `trip:${trip.id}:${i}`,
    letter: pinLetter(i),
    color: stopColor(i),
    groupIndex: i,
    place: { id: `${trip.id}:${i}`, name: s.name, address: s.address, lat: s.lat, lng: s.lng },
  }));
}
