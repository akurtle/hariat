import type { LatLng, Route, RouteAvoid, TravelMode } from "@hariat/shared";
import type { MapLibreMap } from "maplibre-gl";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type RefObject,
} from "react";
import { config } from "@/config/env";
import { measure, viewPadding } from "@/features/map/padding";
import type { RunnableTrip, TripRun } from "@/features/trips/useTripRun";
import { DriveController } from "./DriveController";
import { IDLE_SNAPSHOT, type DriveSnapshot } from "./snapshot";
import { travelProfile } from "./travel";

export type DriveMode = "demo" | "live";

export interface DriveStop extends LatLng {
  name: string;
}

/** What a drive follows: the Directions route, or a saved trip already running. */
export interface DriveSource {
  kind: "directions" | "trip";
  /** Changes for every new drive, so trip progress starts over. */
  key: string;
  title: string;
  /** Origin first, destination last. */
  stops: DriveStop[];
  mode: TravelMode;
  avoid?: RouteAvoid[];
  /** The provider's route when the drive started. */
  route: Route;
}

export interface DriveSession {
  source: DriveSource;
  mode: DriveMode;
}

export interface DriveState {
  session: DriveSession | null;
  snapshot: DriveSnapshot;
  /** For live drives of the Directions route: the run useTripRun follows (GPS, re-routes). */
  runnable: RunnableTrip | null;
  start: (source: DriveSource, mode: DriveMode) => void;
  end: () => void;
  enter3d: () => void;
  exit2d: () => void;
  recenter: () => void;
  play: () => void;
  pause: () => void;
  restart: () => void;
  setSpeed: (factor: number) => void;
  /** Live drives: a GPS fix, and a new route from the trip run (see useDriveFeed). */
  fix: (p: LatLng, accuracyM: number | null) => void;
  setRoute: (path: readonly LatLng[], stopsAhead: readonly LatLng[]) => void;
  /** The map is drive-controlled: MapView must not move the camera. */
  ownsCamera: boolean;
}

/**
 * React's handle on the 3D drive. The DriveController does the per-frame work
 * on the existing map; this hook keeps only the session and a throttled
 * snapshot in state, so the panel re-renders a few times a second at most.
 */
export function useDrive(
  mapRef: RefObject<MapLibreMap | null>,
  panelRef: RefObject<HTMLElement | null>,
  /** The Drive tab is open. */
  visible: boolean,
): DriveState {
  const [snapshot, setSnapshot] = useState<DriveSnapshot>(IDLE_SNAPSHOT);
  const [session, setSession] = useState<DriveSession | null>(null);
  const ctl = useRef<DriveController | null>(null);

  // One controller per map. MapView's effect (a child) has made the map by now.
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    const c = new DriveController(
      map,
      config.drive,
      () => {
        const p = viewPadding(...measure(panelRef.current));
        return { top: p.top ?? 0, right: p.right ?? 0, bottom: p.bottom ?? 0, left: p.left ?? 0 };
      },
      setSnapshot,
    );
    ctl.current = c;
    return () => {
      c.destroy();
      ctl.current = null;
      setSnapshot(IDLE_SNAPSHOT);
    };
  }, [mapRef, panelRef]);

  // Before MapView's own effects, so the map is flat again before another tab frames its pins.
  useLayoutEffect(() => {
    ctl.current?.setVisible(visible);
  }, [visible]);

  const start = useCallback((source: DriveSource, mode: DriveMode) => {
    const route = source.route;
    const travel = travelProfile(source.mode);
    setSession({ source, mode });
    ctl.current?.start(
      mode,
      route.path,
      source.stops.slice(1),
      travel,
      mode === "demo"
        ? {
            // The provider's own average speed for this route (and mode), so 1× is real time.
            baseMps:
              route.durationSeconds > 0
                ? route.distanceMeters / route.durationSeconds
                : travel.fallbackMps,
            factor: config.drive.demoSpeed,
          }
        : undefined,
    );
  }, []);

  const end = useCallback(() => {
    ctl.current?.end();
    setSession(null);
  }, []);

  const runnable = useMemo<RunnableTrip | null>(() => {
    if (!session || session.mode !== "live" || session.source.kind !== "directions") return null;
    const s = session.source;
    return { id: s.key, stops: s.stops, mode: s.mode, ...(s.avoid && { avoid: s.avoid }) };
  }, [session]);

  return {
    session,
    snapshot,
    runnable,
    start,
    end,
    enter3d: useCallback(() => ctl.current?.enter(), []),
    exit2d: useCallback(() => ctl.current?.exit(), []),
    recenter: useCallback(() => ctl.current?.recenter(), []),
    play: useCallback(() => ctl.current?.play(), []),
    pause: useCallback(() => ctl.current?.pause(), []),
    restart: useCallback(() => ctl.current?.restart(), []),
    setSpeed: useCallback((f: number) => ctl.current?.setSpeed(f), []),
    fix: useCallback((p: LatLng, a: number | null) => ctl.current?.fix(p, a), []),
    setRoute: useCallback(
      (path: readonly LatLng[], stops: readonly LatLng[]) => ctl.current?.setRoute(path, stops),
      [],
    ),
    ownsCamera: visible && (session !== null || snapshot.camera !== "overview"),
  };
}

/**
 * Live drives: passes GPS fixes and re-routes from the trip run to the car.
 * The run is the existing trip logic (useTripRun): stop arrival, off-route
 * detection and re-routing through Google Routes are not duplicated here.
 */
export function useDriveFeed(
  drive: DriveState,
  run: TripRun | null,
  position: LatLng | null,
  accuracyM: number | null,
): void {
  const { fix, setRoute } = drive;
  const live = drive.session?.mode === "live" ? drive.session : null;

  useEffect(() => {
    if (live && position) fix(position, accuracyM);
  }, [live, position, accuracyM, fix]);

  const path = run?.route?.path ?? null;
  const next = run?.next ?? null;
  const nextRef = useRef(next);
  useEffect(() => {
    nextRef.current = next;
  }, [next]);
  useEffect(() => {
    if (!live || !path) return;
    // A re-route runs from here through the stops still ahead.
    setRoute(path, live.source.stops.slice(nextRef.current ?? 1));
  }, [live, path, setRoute]);
}
