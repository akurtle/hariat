import { z } from "zod";
import { EV_CONNECTORS, FUEL_TYPES, type EvConnector, type FuelType } from "./chat";
import { TRIP_OBJECTIVES, type TripObjective } from "./plan";
import { TravelMode } from "./route";

/**
 * Saved preferences (capability D). Only explicit ones: the traveller sets each in the app.
 * Nothing is inferred from their trips, and nothing sensitive is stored: the keys are a fixed
 * list of trip settings, and every value comes from an enum, so no free text is kept.
 */
export const PREFERENCE_KEYS = [
  "travel_mode",
  "avoid_tolls",
  "avoid_highways",
  "wheelchair_parking",
  "fuel_type",
  "ev_connector",
  "objective",
] as const;
export const PREFERENCE_LIMITS = { bodyMaxBytes: 512 } as const;

export const PreferenceKey = z.enum(PREFERENCE_KEYS);
export type PreferenceKey = z.infer<typeof PreferenceKey>;

/** One saved setting. "Off" isn't stored: turning a setting off deletes it. */
export const PreferenceSetting = z.discriminatedUnion("key", [
  z.object({ key: z.literal("travel_mode"), value: TravelMode }).strict(),
  z.object({ key: z.literal("avoid_tolls"), value: z.literal(true) }).strict(),
  z.object({ key: z.literal("avoid_highways"), value: z.literal(true) }).strict(),
  z.object({ key: z.literal("wheelchair_parking"), value: z.enum(["must", "prefer"]) }).strict(),
  z.object({ key: z.literal("fuel_type"), value: z.enum(FUEL_TYPES) }).strict(),
  z.object({ key: z.literal("ev_connector"), value: z.enum(EV_CONNECTORS) }).strict(),
  z.object({ key: z.literal("objective"), value: z.enum(TRIP_OBJECTIVES) }).strict(),
]);
export type PreferenceSetting = z.infer<typeof PreferenceSetting>;

/** `PUT /api/preferences/:key` body; the value is checked against the key's own type. */
export const PreferenceUpdate = z.object({ value: z.unknown() }).strict();

/** Every setting there is, one per key and value: what the planner may offer to save. */
export const PREFERENCE_SETTINGS: PreferenceSetting[] = PreferenceSetting.options.flatMap((o) => {
  const { key, value } = o.shape;
  const values: readonly unknown[] = "options" in value ? value.options : [value.value];
  return values.map((v) => PreferenceSetting.parse({ key: key.value, value: v }));
});

export type Preference = PreferenceSetting & {
  updatedAt: string;
  /** The last time a proposed trip used it. Null when none has since it was set. */
  lastUsedAt: string | null;
};

/** `GET /api/preferences`, in PREFERENCE_KEYS order. */
export interface PreferenceList {
  preferences: Preference[];
}

/** A saved preference that applies to the trip being planned, and whether the plan uses it. */
export interface PlanPreferenceUse {
  key: PreferenceKey;
  /** "Avoid tolls", as the settings show it. */
  label: string;
  /** False when the plan differs, e.g. the traveller asked for the highway this time. */
  used: boolean;
}

export const FUEL_TYPE_LABELS: Record<FuelType, string> = {
  regular: "regular gas",
  midgrade: "mid-grade gas",
  premium: "premium gas",
  diesel: "diesel",
  e85: "E85",
  lpg: "propane (LPG)",
};

export const EV_CONNECTOR_LABELS: Record<EvConnector, string> = {
  ccs1: "CCS1",
  ccs2: "CCS2",
  chademo: "CHAdeMO",
  j1772: "J1772",
  type_2: "Type 2",
  nacs: "NACS (Tesla)",
};

export const OBJECTIVE_LABELS: Record<TripObjective, string> = {
  fastest: "Fastest",
  fewest_stops: "Fewest stops",
  lowest_fuel: "Lowest fuel (least driving)",
  accessible: "Most accessible",
  balanced: "Balance time and distance",
};

export const TRAVEL_MODE_LABELS: Record<z.infer<typeof TravelMode>, string> = {
  drive: "Drive",
  walk: "Walk",
  bicycle: "Cycle",
};

/** The setting in words, the same in the settings panel and on the plan. */
export function preferenceLabel(p: PreferenceSetting): string {
  switch (p.key) {
    case "travel_mode":
      return `${TRAVEL_MODE_LABELS[p.value]} by default`;
    case "avoid_tolls":
      return "Avoid tolls";
    case "avoid_highways":
      return "Avoid highways";
    case "wheelchair_parking":
      return `Wheelchair-accessible parking (${p.value})`;
    case "fuel_type":
      return `Fuel: ${FUEL_TYPE_LABELS[p.value]}`;
    case "ev_connector":
      return `Charger: ${EV_CONNECTOR_LABELS[p.value]}`;
    case "objective":
      return `Plan for: ${OBJECTIVE_LABELS[p.value].toLowerCase()}`;
  }
}
