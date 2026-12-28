import { useId, useState } from "react";
import type { RouteOption } from "./options";
import "./routes.css";

interface Props {
  options: RouteOption<unknown>[];
  selected: number;
  onSelect: (index: number) => void;
  /** The solver's reasons for the stops and their order: the same whichever route. */
  extraWhy?: string[];
  /** Once a trip is saved, its route can't be changed here. */
  disabled?: boolean;
}

/**
 * The routes found, as a choice, and a "Why this route" panel for the one chosen: for the
 * recommended route, why it's recommended; for another, how it differs. The same routes
 * are on the map, where tapping one chooses it too.
 */
export function RouteChoices({ options, selected, onSelect, extraWhy = [], disabled }: Props) {
  const [open, setOpen] = useState(false);
  const name = useId();
  const panelId = useId();
  const chosen = options[selected] ?? options[0];
  if (!chosen) return null;
  const why = [...chosen.why, ...extraWhy];

  return (
    <div className="route-choices">
      {options.length > 1 && (
        <fieldset className="route-choices__list" disabled={disabled}>
          <legend className="route-choices__legend">
            {options.length} routes · tap one here or on the map
          </legend>
          {options.map((o, i) => (
            <label key={i} className={`route-choice${i === selected ? " is-selected" : ""}`}>
              <input
                type="radio"
                name={name}
                checked={i === selected}
                onChange={() => onSelect(i)}
              />
              <span className={`route-choice__swatch${i === selected ? " is-selected" : ""}`} />
              <span className="route-choice__label">{o.label ?? `Route ${i + 1}`}</span>
              {i === 0 && <span className="route-choice__tag">recommended</span>}
            </label>
          ))}
        </fieldset>
      )}
      {why.length > 0 && (
        <>
          <button
            type="button"
            className="route-why__toggle"
            aria-expanded={open}
            aria-controls={panelId}
            onClick={() => setOpen((v) => !v)}
          >
            {open ? "Hide why" : selected === 0 ? "Why this route" : "How this route compares"}
          </button>
          {open && (
            <ul id={panelId} className="route-why">
              {why.map((w) => (
                <li key={w}>{w}</li>
              ))}
            </ul>
          )}
        </>
      )}
    </div>
  );
}
