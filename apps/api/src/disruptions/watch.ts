import { randomUUID } from "node:crypto";
import type {
  DisruptionAlert,
  LatLng,
  Route,
  RouteRequest,
  RouteWatchResponse,
  ViaPoint,
} from "@hariat/shared";
import { furthestPoint } from "../routing/alternatives";
import { RoutingError, type Router } from "../routing/types";
import { BUFFER_M, isAt, lengthOf, meetsAt, sampled } from "./geometry";
import type { ActiveDisruption, DisruptionStore } from "./store";

/**
 * Watches the rest of a running trip (capability F, DECISIONS 51). All of it is code: no
 * model decides what's a disruption, which way round to offer, or what the card says.
 */

/** Congestion is a leg's traffic delay growing by this much: 5 minutes, or 10% of the trip. */
const CONGESTION_MIN_S = 300;
const CONGESTION_RATIO = 0.1;
/** Another route round congestion must save at least this, or it isn't worth the change. */
const WORTH_IT_S = 120;
/** Ways round tried before saying there are none: each costs a Routes call to check. */
const MAX_TRIES = 2;

/** A reroute offered, kept until the traveller takes it or it goes stale. */
export interface OfferedReroute {
  id: string;
  /** The stops still ahead when it was offered (not where the traveller was). */
  stopsAhead: LatLng[];
  /** Pass-through points from there on, legs counted from the traveller. */
  via: ViaPoint[];
  extraSeconds: number;
  extraMeters: number;
  reason: string;
}

export interface WatchInput {
  route: RouteRequest;
  dwellMinutes?: number[] | undefined;
  ignore: string[];
  delaysBefore?: (number | null)[] | undefined;
}

export interface RouteWatch {
  /** Throws RoutingError when there's no route from here at all. */
  check(input: WatchInput): Promise<RouteWatchResponse>;
  offered(id: string): OfferedReroute | undefined;
}

export interface RouteWatchOptions {
  /** The provider's router, asked directly: every way round matters here, even a slow one. */
  router: Router;
  store: Pick<DisruptionStore, "current">;
  /** An offer is made with live traffic, so it goes stale. */
  offerTtlMs?: number;
  maxOffers?: number;
  now?: () => number;
}

interface Hit {
  disruption: ActiveDisruption;
  leg: number;
  metersAhead: number;
}

const ORDER = { closure: 0, weather: 1, fuel_unavailable: 2, congestion: 3 } as const;
const delayOf = (r: { durationSeconds: number; staticDurationSeconds?: number }) =>
  r.staticDurationSeconds === undefined
    ? null
    : Math.max(0, r.durationSeconds - r.staticDurationSeconds);

export function createRouteWatch({
  router,
  store,
  offerTtlMs = 10 * 60_000,
  maxOffers = 1_000,
  now = Date.now,
}: RouteWatchOptions): RouteWatch {
  const offers = new Map<string, OfferedReroute & { until: number }>();

  function offer(o: Omit<OfferedReroute, "id">): string {
    for (const [id, old] of offers) {
      // Insertion order is age order: the first ones are the first to go.
      if (old.until <= now() || offers.size >= maxOffers) offers.delete(id);
      else break;
    }
    const id = randomUUID();
    offers.set(id, { ...o, id, until: now() + offerTtlMs });
    return id;
  }

  /** Where on the route each disruption is met, if it's in force when the traveller gets there. */
  function hitsOn(
    route: Route,
    stops: LatLng[],
    dwell: number[],
    current: ActiveDisruption[],
  ): Hit[] {
    const total = lengthOf(route.path);
    return current.flatMap((disruption): Hit[] => {
      let leg: number;
      let metersAhead: number;
      let within = 1;
      if (disruption.kind === "fuel_unavailable") {
        // About a stop, not a road: only the stops still ahead count.
        const stop = stops.findIndex((s, i) => i > 0 && isAt(s, disruption.geometry));
        if (stop < 0) return [];
        leg = stop - 1;
        metersAhead = sum(route.legs.slice(0, stop).map((l) => l.distanceMeters));
      } else {
        // Minor traffic or weather isn't worth interrupting a driver for.
        if (disruption.severity === "low" && disruption.kind !== "closure") return [];
        const along = meetsAt(route.path, disruption.geometry);
        if (along === null) return [];
        metersAhead = total > 0 ? (along / total) * route.distanceMeters : 0;
        ({ leg, within } = legAt(route, metersAhead));
      }
      const driving = sum(route.legs.slice(0, leg).map((l) => l.durationSeconds));
      const visits = sum(dwell.slice(0, leg)) * 60;
      const there =
        now() + (driving + visits + within * (route.legs[leg]?.durationSeconds ?? 0)) * 1000;
      if (disruption.activeTo && disruption.activeTo.getTime() <= there) return [];
      if (disruption.activeFrom.getTime() > there) return [];
      return [{ disruption, leg, metersAhead: Math.round(metersAhead) }];
    });
  }

  /**
   * Another way for one leg, checked as a whole route. The provider can't be told to avoid
   * an area, so its other routes for the leg are tried until one stays clear.
   */
  async function wayRound(
    input: WatchInput,
    route: Route,
    leg: number,
    clear: (candidate: Route, whole: boolean) => boolean,
  ): Promise<{ route: Route; via: ViaPoint[] } | null> {
    const req = input.route;
    const base = { mode: req.mode, ...(req.avoid && { avoid: req.avoid }) };
    const only = await router({
      ...base,
      stops: [req.stops[leg]!, req.stops[leg + 1]!],
      alternatives: true,
    });
    const candidates = [only, ...(only.alternatives ?? []).map((a) => a.route)]
      .filter((c) => clear(c, false))
      .map((c) => ({ seconds: c.durationSeconds, ...furthestPoint(sampled(c.path), route.path) }))
      // The road the traveller is already on isn't a way round it.
      .filter((c) => c.separationM > BUFFER_M)
      .sort((a, b) => a.seconds - b.seconds)
      .slice(0, MAX_TRIES);
    for (const c of candidates) {
      const via = [
        ...(req.via ?? []).filter((v) => v.leg !== leg),
        { leg, lat: c.point.lat, lng: c.point.lng },
      ].sort((a, b) => a.leg - b.leg);
      const whole = await router({ ...base, stops: req.stops, via });
      if (clear(whole, true)) return { route: whole, via };
    }
    return null;
  }

  async function alertFor(
    input: WatchInput,
    route: Route,
    hit: Omit<DisruptionAlert, "outcome" | "reroute">,
    clear: (candidate: Route, whole: boolean) => boolean,
  ): Promise<DisruptionAlert> {
    // A report nobody has confirmed doesn't send anyone another way, and other roads don't
    // put fuel in the pump.
    if (hit.source === "USER" || hit.kind === "fuel_unavailable") {
      return { ...hit, outcome: "info" };
    }
    let way: Awaited<ReturnType<typeof wayRound>>;
    try {
      way = await wayRound(input, route, hit.leg, clear);
    } catch (err) {
      if (!(err instanceof RoutingError)) throw err;
      // "No route" is an answer; a timeout or a full quota isn't.
      return { ...hit, outcome: err.kind === "no_route" ? "no_way_round" : "unavailable" };
    }
    if (!way) return { ...hit, outcome: "no_way_round" };
    const id = offer({
      stopsAhead: input.route.stops.slice(1),
      via: way.via,
      extraSeconds: way.route.durationSeconds - route.durationSeconds,
      extraMeters: way.route.distanceMeters - route.distanceMeters,
      reason: `rerouted: ${hit.source} ${hit.kind}`,
    });
    return { ...hit, outcome: "reroute", reroute: { id, route: way.route } };
  }

  /** The leg whose traffic delay has grown the most, if by enough to matter. */
  function congestion(route: Route, before: WatchInput["delaysBefore"]) {
    if (!before || before.length !== route.legs.length) return null;
    let worst: { leg: number; added: number } | null = null;
    route.legs.forEach((l, leg) => {
      const was = before[leg];
      const is = delayOf(l);
      if (was == null || is === null) return;
      if (is - was > (worst?.added ?? 0)) worst = { leg, added: is - was };
    });
    const found = worst as { leg: number; added: number } | null;
    const enough = Math.max(CONGESTION_MIN_S, route.durationSeconds * CONGESTION_RATIO);
    return found && found.added > enough ? found : null;
  }

  return {
    async check(input) {
      const { stops } = input.route;
      const [route, current] = await Promise.all([
        router(input.route),
        store.current(new Date(now())).catch((err: unknown) => {
          console.warn(`disruptions unavailable (${(err as Error).name})`);
          return null;
        }),
      ]);
      const dwell = input.dwellMinutes ?? [];
      const hits = hitsOn(route, stops, dwell, current ?? []).sort(
        (a, b) =>
          // Something confirmed comes before a report nobody has checked.
          Number(a.disruption.source === "USER") - Number(b.disruption.source === "USER") ||
          ORDER[a.disruption.kind] - ORDER[b.disruption.kind] ||
          a.metersAhead - b.metersAhead,
      );
      const ahead = hits.map((h) => h.disruption.id);
      const answer = (alert: DisruptionAlert | null): RouteWatchResponse => ({
        route,
        checked: current !== null,
        ahead,
        alert,
      });

      const next = hits.find((h) => !input.ignore.includes(h.disruption.id));
      if (next) {
        const { disruption: d, leg, metersAhead } = next;
        // Round this one and into another isn't a way round.
        const known = new Set(ahead.filter((id) => id !== d.id));
        const clear = (candidate: Route, whole: boolean) =>
          whole
            ? hitsOn(candidate, stops, dwell, current ?? []).every((h) =>
                known.has(h.disruption.id),
              )
            : meetsAt(candidate.path, d.geometry) === null;
        return answer(
          await alertFor(
            input,
            route,
            {
              id: d.id,
              kind: d.kind,
              severity: d.severity,
              source: d.source,
              description: d.description,
              leg,
              metersAhead,
            },
            clear,
          ),
        );
      }

      const jam = congestion(route, input.delaysBefore);
      if (!jam) return answer(null);
      const known = new Set(ahead);
      return answer(
        await alertFor(
          input,
          route,
          {
            id: randomUUID(),
            kind: "congestion",
            severity: jam.added >= 2 * CONGESTION_MIN_S ? "high" : "medium",
            // The routing provider's own live times are the evidence.
            source: "PROVIDER",
            description: null,
            leg: jam.leg,
            metersAhead: Math.round(sum(route.legs.slice(0, jam.leg).map((l) => l.distanceMeters))),
            addedDelaySeconds: jam.added,
          },
          (candidate, whole) =>
            whole
              ? candidate.durationSeconds <= route.durationSeconds - WORTH_IT_S &&
                hitsOn(candidate, stops, dwell, current ?? []).every((h) =>
                  known.has(h.disruption.id),
                )
              : candidate.durationSeconds <= route.legs[jam.leg]!.durationSeconds - WORTH_IT_S,
        ),
      );
    },

    offered(id) {
      const found = offers.get(id);
      return found && found.until > now() ? found : undefined;
    },
  };
}

const sum = (ns: number[]) => ns.reduce((n, x) => n + x, 0);

/** The leg a distance along the route is on, and how far into it (0 to 1). */
function legAt(route: Route, meters: number): { leg: number; within: number } {
  let left = meters;
  for (let leg = 0; leg < route.legs.length; leg++) {
    const d = route.legs[leg]!.distanceMeters;
    if (left < d || leg === route.legs.length - 1) {
      return { leg, within: d > 0 ? Math.min(1, left / d) : 0 };
    }
    left -= d;
  }
  return { leg: 0, within: 0 };
}
