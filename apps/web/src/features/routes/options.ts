import type { LatLng, Route, TripProposal, ViaPoint } from "@hariat/shared";
import type { MapRoute } from "@/features/map/routeLine";

/**
 * One route the traveller can pick: the recommended one first, then its alternatives.
 * Labels and sentences are the server's, written from Google's numbers.
 */
export interface RouteOption<R> {
  route: R;
  label: string | undefined;
  /** For the recommended route, why it's recommended; for another, how it compares. */
  why: string[];
  via: ViaPoint[];
}

type Comparable = { path: LatLng[]; label?: string; why?: string[] };

/** The options of a route with alternatives; just the route itself without any. */
export function routeOptions<R extends Comparable>(
  route: R,
  alternatives: { label: string; details: string[]; via: ViaPoint[]; route: R }[] = [],
): RouteOption<R>[] {
  return [
    { route, label: route.label, why: route.why ?? [], via: [] },
    ...alternatives.map((a) => ({ route: a.route, label: a.label, why: a.details, via: a.via })),
  ];
}

/** The Directions answer's options. */
export const directionsOptions = (route: Route) => routeOptions(route, route.alternatives);

/** Halfway along a path by point count: where a label sits if nothing better is known. */
const middleOf = (path: LatLng[]) => path[Math.floor(path.length / 2)];

/**
 * The options as the map draws them. Another route's label sits where it strays furthest
 * from the recommended one (its via point), so labels don't pile up on shared roads.
 */
export function mapRoutesOf(
  options: RouteOption<{ path: LatLng[] }>[],
  selected: number,
): MapRoute[] {
  return options.map((o, i) => {
    const at = o.via[0] ?? middleOf(o.route.path);
    return {
      path: o.route.path,
      selected: i === selected,
      ...(o.label && { label: o.label }),
      ...(at && { labelAt: { lat: at.lat, lng: at.lng } }),
    };
  });
}

/** An index that's still valid for these options: a new answer starts from the recommended one. */
export const clampChoice = (selected: number, count: number) =>
  selected >= 0 && selected < count ? selected : 0;

/** A proposal's routes: the recommended one, then its alternatives (gone once it's saved). */
export const proposalOptions = (p: TripProposal) => routeOptions(p.route, p.alternatives);

/**
 * What the card shows for the route chosen: its numbers, checks and timeline. An
 * alternative carries its own, recomputed by the server on that route's legs.
 */
export function chosenOf(p: TripProposal, selected: number) {
  const alt = selected > 0 ? p.alternatives?.[selected - 1] : undefined;
  return alt
    ? { route: alt.route, avoidChecks: alt.avoidChecks, solution: alt.solution, eta: alt.eta }
    : { route: p.route, avoidChecks: p.avoidChecks, solution: p.solution, eta: p.eta };
}
