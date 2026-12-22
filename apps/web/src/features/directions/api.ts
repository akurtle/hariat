import type { PlaceSearchRequest, PlaceSearchResponse, Route, RouteRequest } from "@hariat/shared";
import { config } from "@/config/env";
import { postJson } from "@/lib/http";

export function searchPlaces(
  body: PlaceSearchRequest,
  signal: AbortSignal,
): Promise<PlaceSearchResponse> {
  return postJson<PlaceSearchResponse>("/api/places/search", body, {
    timeoutMs: config.directions.searchTimeoutMs,
    signal,
    service: "place search",
  });
}

export function fetchRoute(body: RouteRequest): Promise<Route> {
  return postJson<Route>("/api/route", body, {
    timeoutMs: config.directions.routeTimeoutMs,
    service: "routing",
  });
}
