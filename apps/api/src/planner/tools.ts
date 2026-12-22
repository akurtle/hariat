import { randomUUID } from "node:crypto";
import type Anthropic from "@anthropic-ai/sdk";
import {
  TravelMode,
  type LatLng,
  type PlanClarification,
  type PlanPlace,
  type Route,
  type TripProposal,
} from "@hariat/shared";
import { z } from "zod";
import type { Geocoder } from "../chat/geocode";
import { RoutingError, type Router } from "../routing/types";
import type { PlannerSession } from "./session";

// ---------------------------------------------------------------------------
// What a tool returns to the loop. Content goes back to the model as JSON;
// detail is the short, privacy-safe line shown in the step list and traces.
// ---------------------------------------------------------------------------

export type ToolErrorCode =
  | "unknown_tool"
  | "invalid_args"
  | "unknown_ref"
  | "not_found"
  | "unavailable"
  | "timeout"
  | "upstream"
  | "no_route";

/** Transient failures worth one more attempt; the rest won't change on retry. */
export const RETRYABLE: ReadonlySet<ToolErrorCode> = new Set(["timeout", "upstream"]);

export class ToolError extends Error {
  constructor(
    readonly code: ToolErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "ToolError";
  }
}

export interface ToolSuccess {
  content: unknown;
  detail: string;
  /** Tools that end the turn: the user has to answer or confirm before planning goes on. */
  clarification?: PlanClarification;
  proposal?: TripProposal;
}

export interface ToolContext {
  session: PlannerSession;
  geocode: Geocoder;
  route?: Router;
  /** Map centre for this turn: searches without a known place start here. */
  center?: LatLng;
  proposalTtlMs: number;
  now: () => Date;
}

interface ToolSpec<A> {
  definition: Anthropic.Beta.BetaTool;
  /** Server-side validation, stricter than the schema the API enforces. */
  args: z.ZodType<A>;
  run: (args: A, ctx: ToolContext) => Promise<ToolSuccess>;
}

// ---------------------------------------------------------------------------
// Validation helpers
// ---------------------------------------------------------------------------

const Ref = z.string().regex(/^(p\d{1,4}|here)$/, "a place ref such as p1 or here");
const Query = z.string().trim().min(2).max(120);
const StopRefs = z.array(Ref).min(2).max(10);

function place(ctx: ToolContext, ref: string): PlanPlace {
  const p = ctx.session.registry.get(ref);
  if (!p) {
    throw new ToolError(
      "unknown_ref",
      `No place has ref "${ref}". Use a ref returned by geocode_place or search_nearby_places.`,
    );
  }
  return p;
}

/** What the model sees for a place: never the coordinates, which it has no use for. */
const forModel = (p: PlanPlace) => ({ ref: p.ref, name: p.name, address: p.address });

async function geocodeOrFail(ctx: ToolContext, query: string, near?: LatLng) {
  try {
    return await ctx.geocode(query, near);
  } catch (err) {
    const timeout = err instanceof DOMException && err.name === "TimeoutError";
    throw new ToolError(
      timeout ? "timeout" : "upstream",
      "Place search isn't responding right now.",
    );
  }
}

/** The same route for the same stops and mode is computed once per session. */
async function routeFor(ctx: ToolContext, refs: string[], mode: TravelMode): Promise<Route> {
  const cached = ctx.session.routes.find(
    (r) =>
      r.mode === mode && r.refs.length === refs.length && r.refs.every((x, i) => x === refs[i]),
  );
  if (cached) return cached.route;
  if (!ctx.route) {
    throw new ToolError("unavailable", "Routing is not configured on this server.");
  }
  const stops = refs.map((ref) => {
    const p = place(ctx, ref);
    return { lat: p.lat, lng: p.lng };
  });
  try {
    const route = await ctx.route({ stops, mode });
    ctx.session.routes.push({ refs, mode, route });
    return route;
  } catch (err) {
    if (!(err instanceof RoutingError)) throw err;
    const code: ToolErrorCode =
      err.kind === "timeout"
        ? "timeout"
        : err.kind === "no_route" || err.kind === "bad_request"
          ? "no_route"
          : err.kind === "upstream"
            ? "upstream"
            : "unavailable";
    throw new ToolError(code, `Routing failed (${err.kind}).`);
  }
}

function noConsecutiveRepeats(refs: string[]) {
  for (let i = 1; i < refs.length; i++) {
    if (refs[i] === refs[i - 1]) {
      throw new ToolError("invalid_args", `Stop ${i + 1} repeats stop ${i}; remove the duplicate.`);
    }
  }
}

const km = (m: number) => Math.round(m / 100) / 10;
const min = (s: number) => Math.round(s / 60);

// ---------------------------------------------------------------------------
// Dwell estimates: a fixed table, labelled as an estimate everywhere it shows.
// ---------------------------------------------------------------------------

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

export const DWELL_MINUTES: Record<(typeof STOP_KINDS)[number], number> = {
  fuel: 10,
  coffee: 15,
  fast_food: 20,
  restaurant: 60,
  grocery: 30,
  pharmacy: 10,
  bank: 10,
  shopping: 45,
  sightseeing: 45,
  pickup_dropoff: 5,
  other: 15,
};

// ---------------------------------------------------------------------------
// The tools. This record is the allow-list: a name not in it is never run.
// ---------------------------------------------------------------------------

const modeSchema = { type: "string", enum: TravelMode.options } as const;

const geocodePlace: ToolSpec<{ query: string }> = {
  definition: {
    name: "geocode_place",
    description:
      'Find a specific named place or street address ("Avalon Mall", "40 Water Street"). ' +
      "Returns up to 5 matches, nearest to the map first, each with a ref to use in other tools.",
    strict: true,
    input_schema: {
      type: "object",
      properties: { query: { type: "string", description: "Name or address, 2-120 characters." } },
      required: ["query"],
      additionalProperties: false,
    },
  },
  args: z.object({ query: Query }).strict(),
  async run({ query }, ctx) {
    const found = await geocodeOrFail(ctx, query, ctx.center);
    const places = found.map((p) => ctx.session.registry.add(p));
    return {
      content: { matches: places.map(forModel) },
      detail: `${places.length} match${places.length === 1 ? "" : "es"}`,
    };
  },
};

const searchNearby: ToolSpec<{ query: string; near_ref?: string }> = {
  definition: {
    name: "search_nearby_places",
    description:
      'Find places of a kind ("coffee", "gas station", "pharmacy") near a place you already ' +
      "have a ref for, or near where the traveller is looking when near_ref is left out. " +
      "Returns up to 5 places, nearest first, each with a ref.",
    strict: true,
    input_schema: {
      type: "object",
      properties: {
        query: { type: "string", description: "Kind of place, 2-120 characters." },
        near_ref: { type: "string", description: "Ref of a place to search around." },
      },
      required: ["query"],
      additionalProperties: false,
    },
  },
  args: z.object({ query: Query, near_ref: Ref.optional() }).strict(),
  async run({ query, near_ref }, ctx) {
    const near = near_ref ? place(ctx, near_ref) : ctx.center;
    const found = await geocodeOrFail(ctx, query, near);
    const places = found.map((p) => ctx.session.registry.add(p));
    return {
      content: { near: near_ref ?? "map view", places: places.map(forModel) },
      detail: `${places.length} place${places.length === 1 ? "" : "s"}`,
    };
  },
};

const computeRoute: ToolSpec<{ stop_refs: string[]; mode: TravelMode }> = {
  definition: {
    name: "compute_route",
    description:
      "Compute the route through 2 to 10 places in the given order (first is the start, last the " +
      "destination). Returns distance and travel time per leg and in total, from the routing " +
      "provider, and whether live traffic is included.",
    strict: true,
    input_schema: {
      type: "object",
      properties: {
        stop_refs: {
          type: "array",
          items: { type: "string" },
          description: "Place refs in visiting order, 2 to 10 of them.",
        },
        mode: modeSchema,
      },
      required: ["stop_refs", "mode"],
      additionalProperties: false,
    },
  },
  args: z.object({ stop_refs: StopRefs, mode: TravelMode }).strict(),
  async run({ stop_refs, mode }, ctx) {
    stop_refs.forEach((ref) => place(ctx, ref));
    noConsecutiveRepeats(stop_refs);
    const route = await routeFor(ctx, stop_refs, mode);
    return {
      content: {
        stop_refs,
        mode,
        distance_km: km(route.distanceMeters),
        travel_minutes: min(route.durationSeconds),
        traffic_aware: route.trafficAware,
        legs: route.legs.map((leg, i) => ({
          from: stop_refs[i],
          to: stop_refs[i + 1],
          distance_km: km(leg.distanceMeters),
          travel_minutes: min(leg.durationSeconds),
        })),
      },
      detail: `${stop_refs.length} stops, ${route.legs.length} leg${route.legs.length === 1 ? "" : "s"}`,
    };
  },
};

const estimateStopDuration: ToolSpec<{ stop_ref: string; kind: (typeof STOP_KINDS)[number] }> = {
  definition: {
    name: "estimate_stop_duration",
    description:
      "Estimate how long the traveller will spend at a stop, from a fixed table by kind of stop. " +
      "Use it for every stop between the start and the destination.",
    strict: true,
    input_schema: {
      type: "object",
      properties: {
        stop_ref: { type: "string" },
        kind: { type: "string", enum: [...STOP_KINDS] },
      },
      required: ["stop_ref", "kind"],
      additionalProperties: false,
    },
  },
  args: z.object({ stop_ref: Ref, kind: z.enum(STOP_KINDS) }).strict(),
  async run({ stop_ref, kind }, ctx) {
    place(ctx, stop_ref);
    const minutes = DWELL_MINUTES[kind];
    ctx.session.dwell.set(stop_ref, minutes);
    return {
      content: { stop_ref, kind, minutes, source: "fixed estimate table, not live data" },
      detail: `${kind}: ${minutes} min`,
    };
  },
};

const askClarification: ToolSpec<{ question: string; option_refs: string[] }> = {
  definition: {
    name: "ask_clarification",
    description:
      "Ask the traveller a question when the request is ambiguous (several plausible matches, a " +
      "missing start or destination). Offer the candidate places as options by ref; the app shows " +
      "them as buttons. Ends your turn.",
    strict: true,
    input_schema: {
      type: "object",
      properties: {
        question: { type: "string" },
        option_refs: {
          type: "array",
          items: { type: "string" },
          description: "Up to 5 refs to offer as choices; empty for an open question.",
        },
      },
      required: ["question", "option_refs"],
      additionalProperties: false,
    },
  },
  args: z
    .object({ question: z.string().trim().min(3).max(300), option_refs: z.array(Ref).max(5) })
    .strict(),
  async run({ question, option_refs }, ctx) {
    const options = option_refs.map((ref) => place(ctx, ref));
    return {
      content: { status: "shown_to_traveller", note: "Wait for their answer." },
      detail: `${options.length} option${options.length === 1 ? "" : "s"}`,
      clarification: { question, options },
    };
  },
};

const saveTrip: ToolSpec<{ title: string; stop_refs: string[]; mode: TravelMode }> = {
  definition: {
    name: "save_trip",
    description:
      "Propose the finished trip to the traveller. Nothing is saved until they press Confirm in " +
      "the app, so this never commits anything by itself. Call it once the route has been " +
      "computed for exactly these stops and mode. Ends your turn.",
    strict: true,
    input_schema: {
      type: "object",
      properties: {
        title: { type: "string", description: 'Short trip name, e.g. "Mall, then coffee".' },
        stop_refs: { type: "array", items: { type: "string" } },
        mode: modeSchema,
      },
      required: ["title", "stop_refs", "mode"],
      additionalProperties: false,
    },
  },
  args: z
    .object({ title: z.string().trim().min(1).max(80), stop_refs: StopRefs, mode: TravelMode })
    .strict(),
  async run({ title, stop_refs, mode }, ctx) {
    const places = stop_refs.map((ref) => place(ctx, ref));
    noConsecutiveRepeats(stop_refs);
    // Recomputed (or reused from the cache) here, so the proposal's numbers always
    // match its stops: the model can't pair a route with different stops.
    const route = await routeFor(ctx, stop_refs, mode);

    const stops = places.map((p, i) => ({
      ...p,
      // Only stops in between get a dwell time; the start and destination don't.
      dwellMinutes: i > 0 && i < places.length - 1 ? (ctx.session.dwell.get(p.ref) ?? null) : null,
    }));
    // A new proposal replaces any earlier one still waiting.
    for (const p of ctx.session.proposals.values()) {
      if (p.status === "pending") p.status = "expired";
    }
    const proposal: TripProposal = {
      id: randomUUID(),
      title,
      mode,
      stops,
      route: {
        distanceMeters: route.distanceMeters,
        durationSeconds: route.durationSeconds,
        trafficAware: route.trafficAware,
        legs: route.legs,
        path: route.path,
        warnings: route.warnings,
      },
      dwellMinutes: stops.reduce((n, s) => n + (s.dwellMinutes ?? 0), 0),
      status: "pending",
      expiresAt: new Date(ctx.now().getTime() + ctx.proposalTtlMs).toISOString(),
    };
    ctx.session.proposals.set(proposal.id, proposal);
    return {
      content: { status: "awaiting_confirmation", proposal_id: proposal.id },
      detail: `${stops.length} stops proposed`,
      proposal,
    };
  },
};

// The registry is typed per tool; the loop only needs the common shape.
type AnyTool = ToolSpec<never>;
export const TOOLS: Record<string, AnyTool> = Object.fromEntries(
  [geocodePlace, searchNearby, computeRoute, estimateStopDuration, askClarification, saveTrip].map(
    (t) => [t.definition.name, t as unknown as AnyTool],
  ),
);

export const TOOL_DEFINITIONS: Anthropic.Beta.BetaTool[] = Object.values(TOOLS).map(
  (t) => t.definition,
);

/**
 * Validates and runs one tool call. Unknown tools and bad arguments fail here,
 * before any service is touched.
 */
export async function runTool(
  name: string,
  input: unknown,
  ctx: ToolContext,
): Promise<ToolSuccess> {
  const tool = TOOLS[name];
  if (!tool) throw new ToolError("unknown_tool", `There is no tool called "${name}".`);
  const parsed = (tool.args as z.ZodType).safeParse(input);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    throw new ToolError(
      "invalid_args",
      `Invalid arguments for ${name}: ${issue?.path.join(".") || "input"} ${issue?.message ?? ""}`.trim(),
    );
  }
  return tool.run(parsed.data as never, ctx);
}
