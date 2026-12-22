import { PLACE_SEARCH_LIMITS, type LatLng, type Place } from "@hariat/shared";
import { useId, useState, type KeyboardEvent, type ReactNode } from "react";
import type { StopField } from "../stops";
import { usePlaceSuggestions } from "../usePlaceSuggestions";

interface Props {
  label: string;
  letter: string;
  color: string;
  field: StopField;
  placeholder: string;
  getNear: () => LatLng | undefined;
  onType: (text: string) => void;
  onChoose: (place: Place) => void;
  /** Absent for From and To, which can't be removed. */
  onRemove?: () => void;
  /** Shown under the field while it's empty (e.g. "Use your location"). */
  extra?: ReactNode;
}

/**
 * One stop: a text box that searches as you type and shows the matches as a
 * list (an ARIA combobox). Only picking a match sets the stop.
 */
export function PlaceField(props: Props) {
  const { label, letter, color, field, placeholder, getNear, onType, onChoose, onRemove, extra } =
    props;
  const id = useId();
  const listId = `${id}-list`;
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);

  const searching = open && !field.place;
  const { places, loading, error } = usePlaceSuggestions(field.text, searching, getNear);
  const tooShort = field.text.trim().length < PLACE_SEARCH_LIMITS.queryMinChars;
  const showList = searching && !tooShort;
  const activeId = showList && places[active] ? `${id}-opt-${active}` : undefined;

  function choose(place: Place) {
    onChoose(place);
    setOpen(false);
    setActive(-1);
  }

  function onKeyDown(e: KeyboardEvent<HTMLInputElement>) {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      setOpen(true);
      if (places.length === 0) return;
      const step = e.key === "ArrowDown" ? 1 : -1;
      setActive((i) => (i + step + places.length) % places.length);
    } else if (e.key === "Enter" && showList && places.length > 0) {
      e.preventDefault(); // pick, don't submit the form
      choose(places[Math.max(active, 0)]!);
    } else if (e.key === "Escape" && open) {
      e.preventDefault();
      setOpen(false);
    }
  }

  return (
    <div className="field">
      <span className="field__badge" style={{ background: color }} aria-hidden="true">
        {letter}
      </span>
      <div className="field__box">
        <label className="field__label" htmlFor={id}>
          {label}
        </label>
        <input
          id={id}
          className="field__input"
          role="combobox"
          aria-autocomplete="list"
          aria-expanded={showList}
          aria-controls={listId}
          aria-activedescendant={activeId}
          autoComplete="off"
          spellCheck={false}
          placeholder={placeholder}
          maxLength={PLACE_SEARCH_LIMITS.queryMaxChars}
          value={field.text}
          onChange={(e) => {
            onType(e.target.value);
            setOpen(true);
            setActive(-1);
          }}
          onFocus={() => setOpen(true)}
          onBlur={() => setOpen(false)}
          onKeyDown={onKeyDown}
        />
        {field.place?.address && <span className="field__address">{field.place.address}</span>}
      </div>
      {onRemove && (
        <button
          type="button"
          className="icon-button"
          onClick={onRemove}
          aria-label={`Remove ${label}`}
        >
          <svg viewBox="0 0 20 20" aria-hidden="true">
            <path d="M5 5l10 10M15 5 5 15" />
          </svg>
        </button>
      )}

      {showList && (
        <ul id={listId} role="listbox" className="suggest" aria-label={`Places for ${label}`}>
          {places.map((place, i) => (
            <li
              key={place.id}
              id={`${id}-opt-${i}`}
              role="option"
              aria-selected={i === active}
              className={`suggest__option${i === active ? " is-active" : ""}`}
              // Keep focus in the input so blur doesn't close the list before the click lands.
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => choose(place)}
            >
              <span className="suggest__name">{place.name}</span>
              {place.address && <span className="suggest__address">{place.address}</span>}
            </li>
          ))}
          {loading && places.length === 0 && <li className="suggest__status">Searching…</li>}
          {error && <li className="suggest__status suggest__status--error">{error}</li>}
          {!loading && !error && places.length === 0 && (
            <li className="suggest__status">
              No places match. Try adding a street or neighbourhood.
            </li>
          )}
          <li className="suggest__credit" aria-hidden="true">
            Places from OpenStreetMap
          </li>
        </ul>
      )}
      {!field.text && extra && <div className="field__extra">{extra}</div>}
    </div>
  );
}
