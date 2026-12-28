import type { Place, SavedTrip, TravelMode, ViaPoint } from "@hariat/shared";
import type { ShownAlert } from "./disruptions";
import { distanceToPathM } from "./offRoute";

/**
 * A trip started straight from Directions. It lives in this tab only: no account needed,
 * nothing saved, and gone when it ends or the page is reloaded.
 */
const PREFIX = "unsaved-";

export const isUnsaved = (trip: Pick<SavedTrip, "id">) => trip.id.startsWith(PREFIX);

export function unsavedTrip(
  places: Place[],
  mode: TravelMode,
  /** Keeps it on the route chosen in the form, if one was. */
  via: ViaPoint[],
  now: Date,
): SavedTrip {
  const at = now.toISOString();
  return {
    id: `${PREFIX}${now.getTime()}`,
    title: `To ${places.at(-1)!.name}`,
    status: "active",
    mode,
    avoid: [],
    stops: places.map(({ name, address, lat, lng }) => ({
      placeId: null,
      name,
      address,
      lat,
      lng,
      dwellMinutes: null,
      isDeviceLocation: false,
    })),
    via,
    planned: { distanceMeters: 0, durationSeconds: 0, dwellMinutes: 0 },
    deadlineAt: null,
    createdAt: at,
    completedAt: null,
    keptUntil: at,
  };
}

/**
 * The trip following a route offered on a disruption card: through the point where that
 * route strays furthest from the blocked one, on the leg the disruption is on. (For a saved
 * trip the server does this.)
 */
export function takeOffer(trip: SavedTrip, { alert, route, stop }: ShownAlert): SavedTrip {
  const offered = alert.reroute?.route.path ?? [];
  let furthest = offered[0];
  let away = 0;
  for (const p of offered) {
    const d = distanceToPathM(p, route.path);
    if (d > away) [furthest, away] = [p, d];
  }
  if (!furthest || away === 0) return trip;
  const leg = stop - 1;
  const via = [
    ...trip.via.filter((v) => v.leg !== leg),
    { leg, lat: furthest.lat, lng: furthest.lng },
  ].sort((a, b) => a.leg - b.leg);
  return { ...trip, via };
}
