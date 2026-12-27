import type { SavedTrip, SavedTripList, TripStatusUpdate } from "@hariat/shared";
import { config } from "@/config/env";
import { requestJson } from "@/lib/http";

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
