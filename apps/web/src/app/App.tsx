import { roundLatLng } from "@hariat/shared";
import type { MapLibreMap } from "maplibre-gl";
import { useCallback, useMemo, useRef, useState } from "react";
import { Panel, type PanelTab } from "@/components/Panel";
import { ChatView } from "@/features/chat/components/ChatView";
import { useChat } from "@/features/chat/useChat";
import { DirectionsView } from "@/features/directions/components/DirectionsView";
import { formPins } from "@/features/directions/stops";
import { useDirections } from "@/features/directions/useDirections";
import { LocateButton } from "@/features/location/components/LocateButton";
import { LocationNotice } from "@/features/location/components/LocationNotice";
import { useLocation } from "@/features/location/useLocation";
import { MapView } from "@/features/map/components/MapView";
import { PreferencesView } from "@/features/preferences/components/PreferencesView";
import { usePreferences } from "@/features/preferences/usePreferences";
import { TripsView } from "@/features/trips/components/TripsView";
import { useTripRun } from "@/features/trips/useTripRun";
import { useTrips } from "@/features/trips/useTrips";

type View = "ask" | "directions" | "trips" | "preferences";
const TABS: PanelTab<View>[] = [
  { key: "ask", label: "Ask" },
  { key: "directions", label: "Directions" },
  { key: "trips", label: "Trips" },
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
  const onDirections = view === "directions";
  const onTrips = view === "trips";
  // In trip mode: the route from here; otherwise the trip's route right now.
  const tripPath = running ? (run.route?.path ?? null) : (trips.route?.path ?? null);
  const tripRoutes = useMemo(
    () => (tripPath ? [{ path: tripPath, selected: true }] : []),
    [tripPath],
  );
  const map = onTrips
    ? { pins: trips.pins, routes: tripRoutes, onSelectRoute: undefined }
    : onDirections
      ? { pins: routePins, routes: directions.mapRoutes, onSelectRoute: directions.selectRoute }
      : { pins: chat.pins, routes: chat.routes, onSelectRoute: chat.chooseMapRoute };

  return (
    <div className="app">
      <MapView
        mapRef={mapRef}
        panelRef={panelRef}
        pins={map.pins}
        routes={map.routes}
        onSelectRoute={map.onSelectRoute}
        selectedKey={view === "ask" ? chat.selectedKey : null}
        onSelect={(key) => view === "ask" && chat.activeId && chat.select(chat.activeId, key)}
        follow={onTrips && running}
        userLocation={location.position}
        controls={<LocateButton status={location.status} onClick={location.locate} />}
      />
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
          />
        ) : onDirections ? (
          <DirectionsView
            directions={directions}
            getNear={getCenter}
            userLocation={location.position}
            locate={location.locate}
          />
        ) : (
          <ChatView chat={chat} onPrefill={openInDirections} onOpenTrips={openTrips} />
        )}
      </Panel>
    </div>
  );
}
