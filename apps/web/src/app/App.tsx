import { roundLatLng } from "@hariat/shared";
import type { MapLibreMap } from "maplibre-gl";
import { useRef } from "react";
import { ChatPanel } from "@/features/chat/components/ChatPanel";
import { useChat } from "@/features/chat/useChat";
import { LocateButton } from "@/features/location/components/LocateButton";
import { LocationNotice } from "@/features/location/components/LocationNotice";
import { useLocation } from "@/features/location/useLocation";
import { MapView } from "@/features/map/components/MapView";

/** The map fills the screen; the chat panel floats over it. */
export function App() {
  const mapRef = useRef<MapLibreMap | null>(null);
  const panelRef = useRef<HTMLElement>(null);
  const location = useLocation();

  // Searches are biased toward the map centre, coarsened before it leaves the browser.
  const chat = useChat(() => {
    const c = mapRef.current?.getCenter();
    return c ? roundLatLng({ lat: c.lat, lng: c.lng }) : undefined;
  });

  return (
    <div className="app">
      <MapView
        mapRef={mapRef}
        panelRef={panelRef}
        pins={chat.pins}
        selectedKey={chat.selectedKey}
        onSelect={(key) => chat.activeId && chat.select(chat.activeId, key)}
        userLocation={location.position}
        controls={<LocateButton status={location.status} onClick={location.locate} />}
      />
      {location.message && (
        <LocationNotice message={location.message} onDismiss={location.dismiss} />
      )}
      <ChatPanel chat={chat} panelRef={panelRef} />
    </div>
  );
}
