import { z } from "zod";
import type { NoteCitation } from "./placeNotes";
import type { EtaForecast } from "../eta/forecast";
import type { FallbackReason, PlaceHours } from "./chat";
import { CHAT_LIMITS, EV_CONNECTORS, FUEL_TYPES } from "./chat";
import type { EvConnector, FuelType, PlacePrice } from "./chat";
import { LatLng } from "./geo";
import type { PlanPreferenceUse, PreferenceSetting } from "./preferences";
import {
  ROUTE_AVOIDS,
  ROUTE_LIMITS,
  RouteAvoid,
  TravelMode,
  type RouteLeg,
  type ViaPoint,
} from "./route";

/**
 * The AI trip planner's API. The model proposes; the server validates every
 * step, and nothing is saved until the user confirms a proposal.
 */

export const PLAN_LIMITS = {
  messageMaxChars: CHAT_LIMITS.messageMaxChars,
  bodyMaxBytes: 4 * 1024,
  /** Origin, stops and destination: as many as one route can have. */
  slotsMax: ROUTE_LIMITS.stopsMax,
  queryMinChars: 2,
  queryMaxChars: 120,
  visitMinutesMax: 480,
  detourMinutesMax: 240,
  budgetMax: 100_000,
  peopleMax: 20,
} as const;

export const PlanRequest = z
  .object({
    message: z.string().trim().min(1).max(PLAN_LIMITS.messageMaxChars),
    /** Continue an earlier conversation; omitted to start a new one. */
    sessionId: z.uuid().optional(),
    /** Map centre, rounded in the browser: searches start near it. */
    center: LatLng.optional(),
    /**
     * The device position, sent only when the user has shared it. Becomes the
     * "Your location" place the planner can start from.
     */
    here: LatLng.optional(),
    /** The browser's offset from UTC, to read "by 5 pm" in local time. */
    utcOffsetMinutes: z.number().int().min(-720).max(840).optional(),
    /** Change a trip that's under way: which one, and the stop being headed for. */
    change: z
      .object({
        tripId: z.uuid(),
        next: z
          .number()
          .int()
          .min(1)
          .max(ROUTE_LIMITS.stopsMax - 1),
      })
      .strict()
      .optional(),
  })
  .strict()
  .refine((r) => !r.change || r.here, {
    message: "Changing a trip under way needs the traveller's position.",
  });
export type PlanRequest = z.infer<typeof PlanRequest>;

/** Kinds of stop the planner knows; each has a fixed dwell estimate on the server. */
export const STOP_KINDS = [
  "fuel",
  "ev_charging",
  "coffee",
  "fast_food",
  "restaurant",
  "grocery",
  "pharmacy",
  "bank",
  "shopping",
  "sightseeing",
  "pickup_dropoff",
  "other",
] as const;
export const StopKind = z.enum(STOP_KINDS);
export type StopKind = z.infer<typeof StopKind>;

export const SLOT_ROLES = ["origin", "stop", "destination"] as const;
export const SLOT_SOURCES = ["here", "named", "category"] as const;
export const STOP_ORDERS = ["fixed", "flexible"] as const;
/** How much a wish matters, for constraints that are always set. */
export const WISHES = ["must", "prefer", "ignore"] as const;

/**
 * One place the trip needs, before anything is looked up. A slot is filled
 * later by a place a search returns for it (or by "here").
 */
export const DraftSlot = z
  .object({
    /** "s1", "s2", … */
    slot: z.string().regex(/^s\d{1,2}$/, 'a slot id such as "s1"'),
    role: z.enum(SLOT_ROLES),
    /** here: the traveller's location; named: a specific place or address; category: a kind of place. */
    source: z.enum(SLOT_SOURCES),
    /** What to search for; null for "here". */
    query: z
      .string()
      .trim()
      .min(PLAN_LIMITS.queryMinChars)
      .max(PLAN_LIMITS.queryMaxChars)
      .nullable(),
    /** For stops in between: what kind of stop, for the dwell estimate. */
    kind: StopKind.nullable(),
    /** False for a stop the traveller only wants "if there's time"; the solver may leave it out. */
    required: z.boolean(),
    /** Minutes the traveller said they'll spend there; null to use the estimate table. */
    visit_minutes: z.number().int().min(1).max(PLAN_LIMITS.visitMinutesMax).nullable(),
  })
  .strict();
export type DraftSlot = z.infer<typeof DraftSlot>;

/**
 * The typed trip plan the model writes before calling any other tool. The shape
 * is enforced by the API (strict tool schema); the rules below are checked here.
 * Every later route and proposal must match it, slot for slot.
 */
export const Strength = z.enum(["must", "prefer"]);
export type Strength = z.infer<typeof Strength>;

/** What the traveller asked for, beyond the places. Must = hard, prefer = soft. */
export const TripConstraints = z
  .object({
    /** Arrive at the destination by this local time, "HH:MM" (24 h), today. */
    arrive_by: z
      .object({
        time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "HH:MM, 24-hour"),
        strength: Strength,
      })
      .strict()
      .nullable(),
    /** At most this many minutes longer than going straight from origin to destination. */
    max_detour_minutes: z
      .object({
        minutes: z.number().int().min(1).max(PLAN_LIMITS.detourMinutesMax),
        strength: Strength,
      })
      .strict()
      .nullable(),
    /** Stops should be open when the traveller gets there (and stay open for the visit). */
    open_on_arrival: z.enum(WISHES),
    /** Roads to stay off when driving ("no tolls", "avoid the highway"); empty if not asked. */
    avoid: z.array(RouteAvoid).max(ROUTE_AVOIDS.length).default([]),
    /** Wheelchair-accessible parking at each place they get out (stops and destination). */
    wheelchair_parking: z.enum(WISHES).default("ignore"),
    /** The fuel a fuel stop must sell ("I need diesel"); null if they didn't say. */
    fuel_type: z
      .object({ type: z.enum(FUEL_TYPES), strength: Strength })
      .strict()
      .nullable()
      .default(null),
    /** The plug a charging stop must have ("a CCS charger"); null if they didn't say. */
    ev_connector: z
      .object({ type: z.enum(EV_CONNECTORS), strength: Strength })
      .strict()
      .nullable()
      .default(null),
    /**
     * Most the trip should cost the party, in whole units ("under $40 for the two of us");
     * null if they didn't say. Counts places' price ranges and the route's tolls.
     */
    budget: z
      .object({
        amount: z.number().int().min(1).max(PLAN_LIMITS.budgetMax),
        currency: z.string().regex(/^[A-Z]{3}$/, "an ISO 4217 code such as CAD"),
        /** How many people the price ranges are multiplied by. */
        people: z.number().int().min(1).max(PLAN_LIMITS.peopleMax),
        strength: Strength,
      })
      .strict()
      .nullable()
      .default(null),
  })
  .strict();
export type TripConstraints = z.infer<typeof TripConstraints>;

/**
 * What the solver optimises: fastest; fewest stops; lowest fuel (least driving, the
 * distance first); accessible (most places known to be wheelchair accessible first);
 * balanced (time and distance weighted equally). DECISIONS 38.
 */
export const TRIP_OBJECTIVES = [
  "fastest",
  "fewest_stops",
  "lowest_fuel",
  "accessible",
  "balanced",
] as const;
export type TripObjective = (typeof TRIP_OBJECTIVES)[number];

export const TripDraft = z
  .object({
    summary: z.string().trim().min(3).max(200),
    mode: TravelMode,
    /** In visiting order: the origin, any stops, then the destination. */
    slots: z.array(DraftSlot).min(2).max(PLAN_LIMITS.slotsMax),
    /** fixed: visit the stops in the order given; flexible: the solver may reorder them. */
    order: z.enum(STOP_ORDERS),
    /** With a flexible order: stops that must come before others. */
    // Required in the tool schema; the default only spares a model without strict tools
    // (Ollama) a failed call for leaving it out (DECISIONS 41).
    order_rules: z
      .array(z.object({ before: z.string(), after: z.string() }).strict())
      .max(PLAN_LIMITS.slotsMax)
      .default([]),
    constraints: TripConstraints,
    objective: z.enum(TRIP_OBJECTIVES),
  })
  .strict()
  .superRefine((draft, ctx) => {
    const issue = (message: string) => ctx.addIssue({ code: "custom", message, path: ["slots"] });
    const { slots } = draft;
    const ids = new Set(slots.map((s) => s.slot));
    if (ids.size !== slots.length) issue("slot ids must be unique");
    slots.forEach((s, i) => {
      const want = i === 0 ? "origin" : i === slots.length - 1 ? "destination" : "stop";
      if (s.role !== want)
        issue(`slot ${s.slot} is at position ${i + 1}, so its role must be ${want}`);
      if (s.source === "here" && s.query !== null)
        issue(`slot ${s.slot} is "here", so query must be null`);
      if (s.source !== "here" && s.query === null)
        issue(`slot ${s.slot} needs a query to search for`);
      if (s.role === "stop" && s.kind === null) issue(`stop ${s.slot} needs a kind`);
      if (s.source === "here" && s.role === "stop")
        issue(`"here" can only be the origin or destination`);
      if (s.role !== "stop" && !s.required) issue(`the ${s.role} is always required`);
      if (s.role !== "stop" && s.visit_minutes !== null)
        issue(`visit_minutes is only for stops in between`);
    });
    const stopIds = new Set(slots.filter((s) => s.role === "stop").map((s) => s.slot));
    if (draft.order === "fixed" && draft.order_rules.length > 0) {
      issue("order_rules are only for a flexible order");
    }
    for (const r of draft.order_rules) {
      if (!stopIds.has(r.before) || !stopIds.has(r.after) || r.before === r.after) {
        issue(`order rule ${r.before} → ${r.after} must name two different stops in between`);
      }
    }
    const [first, last] = [slots[0]!, slots.at(-1)!];
    const same =
      first.source === last.source &&
      (first.source === "here" || first.query?.toLowerCase() === last.query?.toLowerCase());
    // A round trip (back to the start) is fine, but only with somewhere to go in between.
    if (same && slots.length === 2) issue("origin and destination are the same place");
    const { avoid } = draft.constraints;
    if (new Set(avoid).size !== avoid.length) issue("constraints.avoid lists something twice");
    if (avoid.length > 0 && draft.mode !== "drive") {
      issue("constraints.avoid applies to driving only; leave it empty for this mode");
    }
    const hasKind = (k: StopKind) => slots.some((s) => s.role === "stop" && s.kind === k);
    if (draft.objective === "lowest_fuel" && draft.mode !== "drive") {
      issue('objective "lowest_fuel" is for driving; use "fastest" or "balanced" for this mode');
    }
    if (draft.constraints.fuel_type && !hasKind("fuel")) {
      issue('constraints.fuel_type needs a stop of kind "fuel"; add one or set it to null');
    }
    if (draft.constraints.ev_connector && !hasKind("ev_charging")) {
      issue(
        'constraints.ev_connector needs a stop of kind "ev_charging"; add one or set it to null',
      );
    }
  });
export type TripDraft = z.infer<typeof TripDraft>;

/** The current plan as the browser shows it: each slot and whether it's filled yet. */
export interface PlanView {
  version: number;
  summary: string;
  mode: TravelMode;
  order: "fixed" | "flexible";
  constraints: TripConstraints;
  objective: TripObjective;
  slots: (DraftSlot & {
    /** skipped: an optional stop the solver left out. */
    status: "pending" | "found" | "chosen" | "skipped";
    /** The place that fills the slot, once the trip is proposed. */
    place?: string;
  })[];
}

export const ProposalAction = z
  .object({
    sessionId: z.uuid(),
    /**
     * Confirm only: the route picked, 0 for the recommended one, 1 or 2 for an alternative.
     * Left out, the recommended route is saved.
     */
    route: z.number().int().min(0).max(ROUTE_LIMITS.alternativesMax).optional(),
  })
  .strict();
export type ProposalAction = z.infer<typeof ProposalAction>;

/** A place the planner may use, as the user sees it. Coordinates come only from tools. */
export interface PlanPlace {
  ref: string;
  provider: "google" | "photon" | "device";
  /** Opening hours, when the provider knows them. */
  hours?: PlaceHours;
  /** Wheelchair-accessible parking, when the provider says. Absent means unknown. */
  wheelchairParking?: boolean;
  /** A wheelchair-accessible entrance, when the provider says. Absent means unknown. */
  wheelchairEntrance?: boolean;
  /** Fuels sold, when asked for and known. */
  fuelTypes?: FuelType[];
  /** EV plugs, when asked for and known. */
  evConnectors?: EvConnector[];
  /** Price range, when the provider has one. */
  price?: PlacePrice;
  /** The geocoder's own id (OpenStreetMap), or "device" for "Your location". */
  providerId: string;
  name: string;
  address: string;
  lat: number;
  lng: number;
}

export interface PlanStop extends PlanPlace {
  /** Minutes spent at the stop: a fixed-table estimate, never the model's guess. */
  dwellMinutes: number | null;
}

/** The route of a proposal, as Google Routes gave it. */
export interface ProposalRoute {
  distanceMeters: number;
  durationSeconds: number;
  trafficAware: boolean;
  legs: RouteLeg[];
  path: LatLng[];
  warnings: string[];
  /** "Fastest · 18 min", and why it's recommended: written by code, when there were others. */
  label?: string;
  why?: string[];
  /** Pass-through points: set once an alternative was chosen, so the trip keeps to it. */
  via?: ViaPoint[];
}

/**
 * Another route for the same stops, with its own checks and timeline, so choosing it shows
 * what changes. The label and details compare it with the recommended route.
 */
export interface ProposalAlternative {
  label: string;
  details: string[];
  via: ViaPoint[];
  route: ProposalRoute;
  avoidChecks: ConstraintCheck[];
  solution?: TripSolution;
  eta?: EtaForecast;
}

/** A trip the planner proposes. Every number here comes from a tool, not the model. */
export interface TripProposal {
  id: string;
  title: string;
  mode: TravelMode;
  stops: PlanStop[];
  route: ProposalRoute;
  /** Sum of the stops' estimated dwell times. */
  dwellMinutes: number;
  status: "pending" | "confirmed" | "rejected" | "expired";
  expiresAt: string;
  /** What the plan optimised for, and the arrival deadline (ISO) if there was one. */
  objective: TripObjective;
  deadlineAt: string | null;
  /** Roads the route was asked to stay off; kept with the saved trip for re-routing. */
  avoid: RouteAvoid[];
  /** One check per road avoided: whether the route stays off it, as far as Google says. */
  avoidChecks: ConstraintCheck[];
  /** When the solver chose the stops and order: timings, constraint checks and why. */
  solution?: TripSolution;
  /** A range around the arrival time, from a prototype model (simulated data). */
  eta?: EtaForecast;
  /** Other routes for the same stops, up to two; the traveller may pick one before Confirm. */
  alternatives?: ProposalAlternative[];
  /**
   * Set when this changes a trip under way instead of making a new one: the trip and revision
   * it's for, the stop being headed for, and what's different about the stops ahead.
   */
  change?: {
    tripId: string;
    version: number;
    next: number;
    added: string[];
    removed: string[];
    reordered: boolean;
  };
}

/** How opening hours look at the planned arrival. */
export type OpeningStatus =
  | "open"
  | "opens_later" // closed on arrival, opens within the wait limit: the timeline waits
  | "closed"
  | "closes_during_visit"
  | "unknown"; // the provider has no hours

/** One stop on the solved timeline. Times are ISO strings; every number comes from code. */
export interface TimelineStop {
  name: string;
  arriveAt: string;
  waitMinutes: number;
  leaveAt: string;
  /** Null for the origin and destination. */
  opening: OpeningStatus | null;
}

export interface ConstraintCheck {
  label: string;
  strength: Strength;
  status: "met" | "missed" | "unknown";
  detail: string;
}

/** The solver's answer, attached to the proposal it produced. */
export interface TripSolution {
  objective: TripObjective;
  timeline: TimelineStop[];
  checks: ConstraintCheck[];
  /** Plain sentences built from the solver's numbers: why this route. */
  reasons: string[];
  /** Optional stops left out, by what was asked for. */
  skipped: string[];
  /** How many complete options were compared (the reasons say so if that wasn't all of them). */
  considered: number;
}

/** No option satisfies every "must": why, and what the traveller could relax. */
export interface PlanInfeasible {
  reasons: string[];
  /** Each option, when chosen, is sent back as the traveller's next message. */
  options: { label: string; message: string }[];
}

/** One step of a planner turn, for the "how this was planned" list. No user text or coordinates. */
export interface PlanStep {
  kind: "model" | "tool";
  /** Tool name, for tool steps. */
  name?: string;
  ok: boolean;
  /** Short, safe description: "3 places", "timeout, retried", … */
  detail: string;
  latencyMs: number;
  /** For tool steps: how many attempts the bounded retry made. */
  attempts?: number;
}

/**
 * One line of a streamed planner turn (`POST /api/plan` with
 * `Accept: application/x-ndjson`): newline-delimited JSON, in this order:
 * `start` and `step` as the turn works, then exactly one `done` or `error`.
 */
export type PlanStreamEvent =
  /** A model call or a tool call has begun. */
  | { type: "start"; kind: "model" | "tool"; name?: string }
  /** A model call or a tool call has finished (the same step the final response lists). */
  | { type: "step"; step: PlanStep }
  | { type: "done"; response: PlanResponse }
  /** What the plain JSON endpoint would have sent as an error status. */
  | { type: "error"; status: number; error: string };

export interface PlanClarification {
  question: string;
  /** Places from the registry the user can pick between. */
  options: PlanPlace[];
}

export type PlanSource = "ai" | "fallback";

export interface PlanResponse {
  sessionId: string;
  reply: string;
  source: PlanSource;
  /**
   * The model the planner runs on, as the app names it ("Claude", "Ollama (qwen3:4b)"). With
   * source "ai" it planned the answer; on a fallback it's the model that failed. Absent when
   * no model is configured.
   */
  plannedBy?: string;
  fallbackReason?: FallbackReason | "deadline" | "step_limit";
  /**
   * The planner needs a starting point and the traveller hasn't shared their location:
   * the app offers to share it. Set by the server only while no location is shared.
   */
  askLocation?: boolean;
  steps: PlanStep[];
  /** The typed plan the model is working to, when it has written one. */
  plan?: PlanView;
  clarification?: PlanClarification;
  proposal?: TripProposal;
  /** When the AI couldn't plan: place searches to pre-fill the Directions form with. */
  prefill?: string[];
  /** The plan's "musts" can't all be met. */
  infeasible?: PlanInfeasible;
  /** Saved preferences that apply to this plan, and whether it uses each one. */
  preferences?: PlanPreferenceUse[];
  /**
   * Standing rules the traveller just stated ("always avoid tolls"), offered as saved
   * preferences. Nothing is saved until they press Save, which is an ordinary
   * `PUT /api/preferences/:key`.
   */
  offeredPreferences?: PreferenceSetting[];
  /** The traveller's own notes behind this answer. "[1]" in the reply is the first. */
  citations?: NoteCitation[];
}

export interface ConfirmResponse {
  tripId: string;
  proposal: TripProposal;
}
