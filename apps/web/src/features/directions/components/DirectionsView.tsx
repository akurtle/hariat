import { TRAVEL_MODE_LABELS, TravelMode, type LatLng, type Place } from "@hariat/shared";
import { useState, type FormEvent } from "react";
import {
  canAddStop,
  canRemoveStop,
  canStart,
  devicePlace,
  fieldColor,
  fieldLetter,
  missingHint,
  stopLabel,
  toRouteRequest,
} from "../stops";
import type { DirectionsState } from "../useDirections";
import { PlaceField } from "./PlaceField";
import { RouteSummary } from "./RouteSummary";
import "../directions.css";

const MODES = TravelMode.options.map((mode) => ({ mode, label: TRAVEL_MODE_LABELS[mode] }));

interface Props {
  directions: DirectionsState;
  getNear: () => LatLng | undefined;
  /** The device position if already shared; otherwise `locate` asks for it. */
  userLocation: LatLng | null;
  locate: () => Promise<LatLng | null>;
  /** Follows the traveller through these places, now. */
  onStart: (places: Place[]) => void;
}

/** The manual From / To form: no AI involved, so it works when the assistant doesn't. */
export function DirectionsView({ directions, getNear, userLocation, locate, onStart }: Props) {
  const { form, dispatch, route, computedAt, pending, error } = directions;
  const [locating, setLocating] = useState(false);
  const ready = toRouteRequest(form) !== null;
  const hint = missingHint(form);
  const count = form.stops.length;

  async function fillMyLocation(fieldId: string) {
    setLocating(true);
    const position = userLocation ?? (await locate());
    setLocating(false);
    if (position) dispatch({ type: "choose", id: fieldId, place: devicePlace(position) });
  }

  async function start() {
    const [from, ...rest] = form.stops.map((s) => s.place);
    let origin = from ?? null;
    if (!origin) {
      setLocating(true);
      const position = userLocation ?? (await locate());
      setLocating(false);
      origin = position && devicePlace(position);
    }
    // Without a position the app says why; there's nowhere to start from.
    if (origin) onStart([origin, ...rest.flatMap((p) => p ?? [])]);
  }

  function submit(e: FormEvent) {
    e.preventDefault();
    if (ready) void directions.getRoute();
  }

  return (
    <form className="directions" onSubmit={submit} aria-label="Directions">
      <fieldset className="modes">
        <legend className="visually-hidden">Travel mode</legend>
        {MODES.map(({ mode, label }) => (
          <label key={mode} className={`modes__option${form.mode === mode ? " is-on" : ""}`}>
            <input
              type="radio"
              name="mode"
              value={mode}
              checked={form.mode === mode}
              onChange={() => dispatch({ type: "mode", mode })}
            />
            {label}
          </label>
        ))}
      </fieldset>

      <div className="fields">
        {form.stops.map((field, i) => {
          const label = stopLabel(i, count);
          return (
            <PlaceField
              key={field.id}
              label={label}
              letter={fieldLetter(i)}
              color={fieldColor(i)}
              field={field}
              placeholder={
                i === 0 ? "Starting point" : i === count - 1 ? "Destination" : "Add a stop"
              }
              getNear={getNear}
              onType={(text) => dispatch({ type: "type", id: field.id, text })}
              onChoose={(place) => dispatch({ type: "choose", id: field.id, place })}
              onRemove={
                i > 0 && i < count - 1 && canRemoveStop(form)
                  ? () => dispatch({ type: "remove", id: field.id })
                  : undefined
              }
              extra={
                i === 0 && (
                  <button
                    type="button"
                    className="link-button"
                    disabled={locating}
                    onClick={() => void fillMyLocation(field.id)}
                  >
                    {locating ? "Finding you…" : "Use your location"}
                  </button>
                )
              }
            />
          );
        })}
      </div>

      <div className="directions__tools">
        <button
          type="button"
          className="text-button"
          disabled={!canAddStop(form)}
          onClick={() => dispatch({ type: "add" })}
        >
          + Add stop
        </button>
        <button type="button" className="text-button" onClick={() => dispatch({ type: "reverse" })}>
          ⇅ Reverse
        </button>
        <button type="button" className="text-button" onClick={() => dispatch({ type: "reset" })}>
          Clear
        </button>
      </div>

      <div className="directions__go">
        <button type="submit" className="secondary-button" disabled={!ready || pending}>
          {pending ? "Finding route…" : "Get route"}
        </button>
        <button
          type="button"
          className="primary-button"
          disabled={!canStart(form) || locating}
          onClick={() => void start()}
        >
          {locating ? "Finding you…" : "Start trip"}
        </button>
      </div>
      <p className="directions__hint">
        {canStart(form) ? "Start trip follows you live from where you are now." : hint}
      </p>
      {error && <p className="notice notice--error">{error}</p>}

      {route && computedAt && (
        <RouteSummary
          options={directions.options}
          selected={directions.selected}
          onSelect={directions.selectRoute}
          stops={form.stops}
          computedAt={computedAt}
        />
      )}
    </form>
  );
}
