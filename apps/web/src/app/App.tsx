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

type View = "ask" | "directions";
const TABS: PanelTab<View>[] = [
  { key: "ask", label: "Ask" },
  { key: "directions", label: "Directions" },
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
  const chat = useChat(getCenter, getHere);
  const directions = useDirections();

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

  return (
    <div className="app">
      <MapView
        mapRef={mapRef}
        panelRef={panelRef}
        pins={onDirections ? routePins : chat.pins}
        route={onDirections ? (directions.route?.path ?? null) : chat.route}
        selectedKey={onDirections ? null : chat.selectedKey}
        onSelect={(key) => !onDirections && chat.activeId && chat.select(chat.activeId, key)}
        userLocation={location.position}
        controls={<LocateButton status={location.status} onClick={location.locate} />}
      />
      {location.message && (
        <LocationNotice message={location.message} onDismiss={location.dismiss} />
      )}
      <Panel tabs={TABS} current={view} onChange={setView} panelRef={panelRef}>
        {onDirections ? (
          <DirectionsView
            directions={directions}
            getNear={getCenter}
            userLocation={location.position}
            locate={location.locate}
          />
        ) : (
          <ChatView chat={chat} onPrefill={openInDirections} />
        )}
      </Panel>
    </div>
  );
}
