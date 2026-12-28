import {
  ROUTE_LIMITS,
  type LatLng,
  type Place,
  type RouteRequest,
  type TravelMode,
} from "@hariat/shared";
import { pinLetter, stopColor, type Pin } from "@/features/places/pins";

/**
 * The From / stops / To form as plain data, with a reducer, so its rules are
 * testable without a browser. A stop counts only once the user has picked a
 * place from the search results: typed text alone is never routed.
 */
export interface StopField {
  /** Stable across reorders, for React keys and focus. */
  id: string;
  /** What the field shows: the user's typing, or the chosen place's name. */
  text: string;
  /** Set only by choosing a search result (or "Your location"). */
  place: Place | null;
}

export interface DirectionsForm {
  stops: StopField[];
  mode: TravelMode;
  /** Bumped by every change, so a route answer for an older form is dropped. */
  revision: number;
}

export type FormAction =
  | { type: "type"; id: string; text: string }
  | { type: "choose"; id: string; place: Place }
  | { type: "add" }
  | { type: "remove"; id: string }
  | { type: "reverse" }
  | { type: "mode"; mode: TravelMode }
  | { type: "reset" }
  /** Fills the fields with text to search for (the AI fallback keeps what the user asked). */
  | { type: "prefill"; texts: string[] };

/** The id "Your location" carries, so it's never confused with a geocoder place. */
export const DEVICE_PLACE_ID = "device";

export function devicePlace(position: LatLng): Place {
  return { id: DEVICE_PLACE_ID, name: "Your location", address: "", ...position };
}

let nextId = 0;
const field = (): StopField => ({ id: `stop-${++nextId}`, text: "", place: null });

export function emptyForm(mode: TravelMode = "drive"): DirectionsForm {
  return { stops: [field(), field()], mode, revision: 0 };
}

export function formReducer(form: DirectionsForm, action: FormAction): DirectionsForm {
  const bump = (stops: StopField[], mode = form.mode) => ({
    stops,
    mode,
    revision: form.revision + 1,
  });
  const update = (id: string, patch: Partial<StopField>) =>
    bump(form.stops.map((s) => (s.id === id ? { ...s, ...patch } : s)));

  switch (action.type) {
    case "type":
      // Editing a chosen place un-chooses it: the text no longer matches it.
      return update(action.id, { text: action.text, place: null });
    case "choose":
      return update(action.id, { text: action.place.name, place: action.place });
    case "add": {
      if (!canAddStop(form)) return form;
      const stops = [...form.stops];
      stops.splice(stops.length - 1, 0, field()); // new stops go just before To
      return bump(stops);
    }
    case "remove": {
      if (!canRemoveStop(form)) return form;
      return bump(form.stops.filter((s) => s.id !== action.id));
    }
    case "reverse":
      return bump([...form.stops].reverse());
    case "mode":
      return action.mode === form.mode ? form : bump(form.stops, action.mode);
    case "reset":
      return { ...emptyForm(form.mode), revision: form.revision + 1 };
    case "prefill": {
      // The texts are destinations: From stays as it was (often "Your location").
      const texts = action.texts.slice(0, ROUTE_LIMITS.stopsMax - 1);
      if (texts.length === 0) return form;
      const stops = [form.stops[0]!, ...texts.map((text) => ({ ...field(), text }))];
      return bump(stops);
    }
  }
}

export const canAddStop = (form: DirectionsForm) => form.stops.length < ROUTE_LIMITS.stopsMax;
export const canRemoveStop = (form: DirectionsForm) => form.stops.length > 2;

/** "From", "Stop 1", …, "To". */
export function stopLabel(index: number, count: number): string {
  if (index === 0) return "From";
  if (index === count - 1) return "To";
  return `Stop ${index}`;
}

/** The chosen places, in order, skipping fields without one. */
export const chosenPlaces = (form: DirectionsForm): Place[] =>
  form.stops.flatMap((s) => (s.place ? [s.place] : []));

/** A, B, C… by position in the form, so a field's badge matches its pin on the map. */
export const fieldLetter = pinLetter;
export const fieldColor = stopColor;

/** Map pins for the chosen places, lettered by their field. */
export function formPins(form: DirectionsForm): Pin[] {
  return form.stops.flatMap((s, i) =>
    s.place
      ? [
          {
            key: `route:${s.id}`,
            letter: fieldLetter(i),
            color: fieldColor(i),
            groupIndex: i,
            place: s.place,
          },
        ]
      : [],
  );
}

/** The request for /api/route, or null until every field has a chosen place. */
export function toRouteRequest(form: DirectionsForm): RouteRequest | null {
  if (form.stops.some((s) => !s.place)) return null;
  return {
    stops: form.stops.map((s) => ({ lat: s.place!.lat, lng: s.place!.lng })),
    mode: form.mode,
  };
}

/**
 * Whether the trip can start: every place chosen, except that an empty From means "from
 * where I am".
 */
export const canStart = (form: DirectionsForm) =>
  form.stops.every((s, i) => s.place || (i === 0 && !s.text.trim()));

/** Why the route button is disabled, for the hint under it. */
export function missingHint(form: DirectionsForm): string | null {
  const missing = form.stops.findIndex((s) => !s.place);
  if (missing === -1) return null;
  const label = stopLabel(missing, form.stops.length);
  if (form.stops[missing]!.text.trim()) return `Pick a place from the list for ${label}.`;
  if (label === "From") return "Choose where you're starting from.";
  if (label === "To") return "Choose where you're going.";
  return `Choose a place for ${label}, or remove it.`;
}
