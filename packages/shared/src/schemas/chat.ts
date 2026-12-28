import { z } from "zod";
import { LatLng } from "./geo";

/** Limits shared by the API (validation) and the web app (input and history). */
export const CHAT_LIMITS = {
  messageMaxChars: 500,
  historyMaxMessages: 6,
  /** Request body cap: comfortably above message + full history. */
  bodyMaxBytes: 16 * 1024,
} as const;

export const ChatRequest = z
  .object({
    message: z.string().trim().min(1).max(CHAT_LIMITS.messageMaxChars),
    /** The user's earlier messages, oldest first, so follow-ups make sense. */
    history: z
      .array(z.string().max(CHAT_LIMITS.messageMaxChars))
      .max(CHAT_LIMITS.historyMaxMessages)
      .default([]),
    /** Map centre: searches are biased toward what the user is looking at. */
    center: LatLng.optional(),
  })
  .strict();
export type ChatRequest = z.infer<typeof ChatRequest>;

/** One opening period in the place's local time. Day 0 is Sunday. */
export interface OpeningPeriod {
  open: { day: number; hour: number; minute: number };
  /** Missing when the place is always open (Google: open day 0, 00:00, no close). */
  close?: { day: number; hour: number; minute: number };
}

/** Opening hours, when the provider knows them. */
export interface PlaceHours {
  /** Empty means never open (e.g. closed this week). */
  periods: OpeningPeriod[];
  /** The place's offset from UTC, to read the periods in its local time. */
  utcOffsetMinutes: number;
}

/** Fuels the planner can ask for (Google's fuel types, folded to what travellers say). */
export const FUEL_TYPES = ["regular", "midgrade", "premium", "diesel", "e85", "lpg"] as const;
export type FuelType = (typeof FUEL_TYPES)[number];

/** EV plugs the planner can ask for. "nacs" is also Google's TESLA connector. */
export const EV_CONNECTORS = ["ccs1", "ccs2", "chademo", "j1772", "type_2", "nacs"] as const;
export type EvConnector = (typeof EV_CONNECTORS)[number];

/**
 * What a visit costs, from Google's price range (shown in Google Maps as per person),
 * in whole units of the currency.
 */
export interface PlacePrice {
  /** Low end of the range. */
  low: number;
  /** High end; null when the range has no upper bound ("$100+"). */
  high: number | null;
  /** ISO 4217 code; null only for a place Google lists as free. */
  currency: string | null;
}

export interface Place {
  id: string;
  name: string;
  address: string;
  lat: number;
  lng: number;
  /** Who supplied the place; Photon (OpenStreetMap) when absent. */
  provider?: "google" | "photon";
  /** Opening hours, when known. Absent means unknown, never "always open". */
  hours?: PlaceHours;
  /** Whether it has wheelchair-accessible parking, when the provider says. Absent means unknown. */
  wheelchairParking?: boolean;
  /** Whether its entrance is wheelchair accessible, when the provider says. Absent means unknown. */
  wheelchairEntrance?: boolean;
  /** Fuels a station sells, when asked for and known. Absent means unknown. */
  fuelTypes?: FuelType[];
  /** EV plugs a charging station has, when asked for and known. Absent means unknown. */
  evConnectors?: EvConnector[];
  /** Price range, when the provider has one. Absent means unknown. */
  price?: PlacePrice;
}

export interface SearchGroup {
  query: string;
  places: Place[];
  /** True when the geocoder failed, as opposed to finding nothing. */
  failed?: boolean;
}

export type ParseSource = "ai" | "basic";
/** Why the basic parser answered instead of the model. */
export type FallbackReason = "not_configured" | "timeout" | "error" | "refusal" | "budget";

export interface ChatResponse {
  reply: string;
  source: ParseSource;
  fallbackReason?: FallbackReason;
  groups: SearchGroup[];
}
