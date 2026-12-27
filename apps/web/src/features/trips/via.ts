import { metersBetween, type LatLng, type ViaPoint } from "@hariat/shared";

/**
 * A saved trip keeps the route chosen at Confirm as pass-through ("via") points. Trip mode
 * re-routes from where you are through the stops left, so it keeps the via points still
 * ahead: those on later legs, and those on the current leg not yet passed. After a detour
 * on a leg, that leg's via points are dropped: you've taken another way, and heading back
 * to them would send you round in a loop.
 */

/** Indices of via points to leave out from now on: passed, or on a leg you left the route on. */
export function skippedVia(
  via: ViaPoint[],
  skipped: ReadonlySet<number>,
  position: LatLng,
  /** The leg being driven: the one that ends at the next stop. */
  leg: number,
  passRadiusM: number,
  detoured: boolean,
): ReadonlySet<number> {
  let out: Set<number> | undefined;
  via.forEach((v, i) => {
    if (skipped.has(i) || v.leg !== leg) return;
    if (detoured || metersBetween(position, v) <= passRadiusM) (out ??= new Set(skipped)).add(i);
  });
  return out ?? skipped;
}

/** The via points for a route from here through stops[next] onwards, legs renumbered. */
export function viaAhead(via: ViaPoint[], next: number, skipped: ReadonlySet<number>): ViaPoint[] {
  const leg = next - 1;
  return via.flatMap((v, i) => (v.leg < leg || skipped.has(i) ? [] : [{ ...v, leg: v.leg - leg }]));
}
