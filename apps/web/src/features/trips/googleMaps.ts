import type { SavedTripStop, TravelMode } from "@hariat/shared";

const TRAVEL_MODE: Record<TravelMode, string> = {
  drive: "driving",
  walk: "walking",
  bicycle: "bicycling",
};

const at = (s: SavedTripStop) => `${s.lat},${s.lng}`;

/**
 * A Google Maps directions link for the whole trip, stops in order. On a phone it
 * opens the Maps app for turn-by-turn navigation. A trip that started at "Your
 * location" leaves the origin out, so Maps starts from where the phone is now
 * (the saved origin is only accurate to ~100 m).
 *
 * https://developers.google.com/maps/documentation/urls/get-started#directions-action
 */
export function googleMapsUrl(stops: SavedTripStop[], mode: TravelMode): string {
  const first = stops[0]!;
  const last = stops.at(-1)!;
  const params = new URLSearchParams({ api: "1" });
  if (!first.isDeviceLocation) params.set("origin", at(first));
  params.set("destination", at(last));
  const between = stops.slice(1, -1);
  if (between.length) params.set("waypoints", between.map(at).join("|"));
  params.set("travelmode", TRAVEL_MODE[mode]);
  return `https://www.google.com/maps/dir/?${params.toString()}`;
}
