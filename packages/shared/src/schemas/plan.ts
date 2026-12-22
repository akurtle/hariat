import { z } from "zod";
import type { FallbackReason } from "./chat";
import { CHAT_LIMITS } from "./chat";
import { LatLng } from "./geo";
import type { RouteLeg, TravelMode } from "./route";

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
  clarification?: PlanClarification;
  proposal?: TripProposal;
  /** When the AI couldn't plan: place searches to pre-fill the Directions form with. */
  prefill?: string[];
}

export interface ConfirmResponse {
  tripId: string;
  proposal: TripProposal;
}
