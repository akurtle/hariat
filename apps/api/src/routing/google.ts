import type { LatLng, Route, RouteRequest, TravelMode } from "@hariat/shared";
import { z } from "zod";
import { decodePolyline } from "./polyline";
import { RoutingError, type Router } from "./types";

/**
 * Google Maps Platform Routes API (computeRoutes), called over REST.
 * Docs: https://developers.google.com/maps/documentation/routes/compute_route_directions
 */

export type RoutingPreference = "TRAFFIC_UNAWARE" | "TRAFFIC_AWARE" | "TRAFFIC_AWARE_OPTIMAL";

export interface GoogleRoutesOptions {
  url: string;
  apiKey: string;
  timeoutMs: number;
  /** Driving only; Google rejects a routing preference for other modes. */
  preference: RoutingPreference;
  languageCode: string;
  units: "METRIC" | "IMPERIAL";
  /** For tests. */
  fetch?: typeof fetch;
}

/** Only what we use: Google bills by SKU, and the field mask is required. */
export const FIELD_MASK = [
  "routes.distanceMeters",
  "routes.duration",
  "routes.staticDuration",
  "routes.polyline.encodedPolyline",
  "routes.legs.distanceMeters",
  "routes.legs.duration",
  "routes.legs.staticDuration",
  "routes.warnings",
].join(",");

/**
 * Whether tolls can still be on the route: asked only when the traveller avoids them,
 * because toll computation is billed at a higher rate.
 */
const TOLL_FIELDS = "routes.travelAdvisory.tollInfo";

/** Avoids apply to driving only; Google ignores them for other modes, so we don't send them. */
export function avoidsOf(req: RouteRequest) {
  const avoid = req.mode === "drive" ? (req.avoid ?? []) : [];
  return { tolls: avoid.includes("tolls"), highways: avoid.includes("highways") };
}

export function fieldMaskFor(req: RouteRequest): string {
  return avoidsOf(req).tolls ? `${FIELD_MASK},${TOLL_FIELDS}` : FIELD_MASK;
}

const TRAVEL_MODE: Record<TravelMode, string> = {
  drive: "DRIVE",
  walk: "WALK",
  bicycle: "BICYCLE",
};

/** Google asks apps to show a warning with its beta walking and cycling routes. */
const BETA_WARNING: Partial<Record<TravelMode, string>> = {
  walk: "Walking directions are in beta: some routes may be missing sidewalks or pedestrian paths.",
  bicycle: "Cycling directions are in beta: some routes may be missing bike lanes or paths.",
};

const waypoint = (p: LatLng) => ({
  location: { latLng: { latitude: p.lat, longitude: p.lng } },
});

export function buildRequestBody(req: RouteRequest, opts: GoogleRoutesOptions) {
  const origin = req.stops[0]!;
  const destination = req.stops[req.stops.length - 1]!;
  const intermediates = req.stops.slice(1, -1);
  const avoid = avoidsOf(req);
  return {
    origin: waypoint(origin),
    destination: waypoint(destination),
    ...(intermediates.length > 0 && { intermediates: intermediates.map(waypoint) }),
    travelMode: TRAVEL_MODE[req.mode],
    ...(req.mode === "drive" && { routingPreference: opts.preference }),
    computeAlternativeRoutes: false,
    ...((avoid.tolls || avoid.highways) && {
      // A bias, not a guarantee: Google avoids them "where reasonable".
      routeModifiers: {
        ...(avoid.tolls && { avoidTolls: true }),
        ...(avoid.highways && { avoidHighways: true }),
      },
    }),
    // Without it, Google doesn't say whether the route still has tolls.
    ...(avoid.tolls && { extraComputations: ["TOLLS"] }),
    polylineQuality: "OVERVIEW",
    polylineEncoding: "ENCODED_POLYLINE",
    languageCode: opts.languageCode,
    units: opts.units,
  };
}

// Proto3 JSON leaves out zero values, so missing numbers mean 0.
const Seconds = z
  .string()
  .regex(/^\d+(?:\.\d+)?s$/)
  .transform((s) => Math.round(Number(s.slice(0, -1))));

const GoogleLeg = z
  .object({
    distanceMeters: z.number().int().nonnegative().default(0),
    duration: Seconds.default(0),
    staticDuration: Seconds.optional(),
  })
  .loose();

const GoogleRoute = z
  .object({
    distanceMeters: z.number().int().nonnegative().default(0),
    duration: Seconds.default(0),
    staticDuration: Seconds.optional(),
    polyline: z.object({ encodedPolyline: z.string() }).loose(),
    legs: z.array(GoogleLeg).default([]),
    warnings: z.array(z.string()).default([]),
    // tollInfo is present only when tolls are expected on the route.
    travelAdvisory: z
      .object({ tollInfo: z.object({}).loose().optional() })
      .loose()
      .optional(),
  })
  .loose();

const GoogleResponse = z.object({ routes: z.array(GoogleRoute).default([]) }).loose();

/** Turn a computeRoutes response body into our Route. Throws RoutingError. */
export function parseRoutesResponse(
  raw: unknown,
  req: RouteRequest,
  preference: RoutingPreference,
): Route {
  const body = GoogleResponse.safeParse(raw);
  if (!body.success) throw new RoutingError("upstream", "unexpected routes response");
  const route = body.data.routes[0];
  if (!route) throw new RoutingError("no_route");

  let path: LatLng[];
  try {
    path = decodePolyline(route.polyline.encodedPolyline);
  } catch {
    throw new RoutingError("upstream", "bad polyline");
  }

  const betaWarning = BETA_WARNING[req.mode];
  return {
    provider: "google",
    mode: req.mode,
    trafficAware: req.mode === "drive" && preference !== "TRAFFIC_UNAWARE",
    distanceMeters: route.distanceMeters,
    durationSeconds: route.duration,
    staticDurationSeconds: route.staticDuration,
    legs: route.legs.map((leg) => ({
      distanceMeters: leg.distanceMeters,
      durationSeconds: leg.duration,
      staticDurationSeconds: leg.staticDuration,
    })),
    path,
    warnings: [...(betaWarning ? [betaWarning] : []), ...route.warnings],
    ...(avoidsOf(req).tolls && { tolls: route.travelAdvisory?.tollInfo !== undefined }),
  };
}

export function kindForStatus(status: number): RoutingError["kind"] {
  if (status === 400) return "bad_request";
  if (status === 401 || status === 403) return "auth";
  if (status === 429) return "quota";
  return "upstream";
}

export function createGoogleRouter(opts: GoogleRoutesOptions): Router {
  const doFetch = opts.fetch ?? fetch;

  return async (req) => {
    let res: Response;
    try {
      res = await doFetch(opts.url, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          // In a header, not the URL, so it can't end up in access logs.
          "X-Goog-Api-Key": opts.apiKey,
          "X-Goog-FieldMask": fieldMaskFor(req),
        },
        body: JSON.stringify(buildRequestBody(req, opts)),
        signal: AbortSignal.timeout(opts.timeoutMs),
      });
    } catch (err) {
      const name = (err as Error).name;
      if (name === "TimeoutError" || name === "AbortError") throw new RoutingError("timeout");
      throw new RoutingError("upstream", "network error");
    }

    if (!res.ok) {
      const kind = kindForStatus(res.status);
      // Status only: never the key, the stops or Google's message text.
      console.warn(`routes request failed (HTTP ${res.status}, ${kind})`);
      throw new RoutingError(kind);
    }

    let raw: unknown;
    try {
      raw = await res.json();
    } catch (err) {
      // The timeout covers reading the body too.
      if ((err as Error).name === "TimeoutError") throw new RoutingError("timeout");
      throw new RoutingError("upstream", "response was not JSON");
    }
    return parseRoutesResponse(raw, req, opts.preference);
  };
}
