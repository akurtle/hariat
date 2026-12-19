import type { Pin } from "@/features/places/pins";

interface Props {
  pins: Pin[];
  selectedKey: string | null;
  onSelect: (pinKey: string) => void;
}

/** Lettered places matching the pins on the map; choosing one flies the map to it. */
export function ResultList({ pins, selectedKey, onSelect }: Props) {
  return (
    <ul className="results">
      {pins.map((pin) => (
        <li key={pin.key}>
          <button
            type="button"
            className={`result${pin.key === selectedKey ? " is-selected" : ""}`}
            onClick={() => onSelect(pin.key)}
          >
            <span className="result__badge" style={{ background: pin.color }}>
              {pin.letter}
            </span>
            <span className="result__text">
              <span className="result__name">{pin.place.name}</span>
              {pin.place.address && <span className="result__address">{pin.place.address}</span>}
            </span>
          </button>
        </li>
      ))}
    </ul>
  );
}
