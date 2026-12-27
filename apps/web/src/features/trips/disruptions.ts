import type { DisruptionAlert, EtaForecast, Route } from "@hariat/shared";
import { formatDistance, formatDuration } from "@/lib/format";

/** The words on a disruption card: templates over the API's fields, no model involved. */

/** An alert on screen, with what it was compared with when it came. */
export interface ShownAlert {
  alert: DisruptionAlert;
  /** The stop its leg ends at, as an index into the trip's stops. */
  stop: number;
  /** The route without the change, and when both were worked out (ms). */
  route: Route;
  at: number;
}

/** From the record's source field, never from its description. */
export const SOURCE_BADGE = {
  PROVIDER: "Verified provider",
  SIMULATED: "Simulated",
  USER: "User-reported, unconfirmed",
} as const;

const TITLE = {
  closure: "Road closed ahead",
  congestion: "Traffic has built up ahead",
  weather: "Weather warning ahead",
  fuel_unavailable: "There may be no fuel at",
} as const;

export const titleOf = (alert: DisruptionAlert, stopName: string) =>
  alert.kind === "fuel_unavailable" ? `${TITLE[alert.kind]} ${stopName}` : TITLE[alert.kind];

/** "On the way to Avalon Mall, 2.3 km ahead. Traffic has added about 7 min." */
export function whereOf(alert: DisruptionAlert, stopName: string): string {
  if (alert.kind === "fuel_unavailable") return `${formatDistance(alert.metersAhead)} ahead.`;
  const where = `On the way to ${stopName}`;
  if (alert.kind === "congestion") {
    return `${where}. Traffic has added about ${formatDuration(alert.addedDelaySeconds ?? 0)}.`;
  }
  return `${where}, ${formatDistance(alert.metersAhead)} ahead.`;
}

/** What can be done about it. */
export function adviceOf({ alert, route }: ShownAlert): string {
  switch (alert.outcome) {
    case "reroute":
      return `Another route avoids it: ${changeOf(route, alert.reroute!.route)}.`;
    case "no_way_round":
      return alert.kind === "congestion"
        ? "No faster way found, so your route stays the same."
        : "No route around it found. How long it will hold you up isn't known.";
    case "unavailable":
      return "Couldn't look for a way around it just now.";
    case "info":
      return alert.source === "USER"
        ? "Nobody has confirmed this, so your route stays the same."
        : "Your route stays the same. You may want to fill up somewhere else.";
  }
}

/** "4 min longer, 1.2 km more": the difference in the provider's own numbers. */
export function changeOf(now: Route, other: Route): string {
  const seconds = other.durationSeconds - now.durationSeconds;
  const meters = other.distanceMeters - now.distanceMeters;
  const time =
    Math.abs(seconds) < 30
      ? "about the same time"
      : `${formatDuration(Math.abs(seconds))} ${seconds > 0 ? "longer" : "shorter"}`;
  if (Math.abs(meters) < 100) return time;
  return `${time}, ${formatDistance(Math.abs(meters))} ${meters > 0 ? "more" : "less"} to drive`;
}

const RANK = { on_track: 0, at_risk: 1, unlikely: 2 } as const;
const DEADLINE = {
  on_track: "you'd still be on track for your deadline",
  at_risk: "your deadline would be at risk",
  unlikely: "you'd be unlikely to make your deadline",
} as const;

/** What the change does to the deadline, or null without one. */
export function deadlineChange(
  now: EtaForecast | null,
  other: EtaForecast | null,
): { text: string; worse: boolean } | null {
  if (!other?.deadline) return null;
  const worse = !!now?.deadline && RANK[other.deadline] > RANK[now.deadline];
  return { text: `With it, ${DEADLINE[other.deadline]}.`, worse };
}

/** The alerts still worth showing: not passed, and still in force when the list was read. */
export function stillAhead(
  shown: ShownAlert[],
  next: number,
  ahead: string[],
  checked: boolean,
): ShownAlert[] {
  return shown.filter(
    ({ alert, stop }) =>
      stop >= next && (alert.kind === "congestion" || !checked || ahead.includes(alert.id)),
  );
}

/** The least traffic delay seen on the way to each stop, by stop index. */
export type Delays = ReadonlyMap<number, number>;

/** Adds a refresh. After a congestion alert the traffic now is what's normal. */
export function addDelays(before: Delays, route: Route, next: number, reset: boolean): Delays {
  const out = new Map(before);
  route.legs.forEach((leg, i) => {
    if (leg.staticDurationSeconds === undefined) return;
    const now = Math.max(0, leg.durationSeconds - leg.staticDurationSeconds);
    const was = out.get(next + i);
    out.set(next + i, reset || was === undefined ? now : Math.min(was, now));
  });
  return out;
}
