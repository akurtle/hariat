import { roundLatLng } from "@hariat/shared";
import type { MapLibreMap } from "maplibre-gl";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Panel, type PanelTab } from "@/components/Panel";
import { ChatView } from "@/features/chat/components/ChatView";
import { useChat } from "@/features/chat/useChat";
import { DirectionsView } from "@/features/directions/components/DirectionsView";
import { formPins } from "@/features/directions/stops";
import { useDirections } from "@/features/directions/useDirections";
import { DriveHud } from "@/features/drive/components/DriveHud";
import { DriveView } from "@/features/drive/components/DriveView";
import { drivePins } from "@/features/drive/pins";
import { useDrive, useDriveFeed, type DriveMode } from "@/features/drive/useDrive";
import { LocateButton } from "@/features/location/components/LocateButton";
import { LocationNotice } from "@/features/location/components/LocationNotice";
import { useLocation } from "@/features/location/useLocation";
import { MapView } from "@/features/map/components/MapView";
import { PreferencesView } from "@/features/preferences/components/PreferencesView";
import { usePreferences } from "@/features/preferences/usePreferences";
import { TripsView } from "@/features/trips/components/TripsView";
import { useTripRun } from "@/features/trips/useTripRun";
import { useTrips } from "@/features/trips/useTrips";

type View = "ask" | "directions" | "trips" | "preferences" | "drive";
const TABS: PanelTab<View>[] = [
  { key: "ask", label: "Ask" },
  { key: "directions", label: "Directions" },
  { key: "trips", label: "Trips" },
  { key: "drive", label: "3D Drive" },
  { key: "preferences", label: "Preferences" },
];

/** The map fills the screen; the panel (trip planner or directions) floats over it. */
export function App() {
  const mapRef = useRef<MapLibreMap | null>(null);
  const panelRef = useRef<HTMLElement>(null);
  const [view, setView] = useState<View>("ask");
  const location = useLocation();

  // Searches are biased toward the map centre, coarsened before it leaves the browser.
  const getCenter = useCallback(() => {
    const c = mapRef.current?.getCenter();
    return c ? roundLatLng({ lat: c.lat, lng: c.lng }) : undefined;
  }, []);
  // The planner may start from "Your location", but only once the user has shared it.
  const here = location.position;
  const getHere = useCallback(() => here, [here]);
  const chat = useChat(getCenter, getHere, location.locate);
  const directions = useDirections();
  const trips = useTrips(view === "trips");
  const prefs = usePreferences(view === "preferences");
  const running = trips.screen === "running";
  const run = useTripRun(trips.trip, running, location.position, location.accuracyM);
  const openTrips = useCallback(() => setView("trips"), []);

  // 3D Drive: the camera and car run on the same map; a live drive of the Directions
  // route uses the same trip logic as a saved trip (stops, off-route, re-routes).
  const onDrive = view === "drive";
  const drive = useDrive(mapRef, panelRef, onDrive);
  const driveRun = useTripRun(
    drive.runnable,
    drive.runnable !== null,
    location.position,
    location.accuracyM,
  );
  const session = drive.session;
  const sessionRun =
    session?.mode === "live" ? (session.source.kind === "trip" ? run : driveRun) : null;
  useDriveFeed(drive, sessionRun, location.position, location.accuracyM);

  // A saved trip finished or left in the Trips tab ends its 3D drive too.
  const endDrive = drive.end;
  const followingTrip = session?.source.kind === "trip";
  useEffect(() => {
    if (followingTrip && !running) endDrive();
  }, [followingTrip, running, endDrive]);

  const tripRoute = run.route ?? trips.route;
  const startDrive = (kind: "directions" | "trip", mode: DriveMode) => {
    if (kind === "trip") {
      const t = trips.trip;
      if (!t || !running || !tripRoute) return;
      drive.start(
        {
          kind: "trip",
          key: `trip:${t.id}:${Date.now()}`,
          title: t.title,
          stops: t.stops.map((s) => ({ name: s.name, lat: s.lat, lng: s.lng })),
          mode: t.mode,
          avoid: t.avoid,
          route: tripRoute,
        },
        "live",
      );
      setView("drive");
      return;
    }
    const route = directions.route;
    const places = directions.form.stops.map((s) => s.place);
    if (!route || places.some((p) => !p)) return;
    const stops = places.map((p) => ({ name: p!.name, lat: p!.lat, lng: p!.lng }));
    // Called from the click, so the browser can ask for the location.
    if (mode === "live") location.watch();
    drive.start(
      {
        kind: "directions",
        key: `drive:${Date.now()}`,
        title: `${stops[0]!.name} to ${stops.at(-1)!.name}`,
        stops,
        mode: route.mode,
        route,
      },
      mode,
    );
  };

  const finishDrive = () => {
    const s = drive.session;
    drive.end();
    if (s?.mode !== "live") return;
    if (s.source.kind === "trip") {
      location.stopWatching();
      void trips.finish();
    } else if (!running) {
      location.stopWatching();
    }
  };

  // The AI fallback: open the Directions form with what the user asked for.
  const openInDirections = useCallback(
    (texts: string[]) => {
      directions.dispatch({ type: "prefill", texts });
      setView("directions");
    },
    [directions],
  );

  // The map shows whichever view is open.
  const routePins = useMemo(() => formPins(directions.form), [directions.form]);
  const sessionPins = useMemo(() => (session ? drivePins(session.source) : []), [session]);
  const onDirections = view === "directions";
  const onTrips = view === "trips";
  const map = onTrips
    ? {
        pins: trips.pins,
        // In trip mode: the route from here; otherwise the trip's route right now.
        route: running ? (run.route?.path ?? null) : (trips.route?.path ?? null),
      }
    : onDirections
      ? { pins: routePins, route: directions.route?.path ?? null }
      : onDrive
        ? // While driving, the drive draws its own split route line.
          session
          ? { pins: sessionPins, route: null }
          : { pins: routePins, route: directions.route?.path ?? null }
        : { pins: chat.pins, route: chat.route };

  return (
    <div className="app">
      <MapView
        mapRef={mapRef}
        panelRef={panelRef}
        pins={map.pins}
        route={map.route}
        selectedKey={view === "ask" ? chat.selectedKey : null}
        onSelect={(key) => view === "ask" && chat.activeId && chat.select(chat.activeId, key)}
        follow={onTrips && running}
        cameraLocked={drive.ownsCamera}
        userLocation={location.position}
        controls={<LocateButton status={location.status} onClick={location.locate} />}
      />
      {onDrive && <DriveHud drive={drive} run={sessionRun} />}
      {location.message && (
        <LocationNotice message={location.message} onDismiss={location.dismiss} />
      )}
      <Panel tabs={TABS} current={view} onChange={setView} panelRef={panelRef}>
        {view === "preferences" ? (
          <PreferencesView prefs={prefs} />
        ) : onTrips ? (
          <TripsView
            trips={trips}
            run={run}
            position={location.position}
            onStartInApp={location.watch}
            onStopFollowing={location.stopWatching}
            onDrive3d={() => startDrive("trip", "live")}
          />
        ) : onDirections ? (
          <DirectionsView
            directions={directions}
            getNear={getCenter}
            userLocation={location.position}
            locate={location.locate}
          />
        ) : onDrive ? (
          <DriveView
            drive={drive}
            directions={directions}
            getNear={getCenter}
            userLocation={location.position}
            locate={location.locate}
            runningTrip={
              running && trips.trip ? { title: trips.trip.title, route: tripRoute } : null
            }
            run={sessionRun}
            onStart={startDrive}
            onEnd={finishDrive}
          />
        ) : (
          <ChatView chat={chat} onPrefill={openInDirections} onOpenTrips={openTrips} />
        )}
      </Panel>
    </div>
  );
}
