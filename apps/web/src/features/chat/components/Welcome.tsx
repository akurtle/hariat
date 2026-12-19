import { config } from "@/config/env";

/** Empty state: what to ask, with one-tap examples. */
export function Welcome({ onPick }: { onPick: (text: string) => void }) {
  return (
    <div className="welcome">
      <h1 className="welcome__title">Where to?</h1>
      <p className="welcome__body">
        Ask for a place, an address or a kind of spot. I’ll find it on the map.
      </p>
      <div className="suggestions">
        {config.suggestions.map((s) => (
          <button key={s} type="button" className="chip" onClick={() => onPick(s)}>
            {s}
          </button>
        ))}
      </div>
    </div>
  );
}
