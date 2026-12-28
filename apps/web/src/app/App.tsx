import { roundLatLng, type LatLng } from "@hariat/shared";
import type { MapLibreMap } from "maplibre-gl";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Panel, type PanelTab } from "@/components/Panel";
import { TopBar } from "@/components/TopBar";
import { AccountMenu } from "@/features/auth/components/AccountMenu";
import { SignInForm } from "@/features/auth/components/SignInForm";
import { AuthContext, useAuth } from "@/features/auth/useAuth";
import { ChatView } from "@/features/chat/components/ChatView";
import { useChat } from "@/features/chat/useChat";
import { DirectionsView } from "@/features/directions/components/DirectionsView";
import { formPins } from "@/features/directions/stops";
import { useDirections } from "@/features/directions/useDirections";
import { LocateButton } from "@/features/location/components/LocateButton";
import { LocationNotice } from "@/features/location/components/LocationNotice";
import { useLocation } from "@/features/location/useLocation";
import { DrivingLock } from "@/features/voice/components/DrivingLock";
import { useDriving } from "@/features/voice/useDriving";
import { useVoice } from "@/features/voice/useVoice";
import { MapView } from "@/features/map/components/MapView";
import { PreferencesView } from "@/features/preferences/components/PreferencesView";
import { usePreferences } from "@/features/preferences/usePreferences";
import { TripsView } from "@/features/trips/components/TripsView";
import { useSimulatedDrive } from "@/features/trips/useSimulatedDrive";
import { useTripRun } from "@/features/trips/useTripRun";
import { isUnsaved, unsavedTrip } from "@/features/trips/unsaved";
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
  const directions = useDirections();
  // Signing out, or someone else signing in, clears what the last person had on screen.
  const clearAll = useRef(() => {});
  const auth = useAuth(useCallback(() => clearAll.current(), []));
  const signedIn = !!auth.user;
  const trips = useTrips(view === "trips" && signedIn);
  const prefs = usePreferences(view === "preferences" && signedIn);
  const running = trips.screen === "running";
  // The demo's simulated drive needs the run's route, and the run needs its position.
  const [drivePath, setDrivePath] = useState<LatLng[] | null>(null);
  const drive = useSimulatedDrive(drivePath);
  const position = drive.position ?? location.position;
  const run = useTripRun(trips.trip, running, position, drive.position ? null : location.accuracyM);
  const runPath = run.route?.path ?? null;
  if (runPath !== drivePath) setDrivePath(runPath);

  // "Change trip": the planner works on the trip in progress until it ends.
  const [wantsChange, setWantsChange] = useState(false);
  const { trip } = trips;
  const { next } = run;
  const nextStop = next === null ? undefined : trip?.stops[next];
  if (wantsChange && !nextStop) setWantsChange(false);
  const changing = useMemo(
    () => (wantsChange && trip && next !== null ? { tripId: trip.id, next } : null),
    [wantsChange, trip, next],
  );
  // The planner may start from "Your location", but only once the user has shared it.
  const here = running ? position : location.position;
  const getHere = useCallback(() => here, [here]);
  const chat = useChat(
    getCenter,
    getHere,
    location.locate,
    changing,
    () => void trips.reloadTrip(),
  );
  const voice = useVoice({
    send: (text) => {
      setView("ask"); // the answer shows there
      return chat.send(text);
    },
    confirm: chat.confirm,
    reject: chat.reject,
    waiting: () => chat.waiting,
    signedIn,
  });
  const driving = useDriving(running ? position : null, drive.position ? null : location.accuracyM);
  const { stopWatching } = location;
  const { clear: clearChat } = chat;
  const { reset: resetTrips } = trips;
  const { reset: resetPrefs } = prefs;
  useEffect(() => {
    clearAll.current = () => {
      clearChat();
      resetTrips();
      resetPrefs();
      stopWatching();
    };
  }, [clearChat, resetTrips, resetPrefs, stopWatching]);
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
  // A trip started from Directions isn't saved, so it needs no account.
  const unsavedRun = running && !!trip && isUnsaved(trip);
  const onTrips = view === "trips" && (signedIn || unsavedRun);
  const needsSignIn =
    auth.user === null && !onTrips && (view === "trips" || view === "preferences");
  // In trip mode: the route from here; otherwise the trip's route right now.
  const tripPath = running ? (run.route?.path ?? null) : (trips.route?.path ?? null);
  const offered = running
    ? (run.alerts.find((a) => a.alert.reroute)?.alert.reroute?.route.path ?? null)
    : null;
  const tripRoutes = useMemo(
    () => [
      ...(tripPath ? [{ path: tripPath, selected: true }] : []),
      // The way round on offer, drawn like any other route not chosen.
      ...(offered ? [{ path: offered, selected: false }] : []),
    ],
    [tripPath, offered],
  );
  const map = onTrips
    ? { pins: trips.pins, routes: tripRoutes, onSelectRoute: undefined }
    : onDirections
      ? { pins: routePins, routes: directions.mapRoutes, onSelectRoute: directions.selectRoute }
      : { pins: chat.pins, routes: chat.routes, onSelectRoute: chat.chooseMapRoute };

  return (
    <AuthContext value={auth}>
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
          userLocation={running ? position : location.position}
          controls={<LocateButton status={location.status} onClick={location.locate} />}
        />
        {/* Trip mode says it itself, for as long as it lasts. */}
        {location.message && !(onTrips && running) && (
          <LocationNotice message={location.message} onDismiss={location.dismiss} />
        )}
        <Panel tabs={TABS} current={view} onChange={setView} panelRef={panelRef}>
          {needsSignIn ? (
            <div className="account">
              <SignInForm
                title={
                  view === "trips"
                    ? "Sign in to see your saved trips"
                    : "Sign in to save preferences"
                }
              />
            </div>
          ) : view === "preferences" ? (
            <PreferencesView prefs={prefs} />
          ) : onTrips ? (
            <TripsView
              trips={trips}
              run={run}
              position={position}
              gps={{
                problem: location.problem,
                accuracyM: location.accuracyM,
                simulated: drive.position !== null,
                retry: location.rewatch,
              }}
              drive={drive}
              onChangeTrip={() => {
                // A conversation about another trip can't be about this one too.
                if (!wantsChange) chat.clear();
                setWantsChange(true);
                setView("ask");
              }}
              onStartInApp={location.watch}
              onStopFollowing={() => {
                location.stopWatching();
                drive.stop();
                if (unsavedRun) setView("directions");
              }}
            />
          ) : onDirections && driving.locked ? (
            <DrivingLock voice={voice} pending={chat.pending} onPassenger={driving.imPassenger} />
          ) : onDirections ? (
            <DirectionsView
              directions={directions}
              getNear={getCenter}
              userLocation={location.position}
              locate={location.locate}
              onStart={(places) => {
                const via = directions.options[directions.selected]?.via ?? [];
                trips.startUnsaved(unsavedTrip(places, directions.form.mode, via, new Date()));
                location.watch();
                setView("trips");
              }}
            />
          ) : (
            <ChatView
              chat={chat}
              onPrefill={openInDirections}
              onOpenTrips={openTrips}
              changing={changing && { title: trip!.title, nextStop: nextStop!.name }}
              voice={voice}
              driving={driving}
            />
          )}
        </Panel>
        <TopBar>
          <AccountMenu />
        </TopBar>
      </div>
    </AuthContext>
  );
}
