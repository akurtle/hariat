import { z } from "zod";
import type { RouteAvoid, TravelMode, ViaPoint } from "./route";

/**
 * Saved trips: what the user confirmed, read back for the Trips tab. Until
 * sign-in exists they all belong to one demo user (DECISIONS.md 21).
 */

export const TRIP_LIMITS = { bodyMaxBytes: 1024 } as const;

export type TripStatus = "planned" | "active" | "completed" | "cancelled";

/** One row of the Trips list. */
export interface SavedTripSummary {
  id: string;
  title: string;
  status: TripStatus;
  mode: TravelMode;
  /** Stop names in visiting order, origin first. */
  stopNames: string[];
  createdAt: string;
}

export interface SavedTripStop {
  /** The provider's id, to keep a note about the place. Null for the device location. */
  placeId: string | null;
  name: string;
  address: string;
  lat: number;
  lng: number;
  /** Estimated minutes at the stop (fixed table), for stops in between. */
  dwellMinutes: number | null;
  /** "Your location" at planning time: stored at ~100 m, so routes start near it, not on it. */
  isDeviceLocation: boolean;
}

export interface SavedTrip {
  id: string;
  title: string;
  status: TripStatus;
  mode: TravelMode;
  /** Roads the trip was planned to stay off; routes for it are asked to avoid them too. */
  avoid: RouteAvoid[];
  stops: SavedTripStop[];
  /** Pass-through points of the route chosen at Confirm; routes for the trip follow them. */
  via: ViaPoint[];
  /** The route as it was when the trip was confirmed (live traffic then). */
  planned: { distanceMeters: number; durationSeconds: number; dwellMinutes: number };
  /** Arrive by (ISO), if the traveller gave a time. */
  deadlineAt: string | null;
  createdAt: string;
  completedAt: string | null;
  /** When the trip is deleted by itself. Starting or finishing it moves the date. */
  keptUntil: string;
}

export interface SavedTripList {
  trips: SavedTripSummary[];
}

/** Start a trip (active) or finish it (completed). Nothing else changes a saved trip yet. */
export const TripStatusUpdate = z.object({ status: z.enum(["active", "completed"]) }).strict();
export type TripStatusUpdate = z.infer<typeof TripStatusUpdate>;
