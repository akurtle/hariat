import { CHAT_LIMITS, type ChatResponse } from "@hariat/shared";
import { useEffect, useRef, type FormEvent, type Ref } from "react";
import { config } from "./config";
import { stopColor, toPins } from "./pins";

export type Turn =
  | { id: string; role: "user"; text: string }
  | { id: string; role: "assistant"; response: ChatResponse }
  | { id: string; role: "error"; text: string };

interface Props {
  /** The map measures the panel so pins never sit underneath it. */
  panelRef: Ref<HTMLElement>;
  turns: Turn[];
  pending: boolean;
  input: string;
  onInput: (value: string) => void;
  onSend: (text: string) => void;
  onClear: () => void;
  activeId: string | null;
  selectedKey: string | null;
  onSelect: (turnId: string, pinKey: string) => void;
}

export function ChatPanel(props: Props) {
  const { panelRef, turns, pending, input, onInput, onSend, onClear } = props;
  const threadRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = threadRef.current;
    el?.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
  }, [turns.length, pending]);

  function submit(e: FormEvent) {
    e.preventDefault();
    if (input.trim() && !pending) onSend(input.trim());
  }

  return (
    <aside ref={panelRef} className="panel" aria-label="Trip assistant">
      <header className="panel__header">
        <div className="brand">
          <RowHouses />
          <span className="brand__name">Hariat</span>
        </div>
        {turns.length > 0 && (
          <button type="button" className="text-button" onClick={onClear}>
            New search
          </button>
        )}
      </header>

      <div className="thread" ref={threadRef} aria-live="polite">
        {turns.length === 0 ? (
          <div className="welcome">
            <h1 className="welcome__title">Where to?</h1>
            <p className="welcome__body">
              Ask for a place, an address or a kind of spot. I’ll find it on the map.
            </p>
            <div className="suggestions">
              {config.suggestions.map((s) => (
                <button key={s} type="button" className="chip" onClick={() => onSend(s)}>
                  {s}
                </button>
              ))}
            </div>
          </div>
        ) : (
          turns.map((turn) => <TurnView key={turn.id} turn={turn} {...props} />)
        )}
        {pending && (
          <div className="typing" role="status" aria-label="Searching">
            <span />
            <span />
            <span />
          </div>
        )}
      </div>

      <form className="composer" onSubmit={submit}>
        <input
          className="composer__input"
          value={input}
          onChange={(e) => onInput(e.target.value)}
          placeholder="Ask for a place…"
          maxLength={CHAT_LIMITS.messageMaxChars}
          aria-label="Message"
          autoFocus
        />
        <button
          type="submit"
          className="composer__send"
          disabled={!input.trim() || pending}
          aria-label="Send"
        >
          <svg viewBox="0 0 20 20" aria-hidden="true">
            <path d="M10 16V4M4.5 9.5 10 4l5.5 5.5" />
          </svg>
        </button>
      </form>
    </aside>
  );
}

function TurnView({ turn, activeId, selectedKey, onSelect }: Props & { turn: Turn }) {
  if (turn.role === "user") return <p className="bubble">{turn.text}</p>;
  if (turn.role === "error") return <p className="notice notice--error">{turn.text}</p>;

  const { response } = turn;
  const pins = toPins(response);
  const isActive = turn.id === activeId;
  const multiStop = response.groups.length > 1;

  return (
    <div className={`answer${isActive ? "" : " answer--past"}`}>
      <p className="answer__reply">{response.reply}</p>

      {response.groups.map((group, gi) => {
        const groupPins = pins.filter((p) => p.groupIndex === gi);
        return (
          <section key={gi} className="stop">
            {multiStop && (
              <h2 className="stop__title">
                <span className="stop__swatch" style={{ background: stopColor(gi) }} />
                Stop {gi + 1}: {group.query}
              </h2>
            )}
            {group.failed ? (
              <p className="notice">Search isn’t responding. Try again in a moment.</p>
            ) : groupPins.length === 0 ? (
              <p className="notice">
                Nothing found for “{group.query}” near here. Try adding a street or neighbourhood.
              </p>
            ) : (
              <ul className="results">
                {groupPins.map((pin) => (
                  <li key={pin.key}>
                    <button
                      type="button"
                      className={`result${isActive && pin.key === selectedKey ? " is-selected" : ""}`}
                      onClick={() => onSelect(turn.id, pin.key)}
                    >
                      <span className="result__badge" style={{ background: pin.color }}>
                        {pin.letter}
                      </span>
                      <span className="result__text">
                        <span className="result__name">{pin.place.name}</span>
                        {pin.place.address && (
                          <span className="result__address">{pin.place.address}</span>
                        )}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </section>
        );
      })}

      <p className="source">
        <span className={`source__dot source__dot--${response.source}`} />
        {sourceLabel(response)}
      </p>
    </div>
  );
}

function sourceLabel(r: ChatResponse): string {
  if (r.source === "ai") return "Understood by Claude. Places from OpenStreetMap.";
  switch (r.fallbackReason) {
    case "timeout":
      return "The AI took too long, so this used basic search. Places from OpenStreetMap.";
    case "refusal":
      return "The AI declined, so this used basic search. Places from OpenStreetMap.";
    case "error":
      return "The AI didn’t respond, so this used basic search. Places from OpenStreetMap.";
    default:
      return "Basic search: the AI isn’t set up. Places from OpenStreetMap.";
  }
}

/** Four St. John's row houses: the brand mark. */
function RowHouses() {
  const houses = [
    { x: 0, peak: 3 },
    { x: 8, peak: 5 },
    { x: 16, peak: 2 },
    { x: 24, peak: 4 },
  ];
  return (
    <svg className="brand__mark" viewBox="0 0 32 20" aria-hidden="true">
      {houses.map((h, i) => (
        <polygon
          key={h.x}
          fill={stopColor(i)}
          points={`${h.x},20 ${h.x},${h.peak + 4} ${h.x + 4},${h.peak} ${h.x + 8},${h.peak + 4} ${h.x + 8},20`}
        />
      ))}
    </svg>
  );
}
