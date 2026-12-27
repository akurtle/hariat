import {
  ROUTE_LIMITS,
  type LatLng,
  type Money,
  type Route,
  type RouteAlternative,
  type RouteRequest,
  type ViaPoint,
} from "@hariat/shared";
import { distanceToPath } from "./geometry";
import type { Router } from "./types";

/**
 * Other routes for the same stops, compared with the recommended one in sentences
 * written here from the provider's numbers (never by a model).
 *
 * Google returns alternatives only for a trip with no stops in between. For a longer
 * trip each leg is routed on its own with its alternatives, and each alternative leg,
 * swapped into the recommended route, makes one whole-trip alternative. Each alternative
 * keeps the point where it strays furthest from the recommended route, so a saved trip
 * can ask for it again (a pass-through "via" point).
 */

export interface AlternativeLimits {
  max: number;
  maxExtraRatio: number;
  minSeparationM: number;
}

const DEFAULT_LIMITS: AlternativeLimits = {
  max: ROUTE_LIMITS.alternativesMax,
  maxExtraRatio: ROUTE_LIMITS.alternativeMaxExtraRatio,
  minSeparationM: ROUTE_LIMITS.alternativeMinSeparationM,
};

/** A router that, asked for alternatives, returns them compared with the recommended route. */
export function withAlternatives(
  router: Router,
  limits: AlternativeLimits = DEFAULT_LIMITS,
): Router {
  return async (req) => {
    if (!req.alternatives || req.via?.length) return router(req);
    const legReqs = req.stops
      .slice(1)
      .map((to, i): RouteRequest => ({ ...req, stops: [req.stops[i]!, to], alternatives: true }));
    const legs = await Promise.all(legReqs.map((r) => router(r)));
    const mains = legs.map(bare);
    const main = joinRoutes(mains);

    const candidates: Candidate[] = legs.flatMap((leg, i) =>
      (leg.alternatives ?? []).map((alt) => {
        const swapped = mains.map((m, j) => (j === i ? bare(alt.route) : m));
        const apart = furthestPoint(alt.route.path, mains[i]!.path);
        return { route: joinRoutes(swapped), leg: i, legs: legs.length, ...apart };
      }),
    );
    const shown = pickAlternatives(main, candidates, limits);
    return describeRoutes(main, shown, candidates.length);
  };
}

interface Candidate {
  route: Route;
  /** The leg this alternative changes, and how many legs the trip has. */
  leg: number;
  legs: number;
  /** Where it strays furthest from the recommended route, and how far (metres). */
  point: LatLng;
  separationM: number;
}

/** A route without anything attached for comparison. */
function bare(route: Route): Route {
  const rest: Route = { ...route };
  delete rest.alternatives;
  delete rest.label;
  delete rest.why;
  return rest;
}

/** The point of `path` furthest from `from`, and its distance to it. */
export function furthestPoint(path: LatLng[], from: LatLng[]) {
  let point = path[0] ?? { lat: 0, lng: 0 };
  let separationM = 0;
  for (const p of path) {
    const d = distanceToPath(p, from);
    if (d > separationM) {
      separationM = d;
      point = p;
    }
  }
  return { point, separationM };
}

/**
 * The fastest distinct alternatives within the time limit. A route that never gets
 * minSeparationM from the recommended route, or from one already picked, is the same road.
 */
export function pickAlternatives(
  main: Route,
  candidates: Candidate[],
  limits: AlternativeLimits,
): Candidate[] {
  const maxSeconds = main.durationSeconds * (1 + limits.maxExtraRatio);
  const picked: Candidate[] = [];
  for (const c of [...candidates].sort(
    (a, b) => a.route.durationSeconds - b.route.durationSeconds,
  )) {
    if (picked.length >= limits.max) break;
    if (c.route.durationSeconds > maxSeconds || c.separationM < limits.minSeparationM) continue;
    if (picked.some((p) => distanceToPath(c.point, p.route.path) < limits.minSeparationM)) continue;
    picked.push(c);
  }
  return picked;
}

/** Leg routes joined end to end into one route. */
export function joinRoutes(parts: Route[]): Route {
  const first = parts[0]!;
  if (parts.length === 1) return first;
  const sum = (f: (r: Route) => number) => parts.reduce((n, r) => n + f(r), 0);
  const statics = parts.map((r) => r.staticDurationSeconds);
  const path: LatLng[] = [];
  for (const r of parts) {
    const last = path.at(-1);
    const head = r.path[0];
    path.push(
      ...(last && head && last.lat === head.lat && last.lng === head.lng
        ? r.path.slice(1)
        : r.path),
    );
  }
  const tollsKnown = parts.some((r) => r.tolls !== undefined);
  const tolled = parts.filter((r) => r.tolls);
  const tollPrice =
    tolled.length > 0 && tolled.every((r) => r.tollPrice)
      ? addMoney(tolled.flatMap((r) => r.tollPrice!))
      : undefined;
  return {
    provider: first.provider,
    mode: first.mode,
    trafficAware: parts.every((r) => r.trafficAware),
    distanceMeters: sum((r) => r.distanceMeters),
    durationSeconds: sum((r) => r.durationSeconds),
    ...(statics.every((s) => s !== undefined) && {
      staticDurationSeconds: sum((r) => r.staticDurationSeconds!),
    }),
    legs: parts.flatMap((r) => r.legs),
    path,
    warnings: [...new Set(parts.flatMap((r) => r.warnings))],
    ...(tollsKnown && { tolls: tolled.length > 0 }),
    ...(tollPrice && { tollPrice }),
  };
}

/** Amounts added up per currency. */
function addMoney(amounts: Money[]): Money[] {
  const by = new Map<string, number>();
  for (const m of amounts) by.set(m.currency, (by.get(m.currency) ?? 0) + m.amount);
  return [...by].map(([currency, amount]) => ({ currency, amount }));
}

// ------------------------------------------------------------------- the words

/** Whole minutes as shown: every difference below is between shown numbers, so they add up. */
const shownMinutes = (seconds: number) => Math.max(1, Math.round(seconds / 60));

/** "18 min", "1 h 5 min". */
export function minutesText(seconds: number): string {
  return minutes(shownMinutes(seconds));
}

const minutes = (m: number) =>
  m < 60 ? `${m} min` : `${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60} min` : ""}`;

/** Distances as shown: tenths of a kilometre from 1 km, tens of metres below. */
const shownMeters = (m: number) =>
  m >= 1000 ? Math.round(m / 100) * 100 : Math.round(m / 10) * 10;

/** "1.2 km", "450 m". */
export function distanceText(meters: number): string {
  const m = shownMeters(meters);
  return m >= 1000 ? `${(m / 1000).toFixed(1)} km` : `${m} m`;
}

/** Minutes and metres more (negative: fewer) than the recommended route, as shown. */
export const extraMinutes = (main: Route, alt: Route) =>
  shownMinutes(alt.durationSeconds) - shownMinutes(main.durationSeconds);
const extraMeters = (main: Route, alt: Route) =>
  shownMeters(alt.distanceMeters) - shownMeters(main.distanceMeters);

/** Seconds lost to traffic, when the provider says how long it takes without any. */
const trafficOf = (r: Route) =>
  r.trafficAware && r.staticDurationSeconds !== undefined
    ? Math.max(0, r.durationSeconds - r.staticDurationSeconds)
    : undefined;

/** Stop letters as the map shows them: A is the start. */
const letter = (i: number) => String.fromCharCode(65 + i);

/** Traffic delays this far apart (minutes) are worth a mention. */
const TRAFFIC_DIFF_MIN = 2;
const DISTANCE_DIFF_M = 100;

/** "+4 min", "2 min faster", "Same time". */
function timeTag(extra: number): string {
  if (extra === 0) return "Same time";
  return extra > 0 ? `+${minutes(extra)}` : `${minutes(-extra)} faster`;
}

/** Traffic delay in shown minutes, 0 under half a minute. */
const delayMinutes = (seconds: number) => Math.round(seconds / 60);

/** What sets an alternative apart, in two or three words: the label after the time. */
function differenceTag(main: Route, c: Candidate): string {
  const alt = c.route;
  if (main.tolls !== undefined && alt.tolls !== undefined && main.tolls !== alt.tolls) {
    return alt.tolls ? "has tolls" : "no tolls";
  }
  const tm = trafficOf(main);
  const ta = trafficOf(alt);
  if (tm !== undefined && ta !== undefined) {
    const d = delayMinutes(ta) - delayMinutes(tm);
    if (Math.abs(d) >= TRAFFIC_DIFF_MIN) return d > 0 ? "more traffic" : "less traffic";
  }
  const dd = extraMeters(main, alt);
  if (Math.abs(dd) >= Math.max(500, main.distanceMeters * 0.05)) {
    return `${distanceText(Math.abs(dd))} ${dd < 0 ? "shorter" : "longer"}`;
  }
  // With stops in between, which leg tells two alternatives apart.
  return c.legs > 1 ? `other roads ${letter(c.leg)}–${letter(c.leg + 1)}` : "other roads";
}

/** "6 min of traffic delay", or "little traffic delay" under a minute. */
const delayText = (seconds: number) =>
  delayMinutes(seconds) === 0 ? "little" : minutes(delayMinutes(seconds));

/** One sentence per difference from the recommended route. */
function detailsOf(main: Route, c: Candidate): string[] {
  const alt = c.route;
  const out: string[] = [];
  const extra = extraMinutes(main, alt);
  out.push(
    extra === 0
      ? `About the same time as the recommended route (${minutesText(alt.durationSeconds)}).`
      : `${minutes(Math.abs(extra))} ${extra > 0 ? "slower" : "faster"} than the recommended route (${minutesText(alt.durationSeconds)} against ${minutesText(main.durationSeconds)}).`,
  );
  if (c.legs > 1) out.push(`Takes other roads between ${letter(c.leg)} and ${letter(c.leg + 1)}.`);
  const tm = trafficOf(main);
  const ta = trafficOf(alt);
  if (tm !== undefined && ta !== undefined && Math.max(delayMinutes(tm), delayMinutes(ta)) > 0) {
    out.push(
      `${cap(delayText(ta))} traffic delay, against ${delayText(tm)} on the recommended route.`,
    );
  }
  const dd = extraMeters(main, alt);
  if (Math.abs(dd) >= DISTANCE_DIFF_M) {
    out.push(
      `${distanceText(Math.abs(dd))} ${dd < 0 ? "shorter" : "longer"} (${distanceText(alt.distanceMeters)} against ${distanceText(main.distanceMeters)}).`,
    );
  }
  if (main.tolls !== undefined && alt.tolls !== undefined && main.tolls !== alt.tolls) {
    out.push(
      alt.tolls
        ? "Has tolls; the recommended route has none."
        : "No tolls; the recommended route has some.",
    );
  }
  return out;
}

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** Why the recommended route is shown first, against the alternatives shown. */
function whyOf(main: Route, alts: Route[], found: number): string[] {
  if (alts.length === 0) {
    return [
      found === 0
        ? "Google found no other route for these stops."
        : "Google's other routes were much slower or used the same roads, so only this one is shown.",
    ];
  }
  const out: string[] = [];
  const all = [main, ...alts];
  const lead = Math.min(...alts.map((a) => extraMinutes(main, a)));
  if (lead > 0) {
    out.push(`Fastest of the ${all.length} routes: ${minutes(lead)} sooner than the next.`);
  } else if (lead === 0) {
    out.push("Google's recommended route; another takes about the same time.");
  } else {
    out.push(`Google's recommended route, though another is ${minutes(-lead)} faster.`);
  }
  const traffic = all.map(trafficOf);
  if (traffic.every((t) => t !== undefined)) {
    const mine = traffic[0]!;
    const worst = Math.max(...traffic.slice(1).map((t) => t!));
    if (delayMinutes(worst) - delayMinutes(mine) >= TRAFFIC_DIFF_MIN) {
      out.push(
        `Less traffic delay: ${delayText(mine)}, against up to ${delayText(worst)} on the others.`,
      );
    }
  }
  const dd = Math.min(...alts.map((a) => extraMeters(main, a)));
  if (dd >= DISTANCE_DIFF_M) out.push(`Also the shortest: ${distanceText(dd)} less than the next.`);
  else if (dd <= -DISTANCE_DIFF_M) {
    out.push(
      `Another route is ${distanceText(-dd)} shorter, but ${lead > 0 ? "slower" : "no faster"}.`,
    );
  }
  if (main.tolls === false && alts.some((a) => a.tolls))
    out.push("No tolls; another route has some.");
  if (!main.trafficAware && main.mode === "drive") out.push("Times don't include live traffic.");
  return out;
}

/** The recommended route with its label, its reasons and the alternatives compared with it. */
export function describeRoutes(main: Route, shown: Candidate[], found: number): Route {
  const alternatives: RouteAlternative[] = shown.map((c) => ({
    label: `${timeTag(extraMinutes(main, c.route))} · ${differenceTag(main, c)}`,
    details: detailsOf(main, c),
    via: [{ leg: c.leg, lat: c.point.lat, lng: c.point.lng } satisfies ViaPoint],
    route: c.route,
  }));
  const fastest = shown.length > 0 && shown.every((c) => extraMinutes(main, c.route) > 0);
  return {
    ...main,
    label: `${fastest ? "Fastest" : "Recommended"} · ${minutesText(main.durationSeconds)}`,
    why: whyOf(
      main,
      shown.map((c) => c.route),
      found,
    ),
    alternatives,
  };
}
