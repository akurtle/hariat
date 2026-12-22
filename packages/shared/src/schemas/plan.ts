import { z } from "zod";
import type { FallbackReason } from "./chat";
import { CHAT_LIMITS } from "./chat";
import { LatLng } from "./geo";
import { TravelMode, type RouteLeg } from "./route";

/**
 * The AI trip planner's API. The model proposes; the server validates every
 * step, and nothing is saved until the user confirms a proposal.
 */

export const PLAN_LIMITS = {
  messageMaxChars: CHAT_LIMITS.messageMaxChars,
  bodyMaxBytes: 4 * 1024,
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
  })
  .strict();
export type PlanRequest = z.infer<typeof PlanRequest>;

/** Kinds of stop the planner knows; each has a fixed dwell estimate on the server. */
export const STOP_KINDS = [
  "fuel",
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

/**
 * One place the trip needs, before anything is looked up. A slot is filled
 * later by a place a search returns for it (or by "here").
 */
export const DraftSlot = z
  .object({
    /** "s1", "s2", … */
    slot: z.string().regex(/^s\d{1,2}$/, 'a slot id such as "s1"'),
    role: z.enum(["origin", "stop", "destination"]),
    /** here: the traveller's location; named: a specific place or address; category: a kind of place. */
    source: z.enum(["here", "named", "category"]),
    /** What to search for; null for "here". */
    query: z.string().trim().min(2).max(120).nullable(),
    /** For stops in between: what kind of stop, for the dwell estimate. */
    kind: StopKind.nullable(),
  })
  .strict();
export type DraftSlot = z.infer<typeof DraftSlot>;

/**
 * The typed trip plan the model writes before calling any other tool. The shape
 * is enforced by the API (strict tool schema); the rules below are checked here.
 * Every later route and proposal must match it, slot for slot.
 */
export const TripDraft = z
  .object({
    summary: z.string().trim().min(3).max(200),
    mode: TravelMode,
    /** In visiting order: the origin, any stops, then the destination. */
    slots: z.array(DraftSlot).min(2).max(10),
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
    });
    const [first, last] = [slots[0]!, slots.at(-1)!];
    const same =
      first.source === last.source &&
      (first.source === "here" || first.query?.toLowerCase() === last.query?.toLowerCase());
    // A round trip (back to the start) is fine, but only with somewhere to go in between.
    if (same && slots.length === 2) issue("origin and destination are the same place");
  });
export type TripDraft = z.infer<typeof TripDraft>;

/** The current plan as the browser shows it: each slot and whether it's filled yet. */
export interface PlanView {
  version: number;
  summary: string;
  mode: TravelMode;
  slots: (DraftSlot & {
    status: "pending" | "found" | "chosen";
    /** The place that fills the slot, once the trip is proposed. */
    place?: string;
  })[];
}

export const ProposalAction = z.object({ sessionId: z.uuid() }).strict();
export type ProposalAction = z.infer<typeof ProposalAction>;

/** A place the planner may use, as the user sees it. Coordinates come only from tools. */
export interface PlanPlace {
  ref: string;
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

/** A trip the planner proposes. Every number here comes from a tool, not the model. */
export interface TripProposal {
  id: string;
  title: string;
  mode: TravelMode;
  stops: PlanStop[];
  route: {
    distanceMeters: number;
    durationSeconds: number;
    trafficAware: boolean;
    legs: RouteLeg[];
    path: LatLng[];
    warnings: string[];
  };
  /** Sum of the stops' estimated dwell times. */
  dwellMinutes: number;
  status: "pending" | "confirmed" | "rejected" | "expired";
  expiresAt: string;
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
  fallbackReason?: FallbackReason | "deadline" | "step_limit";
  steps: PlanStep[];
  /** The typed plan the model is working to, when it has written one. */
  plan?: PlanView;
  clarification?: PlanClarification;
  proposal?: TripProposal;
  /** When the AI couldn't plan: place searches to pre-fill the Directions form with. */
  prefill?: string[];
}

export interface ConfirmResponse {
  tripId: string;
  proposal: TripProposal;
}
