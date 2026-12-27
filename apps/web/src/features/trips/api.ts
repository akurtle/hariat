import type {
  DisruptionGeometry,
  RouteWatchRequest,
  RouteWatchResponse,
  SavedTrip,
  SavedTripList,
  SimDisruptionRequest,
  TripStatusUpdate,
} from "@hariat/shared";
import { config } from "@/config/env";
import { postJson, requestJson } from "@/lib/http";

const opts = { timeoutMs: config.trips.timeoutMs, service: "saved trips" };

export const listTrips = () => requestJson<SavedTripList>("GET", "/api/trips", undefined, opts);

export const getTrip = (id: string) =>
  requestJson<SavedTrip>("GET", `/api/trips/${id}`, undefined, opts);

export const setTripStatus = (id: string, status: TripStatusUpdate["status"]) =>
  requestJson<SavedTrip>("PATCH", `/api/trips/${id}`, { status } satisfies TripStatusUpdate, opts);

export const deleteAllTrips = () =>
  requestJson<{ deleted: number }>("DELETE", "/api/trips", undefined, opts);

export const deleteTrip = (id: string) =>
  requestJson<void>("DELETE", `/api/trips/${id}`, undefined, opts);

/** Trip mode's refresh: the route from here, and one alert if something ahead needs it. */
export const watchRoute = (body: RouteWatchRequest) =>
  postJson<RouteWatchResponse>("/api/route/watch", body, {
    timeoutMs: config.trips.watchTimeoutMs,
    service: "routing",
  });

/** Makes the rest of the trip follow a route offered by the watch. */
export const takeReroute = (id: string, rerouteId: string) =>
  requestJson<SavedTrip>("POST", `/api/trips/${id}/reroute`, { rerouteId }, opts);

const simOpts = { timeoutMs: config.trips.timeoutMs, service: "the simulator" };

export const simulateClosure = (geometry: DisruptionGeometry) =>
  postJson<{ id: string }>(
    "/api/sim/disruptions",
    { kind: "closure", geometry } satisfies SimDisruptionRequest,
    simOpts,
  );

export const clearSimulated = () =>
  requestJson<{ deleted: number }>("DELETE", "/api/sim/disruptions", undefined, simOpts);
