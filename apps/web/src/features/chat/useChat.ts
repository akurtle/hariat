import { CHAT_LIMITS, type LatLng } from "@hariat/shared";
import { useCallback, useMemo, useRef, useState } from "react";
import { toPins, type Pin } from "@/features/places/pins";
import { sendChat } from "./api";
import type { Turn } from "./types";

export interface ChatState {
  turns: Turn[];
  input: string;
  pending: boolean;
  /** The answer whose places are on the map. */
  activeId: string | null;
  selectedKey: string | null;
  /** Pins for the active answer. */
  pins: Pin[];
  setInput: (value: string) => void;
  send: (text: string) => Promise<void>;
  select: (turnId: string, pinKey: string) => void;
  clear: () => void;
}

/**
 * Conversation state and actions. `getCenter` returns the current map centre so
 * searches are biased toward what the user is looking at.
 */
export function useChat(getCenter: () => LatLng | undefined): ChatState {
  const [turns, setTurns] = useState<Turn[]>([]);
  const [input, setInput] = useState("");
  const [pending, setPending] = useState(false);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const nextId = useRef(0);
  const newId = () => String(++nextId.current);

  const pins = useMemo(() => {
    const active = turns.find((t) => t.id === activeId);
    return active?.role === "assistant" ? toPins(active.response) : [];
  }, [turns, activeId]);

  async function send(text: string) {
    const history = turns
      .flatMap((t) => (t.role === "user" ? [t.text] : []))
      .slice(-CHAT_LIMITS.historyMaxMessages);
    setTurns((t) => [...t, { id: newId(), role: "user", text }]);
    setInput("");
    setPending(true);
    try {
      const response = await sendChat({ message: text, history, center: getCenter() });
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

  const select = useCallback((turnId: string, pinKey: string) => {
    setActiveId(turnId);
    setSelectedKey(pinKey);
  }, []);

  const clear = useCallback(() => {
    setTurns([]);
    setActiveId(null);
    setSelectedKey(null);
  }, []);

  return { turns, input, pending, activeId, selectedKey, pins, setInput, send, select, clear };
}
