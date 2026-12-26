import type { ChatResponse, Place, PlanPlace } from "@hariat/shared";

/**
 * One colour per stop, from the design tokens in styles/tokens.css (St. John's
 * jellybean row-house colours). Change the colours there, not here.
 */
const STOP_TOKENS = ["--raspberry", "--cobalt", "--mustard", "--teal"] as const;

export const stopColor = (index: number) => `var(${STOP_TOKENS[index % STOP_TOKENS.length]})`;
export const STOP_COUNT = STOP_TOKENS.length;

export interface Pin {
  key: string;
  letter: string;
  color: string;
  groupIndex: number;
  place: Place;
}

/** A, B, … Z, then 27, 28, … if a search returns more than 26 places in total. */
export const pinLetter = (n: number) =>
  n < 26 ? String.fromCharCode("A".charCodeAt(0) + n) : String(n + 1);

export function toPins(response: ChatResponse): Pin[] {
  let n = 0;
  return response.groups.flatMap((group, groupIndex) =>
    group.places.map((place) => ({
      key: `${groupIndex}:${place.id}`,
      letter: pinLetter(n++),
      color: stopColor(groupIndex),
      groupIndex,
      place,
    })),
  );
}

/** Pins for an ordered list of planner places (proposed stops, or options): A, B, C… */
export function placesToPins(places: PlanPlace[]): Pin[] {
  return places.map((p, i) => ({
    key: `plan:${i}:${p.ref}`,
    letter: pinLetter(i),
    color: stopColor(i),
    groupIndex: i,
    place: { id: p.providerId, name: p.name, address: p.address, lat: p.lat, lng: p.lng },
  }));
}
