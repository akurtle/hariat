import { CHAT_LIMITS } from "@hariat/shared";
import type { MapLibreMap } from "maplibre-gl";
import { useMemo, useRef, useState } from "react";
import { sendChat } from "./api";
import { ChatPanel, type Turn } from "./ChatPanel";
import { MapView } from "./MapView";
import { toPins } from "./pins";

let nextId = 0;
const newId = () => String(++nextId);

export function App() {
  const mapRef = useRef<MapLibreMap | null>(null);
  const panelRef = useRef<HTMLElement>(null);
  const [turns, setTurns] = useState<Turn[]>([]);
  const [input, setInput] = useState("");
  const [pending, setPending] = useState(false);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [selectedKey, setSelectedKey] = useState<string | null>(null);

  // The map shows the places from one answer at a time.
  const pins = useMemo(() => {
    const active = turns.find((t) => t.id === activeId);
    return active?.role === "assistant" ? toPins(active.response) : [];
  }, [turns, activeId]);

  async function send(text: string) {
    const history = turns
      .flatMap((t) => (t.role === "user" ? [t.text] : []))
      .slice(-CHAT_LIMITS.historyMaxMessages);
    const center = mapRef.current?.getCenter();
    setTurns((t) => [...t, { id: newId(), role: "user", text }]);
    setInput("");
    setPending(true);
    try {
      const response = await sendChat({
        message: text,
        history,
        center: center ? { lat: center.lat, lng: center.lng } : undefined,
      });
      const id = newId();
      setTurns((t) => [...t, { id, role: "assistant", response }]);
      setActiveId(id);
      setSelectedKey(null);
    } catch (err) {
      setTurns((t) => [...t, { id: newId(), role: "error", text: (err as Error).message }]);
      setInput(text); // keep what they typed so they can retry
    } finally {
      setPending(false);
    }
  }

  function select(turnId: string, pinKey: string) {
    setActiveId(turnId);
    setSelectedKey(pinKey);
  }

  function clear() {
    setTurns([]);
    setActiveId(null);
    setSelectedKey(null);
  }

  return (
    <div className="app">
      <MapView
        mapRef={mapRef}
        panelRef={panelRef}
        pins={pins}
        selectedKey={selectedKey}
        onSelect={(key) => activeId && select(activeId, key)}
      />
      <ChatPanel
        panelRef={panelRef}
        turns={turns}
        pending={pending}
        input={input}
        onInput={setInput}
        onSend={send}
        onClear={clear}
        activeId={activeId}
        selectedKey={selectedKey}
        onSelect={select}
      />
    </div>
  );
}
