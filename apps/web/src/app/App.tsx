import type { MapLibreMap } from "maplibre-gl";
import { useRef } from "react";
import { ChatPanel } from "@/features/chat/components/ChatPanel";
import { useChat } from "@/features/chat/useChat";
import { MapView } from "@/features/map/components/MapView";

/** The map fills the screen; the chat panel floats over it. */
export function App() {
  const mapRef = useRef<MapLibreMap | null>(null);
  const panelRef = useRef<HTMLElement>(null);

  const chat = useChat(() => {
    const c = mapRef.current?.getCenter();
    return c ? { lat: c.lat, lng: c.lng } : undefined;
  });

  return (
    <div className="app">
      <MapView
        mapRef={mapRef}
        panelRef={panelRef}
        pins={chat.pins}
        selectedKey={chat.selectedKey}
        onSelect={(key) => chat.activeId && chat.select(chat.activeId, key)}
      />
      <ChatPanel chat={chat} panelRef={panelRef} />
    </div>
  );
}
