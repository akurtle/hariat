import { randomUUID } from "node:crypto";
import type Anthropic from "@anthropic-ai/sdk";
import {
  EV_CONNECTORS,
  FUEL_TYPES,
  PLAN_LIMITS,
  PREFERENCE_SETTINGS,
  ROUTE_AVOIDS,
  SLOT_ROLES,
  SLOT_SOURCES,
  STOP_KINDS,
  STOP_ORDERS,
  Strength,
  WISHES,
  TRIP_OBJECTIVES,
  StopKind,
  TravelMode,
  TripDraft,
  type ConstraintCheck,
  type DraftSlot,
  type LatLng,
  type PlaceNote,
  type PlanClarification,
  type PlanInfeasible,
  type PlanPlace,
  type PreferenceSetting,
  type ProposalAlternative,
  type ProposalRoute,
  type Route,
  type RouteAvoid,
  type TripProposal,
  type TripSolution,
  forecastEta,
  type EtaForecast,
} from "@hariat/shared";
import { z } from "zod";
import type { Geocoder, SearchOptions } from "../chat/geocode";
import { MATRIX_MAX_POINTS, type Matrix } from "../routing/matrix";
import { RoutingError, type Router } from "../routing/types";
import { infeasibleOf, nextClock, reasonsFor, solutionOf } from "../solver/explain";
import { requirementsOf } from "../solver/requirements";
import { evaluate, solve, type SolveInput, type SolverStop } from "../solver/solve";
import { changeOf } from "./change";
import { noteForModel, noteSeen } from "./notes";
import type { PlannerSession, SessionPlan } from "./session";

// ---------------------------------------------------------------------------
// What a tool returns to the loop. Content goes back to the model as JSON;
// detail is the short, privacy-safe line shown in the step list and traces.
// ---------------------------------------------------------------------------

export type ToolErrorCode =
  | "unknown_tool"
  | "invalid_args"
  | "unknown_ref"
  | "invalid_plan"
  /** The plan starts or ends at "here", but no location has been shared. */
  | "needs_location"
  | "plan_required"
  | "plan_mismatch"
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
  /** The question asks where the traveller is starting from: offer to share their location. */
  askLocation?: boolean;
  proposal?: TripProposal;
  /** What the model wrote for the traveller with the proposal (save_trip's note). */
  note?: string;
  /** The plan's musts can't all be met: the traveller picks what to relax. */
  infeasible?: PlanInfeasible;
  /** A saved preference to offer the traveller. Doesn't end the turn. */
  offeredPreference?: PreferenceSetting;
}

export interface ToolContext {
  session: PlannerSession;
  geocode: Geocoder;
  route?: Router;
  /** Travel times between every pair of places, for optimize_trip. */
  matrix?: Matrix;
  /** Map centre for this turn: searches without a known place start here. */
  center?: LatLng;
  /** The traveller's clock, for "by 5 pm" and the times shown. */
  utcOffsetMinutes: number;
  /** What the traveller has saved already, so it isn't offered again. */
  preferences?: PreferenceSetting[];
  /** The traveller's own notes about these places. Absent for a guest. */
  notesAbout?: (placeIds: string[]) => Promise<PlaceNote[]>;
  /** Longest wait for a stop to open that still counts as a plan. */
  maxWaitMinutes: number;
  /** Places compared per category stop. */
  maxCandidates: number;
  proposalTtlMs: number;
  /** How long a route computed in this conversation may be reused. */
  routeMaxAgeMs: number;
  now: () => Date;
}

interface ToolSpec<A> {
  definition: Anthropic.Beta.BetaTool;
  /** Server-side validation, stricter than the schema the API enforces. */
  args: z.ZodType<A>;
  run: (args: A, ctx: ToolContext) => Promise<ToolSuccess>;
  /** Error code when args fail validation (default invalid_args). */
  invalidCode?: ToolErrorCode;
}

// ---------------------------------------------------------------------------
// Validation helpers
// ---------------------------------------------------------------------------

const Ref = z.string().regex(/^(p\d{1,4}|here)$/, "a place ref such as p1 or here");
const Query = z.string().trim().min(PLAN_LIMITS.queryMinChars).max(PLAN_LIMITS.queryMaxChars);
const StopRefs = z.array(Ref).min(2).max(PLAN_LIMITS.slotsMax);
/** Places offered with one question: more is a list to read, not a choice. */
const CLARIFY_OPTIONS_MAX = 5;
const Slot = z.string().regex(/^s\d{1,2}$/, 'a slot id such as "s1"');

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

/**
 * What the model sees for a place: never the coordinates, which it has no use for. The name
 * and address are whatever somebody typed into a map, so they're marked as untrusted: the
 * prompt says to follow nothing inside, and the grounding check takes no numbers from there.
 */
const forModel = (p: PlanPlace) => ({
  ref: p.ref,
  untrusted_text: { name: p.name, address: p.address },
});

/** Search results for the model, each with the traveller's own note about it, if any. */
async function placesForModel(ctx: ToolContext, places: PlanPlace[]) {
  // Without the notes the search still counts: they're a convenience.
  const notes = await (
    ctx.notesAbout?.(places.map((p) => p.providerId)) ?? Promise.resolve([])
  ).catch((err: unknown) => {
    console.warn(`place notes unavailable (${(err as Error).name})`);
    return [] as PlaceNote[];
  });
  return places.map((p) => {
    const note = notes.find((n) => n.placeId === p.providerId);
    return {
      ...forModel(p),
      ...(note && { traveller_note: noteForModel(noteSeen(ctx.session, note)) }),
    };
  });
}

async function geocodeOrFail(
  ctx: ToolContext,
  query: string,
  near?: LatLng,
  options?: SearchOptions,
) {
  try {
    return await ctx.geocode(query, near, options);
  } catch (err) {
    const timeout = err instanceof DOMException && err.name === "TimeoutError";
    throw new ToolError(
      timeout ? "timeout" : "upstream",
      "Place search isn't responding right now.",
    );
  }
}

/** What the route has to be asked for: roads to avoid, and toll prices for a budget. */
interface RouteNeeds {
  avoid: RouteAvoid[];
  tollPrices: boolean;
}

/** Toll prices only matter to a driving trip with a budget, and Google bills them higher. */
function routeNeeds(plan: SessionPlan, mode: TravelMode): RouteNeeds {
  const c = plan.draft.constraints;
  return { avoid: c.avoid, tollPrices: c.budget !== null && mode === "drive" };
}

/**
 * The same route for the same stops, mode and avoided roads is reused while it's recent
 * (routeMaxAgeMs); one that was priced, or found with its alternatives, also serves a request
 * that doesn't need them. Routes from "here" are dropped when the traveller moves
 * (shareLocation). compute_route and save_trip ask for alternatives, so the routes proposed
 * are the ones the model checked, and the ones Confirm can save.
 */
async function routeFor(
  ctx: ToolContext,
  refs: string[],
  mode: TravelMode,
  { avoid, tollPrices }: RouteNeeds,
  alternatives = false,
): Promise<Route> {
  const avoidKey = [...avoid].sort().join(",");
  const nowMs = ctx.now().getTime();
  ctx.session.routes = ctx.session.routes.filter((r) => nowMs - r.at < ctx.routeMaxAgeMs);
  const cached = ctx.session.routes.find(
    (r) =>
      r.mode === mode &&
      r.avoid === avoidKey &&
      (r.tollPrices || !tollPrices) &&
      (r.alternatives || !alternatives) &&
      r.refs.length === refs.length &&
      r.refs.every((x, i) => x === refs[i]),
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
    const route = await ctx.route({
      stops,
      mode,
      ...(avoid.length > 0 && { avoid }),
      ...(tollPrices && { tollPrices }),
      ...(alternatives && { alternatives }),
    });
    ctx.session.routes.push({
      refs,
      mode,
      avoid: avoidKey,
      tollPrices,
      alternatives,
      at: nowMs,
      route,
    });
    return route;
  } catch (err) {
    throw routingToolError(err, "Routing");
  }
}

/**
 * One check per road avoided. Google treats avoiding as a preference ("where reasonable"),
 * so these are prefers. Tolls can be checked (Google reports them); highways can't.
 */
export function avoidChecksOf(avoid: RouteAvoid[], route: Route): ConstraintCheck[] {
  return avoid.map((a): ConstraintCheck => {
    if (a === "highways") {
      return {
        label: "Avoid highways",
        strength: "prefer",
        status: "unknown",
        detail: "Google was asked to avoid highways but doesn't say whether this route uses one.",
      };
    }
    return {
      label: "Avoid tolls",
      strength: "prefer",
      status: route.tolls === undefined ? "unknown" : route.tolls ? "missed" : "met",
      detail:
        route.tolls === undefined
          ? "The routing service didn't say whether this route has tolls."
          : route.tolls
            ? "This route has tolls: Google found no reasonable way around them."
            : "No tolls on this route.",
    };
  });
}

function routingToolError(err: unknown, what: string): unknown {
  if (!(err instanceof RoutingError)) return err;
  const code: ToolErrorCode =
    err.kind === "timeout"
      ? "timeout"
      : err.kind === "no_route" || err.kind === "bad_request"
        ? "no_route"
        : err.kind === "upstream"
          ? "upstream"
          : "unavailable";
  return new ToolError(code, `${what} failed (${err.kind}).`);
}

function noConsecutiveRepeats(refs: string[]) {
  for (let i = 1; i < refs.length; i++) {
    if (refs[i] === refs[i - 1]) {
      throw new ToolError("invalid_args", `Stop ${i + 1} repeats stop ${i}; remove the duplicate.`);
    }
  }
}

// ---------------------------------------------------------------------------
// The plan: written first with draft_plan, then every lookup, route and
// proposal is checked against it.
// ---------------------------------------------------------------------------

function activePlan(ctx: ToolContext): SessionPlan {
  const plan = ctx.session.plan;
  if (!plan) {
    throw new ToolError(
      "plan_required",
      "Call draft_plan first: write down the trip you understood (start, stops, destination, mode) before looking anything up.",
    );
  }
  return plan;
}

const describeSlot = (s: DraftSlot) =>
  s.source === "here" ? `${s.slot} (here)` : `${s.slot} (${s.role}: "${s.query}")`;

function slotOf(plan: SessionPlan, id: string): DraftSlot {
  const slot = plan.draft.slots.find((s) => s.slot === id);
  if (!slot) {
    const ids = plan.draft.slots.map((s) => s.slot).join(", ");
    throw new ToolError(
      "plan_mismatch",
      `Plan v${plan.version} has no slot "${id}"; its slots are ${ids}.`,
    );
  }
  return slot;
}

/** The stops must be the plan's slots, one ref each, in order, with the plan's mode. */
function matchPlan(plan: SessionPlan, refs: string[], mode: TravelMode) {
  const { slots } = plan.draft;
  const revise = "or revise the plan with draft_plan first";
  if (mode !== plan.draft.mode) {
    throw new ToolError(
      "plan_mismatch",
      `Plan v${plan.version} says ${plan.draft.mode}, not ${mode}. Use the plan's mode, ${revise}.`,
    );
  }
  if (refs.length !== slots.length) {
    throw new ToolError(
      "plan_mismatch",
      `Plan v${plan.version} has ${slots.length} slots (${slots.map(describeSlot).join(", ")}) but ${refs.length} stops were given. Give one ref per slot in plan order, ${revise}.`,
    );
  }
  refs.forEach((ref, i) => {
    const s = slots[i]!;
    const fills = s.source === "here" ? ref === "here" : !!plan.candidates.get(s.slot)?.has(ref);
    if (!fills) {
      throw new ToolError(
        "plan_mismatch",
        `Stop ${i + 1} (${ref}) doesn't fill slot ${describeSlot(s)}. Use ${s.source === "here" ? '"here"' : `a ref returned for ${s.slot}`}, ${revise}.`,
      );
    }
  });
}

/**
 * Plans with a choice to make (a flexible order, an optional stop, a deadline,
 * a detour limit, opening hours, wheelchair parking, a fuel or EV plug, a budget, fewest stops) go
 * through the solver.
 */
export function needsSolver(draft: TripDraft): boolean {
  const c = draft.constraints;
  return (
    draft.order === "flexible" ||
    draft.slots.some((s) => !s.required) ||
    c.arrive_by !== null ||
    c.max_detour_minutes !== null ||
    c.open_on_arrival !== "ignore" ||
    c.wheelchair_parking !== "ignore" ||
    c.fuel_type !== null ||
    c.ev_connector !== null ||
    c.budget !== null ||
    draft.objective !== "fastest"
  );
}

/** The current solution, if it was made for this version of the plan. */
function currentSolution(ctx: ToolContext, plan: SessionPlan) {
  const sol = ctx.session.solution;
  return sol && sol.planVersion === plan.version ? sol : undefined;
}

/** Routes and proposals: the solver's answer when there is one, else the plan slot for slot. */
function matchRoute(ctx: ToolContext, plan: SessionPlan, refs: string[], mode: TravelMode) {
  const sol = currentSolution(ctx, plan);
  if (sol) {
    if (
      mode !== sol.mode ||
      refs.length !== sol.refs.length ||
      refs.some((r, i) => r !== sol.refs[i])
    ) {
      throw new ToolError(
        "plan_mismatch",
        `optimize_trip chose ${sol.refs.join(", ")} (${sol.mode}) for plan v${plan.version}. Use exactly those stop_refs, or revise the plan with draft_plan.`,
      );
    }
    return;
  }
  if (needsSolver(plan.draft)) {
    throw new ToolError(
      "plan_mismatch",
      `Plan v${plan.version} has constraints or choices (order, optional stops, deadline, detour, opening hours, wheelchair parking, fuel, EV plug, budget or objective), so the solver picks the stops and order. Call optimize_trip first, then use its stop_refs.`,
    );
  }
  matchPlan(plan, refs, mode);
}

/** Records which refs a search returned for a slot. */
function addCandidates(plan: SessionPlan, slot: string, places: PlanPlace[]) {
  const set = plan.candidates.get(slot) ?? new Set<string>();
  for (const p of places) set.add(p.ref);
  plan.candidates.set(slot, set);
}

/** Lookups name the slot they fill; "here" slots need no lookup. */
function lookupSlot(ctx: ToolContext, id: string): { plan: SessionPlan; slot: DraftSlot } {
  const plan = activePlan(ctx);
  const slot = slotOf(plan, id);
  if (slot.source === "here") {
    throw new ToolError(
      "plan_mismatch",
      `Slot ${id} is the traveller's location ("here"); it needs no search.`,
    );
  }
  return { plan, slot };
}

/**
 * The extra place data a search for this slot needs: fuel types for a fuel stop when
 * the plan names a fuel, EV plugs for a charging stop when it names a plug. Google bills
 * these at its top tier, so other searches don't ask (DECISIONS 36).
 */
function extrasFor(plan: SessionPlan, slot: DraftSlot): SearchOptions["extras"] {
  const c = plan.draft.constraints;
  if (slot.role !== "stop") return undefined;
  if (slot.kind === "fuel" && c.fuel_type) return ["fuel"];
  if (slot.kind === "ev_charging" && c.ev_connector) return ["ev"];
  return undefined;
}

const km = (m: number) => Math.round(m / 100) / 10;
const min = (s: number) => Math.round(s / 60);

// ---------------------------------------------------------------------------
// Dwell estimates: a fixed table, labelled as an estimate everywhere it shows.
// ---------------------------------------------------------------------------

export { STOP_KINDS };

export const DWELL_MINUTES: Record<StopKind, number> = {
  fuel: 10,
  ev_charging: 30,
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

// Limits and choices in the definitions come from the schemas that check them.
const QUERY_CHARS = `${PLAN_LIMITS.queryMinChars}-${PLAN_LIMITS.queryMaxChars} characters`;
const strengthSchema = { type: "string", enum: Strength.options } as const;
const modeSchema = { type: "string", enum: TravelMode.options } as const;
const slotSchema = {
  type: "string",
  description: 'The plan slot this search fills, e.g. "s2".',
} as const;

const draftPlan: ToolSpec<TripDraft> = {
  definition: {
    name: "draft_plan",
    description:
      "Write down the trip you understood, before looking anything up: the places in visiting " +
      "order (origin, any stops, destination) and the travel mode. The server checks the plan; " +
      "every search must name the slot it fills, and the route and proposal must match the plan " +
      "slot for slot. Call it again to revise the plan when the trip changes.",
    strict: true,
    input_schema: {
      type: "object",
      properties: {
        summary: {
          type: "string",
          description: 'One line, e.g. "Drive from Avalon Mall to Signal Hill with a coffee stop".',
        },
        mode: modeSchema,
        slots: {
          type: "array",
          description: `2 to ${PLAN_LIMITS.slotsMax} places in visiting order: first the origin, last the destination.`,
          items: {
            type: "object",
            properties: {
              slot: { type: "string", description: '"s1", "s2", … in visiting order.' },
              role: { type: "string", enum: [...SLOT_ROLES] },
              source: {
                type: "string",
                enum: [...SLOT_SOURCES],
                description:
                  'here: the traveller\'s shared location. named: a specific place or address. category: a kind of place ("coffee").',
              },
              query: {
                anyOf: [{ type: "string" }, { type: "null" }],
                description: `What to search for (${QUERY_CHARS}); null for here.`,
              },
              kind: {
                anyOf: [{ type: "string", enum: [...STOP_KINDS] }, { type: "null" }],
                description: "Required for stops in between; null for the origin and destination.",
              },
              required: {
                type: "boolean",
                description:
                  'false only for a stop the traveller wants "if there\'s time" or "if it fits"; the origin and destination are always true.',
              },
              visit_minutes: {
                anyOf: [{ type: "integer" }, { type: "null" }],
                description: `Minutes at this stop if the traveller said (1-${PLAN_LIMITS.visitMinutesMax}); null to use the estimate table. Always null for the origin and destination.`,
              },
            },
            required: ["slot", "role", "source", "query", "kind", "required", "visit_minutes"],
            additionalProperties: false,
          },
        },
        order: {
          type: "string",
          enum: [...STOP_ORDERS],
          description:
            'fixed: visit the stops in the order given (the default, and whenever the traveller says "then"). flexible: the traveller doesn\'t mind the order of the stops in between.',
        },
        order_rules: {
          type: "array",
          description:
            'With a flexible order, stops that must come before others ("the pharmacy before groceries"). Empty otherwise.',
          items: {
            type: "object",
            properties: {
              before: { type: "string", description: "Slot id of the earlier stop." },
              after: { type: "string", description: "Slot id of the later stop." },
            },
            required: ["before", "after"],
            additionalProperties: false,
          },
        },
        constraints: {
          type: "object",
          description:
            'must = the traveller said it has to happen ("I need to be there by 5"); prefer = a wish ("ideally", "if possible").',
          properties: {
            arrive_by: {
              anyOf: [
                {
                  type: "object",
                  properties: {
                    time: { type: "string", description: 'Local time, 24-hour "HH:MM".' },
                    strength: strengthSchema,
                  },
                  required: ["time", "strength"],
                  additionalProperties: false,
                },
                { type: "null" },
              ],
              description: "When they need to reach the destination; null if they didn't say.",
            },
            max_detour_minutes: {
              anyOf: [
                {
                  type: "object",
                  properties: {
                    minutes: { type: "integer", description: `1-${PLAN_LIMITS.detourMinutesMax}.` },
                    strength: strengthSchema,
                  },
                  required: ["minutes", "strength"],
                  additionalProperties: false,
                },
                { type: "null" },
              ],
              description:
                'Most extra minutes the stops may add compared with going straight there ("no more than 10 minutes out of the way"); null if they didn\'t say.',
            },
            open_on_arrival: {
              type: "string",
              enum: [...WISHES],
              description:
                'Should stops be open when they get there? "must" if they said so, "prefer" for stops that obviously need to be open (a shop, a café) when there is a time constraint, otherwise "ignore".',
            },
            avoid: {
              type: "array",
              items: { type: "string", enum: [...ROUTE_AVOIDS] },
              description:
                'Roads to stay off when driving: "tolls" ("no toll roads"), "highways" ("avoid the highway"). Empty unless they asked.',
            },
            wheelchair_parking: {
              type: "string",
              enum: [...WISHES],
              description:
                'Wheelchair-accessible parking where they stop and at the destination: "must" if they need it, "prefer" if they\'d like it, otherwise "ignore".',
            },
            fuel_type: {
              anyOf: [
                {
                  type: "object",
                  properties: {
                    type: { type: "string", enum: [...FUEL_TYPES] },
                    strength: strengthSchema,
                  },
                  required: ["type", "strength"],
                  additionalProperties: false,
                },
                { type: "null" },
              ],
              description:
                'The fuel a fuel stop has to sell ("I need diesel"); null if they didn\'t say. Needs a stop of kind "fuel".',
            },
            ev_connector: {
              anyOf: [
                {
                  type: "object",
                  properties: {
                    type: { type: "string", enum: [...EV_CONNECTORS] },
                    strength: strengthSchema,
                  },
                  required: ["type", "strength"],
                  additionalProperties: false,
                },
                { type: "null" },
              ],
              description:
                'The plug an "ev_charging" stop needs; in North America "CCS" is ccs1 and "Tesla" is nacs. Null if they didn\'t say.',
            },
            budget: {
              anyOf: [
                {
                  type: "object",
                  properties: {
                    amount: {
                      type: "integer",
                      description: `Whole units, 1-${PLAN_LIMITS.budgetMax}.`,
                    },
                    currency: {
                      type: "string",
                      description:
                        'ISO 4217 code. A plain "$" means the local currency where the trip is (CAD in Canada).',
                    },
                    people: {
                      type: "integer",
                      description: `How many people the amount is for (1-${PLAN_LIMITS.peopleMax}); 1 unless they said.`,
                    },
                    strength: strengthSchema,
                  },
                  required: ["amount", "currency", "people", "strength"],
                  additionalProperties: false,
                },
                { type: "null" },
              ],
              description:
                'Most the trip should cost them, with a number ("under $30", "$50 for the two of us"); null if they gave no amount ("cheap" alone is not a budget).',
            },
          },
          required: [
            "arrive_by",
            "max_detour_minutes",
            "open_on_arrival",
            "avoid",
            "wheelchair_parking",
            "fuel_type",
            "ev_connector",
            "budget",
          ],
          additionalProperties: false,
        },
        objective: {
          type: "string",
          enum: [...TRIP_OBJECTIVES],
          description:
            'fastest unless they say otherwise. fewest_stops: "as few stops as possible". lowest_fuel (driving only): "save gas", "least driving", "save my battery". accessible: "the most accessible places", "I use a wheelchair, whatever is most accessible". balanced: "not the fastest at all costs", "a good balance of time and distance".',
        },
      },
      required: ["summary", "mode", "slots", "order", "order_rules", "constraints", "objective"],
      additionalProperties: false,
    },
  },
  args: TripDraft,
  invalidCode: "invalid_plan",
  async run(draft, ctx) {
    if (draft.slots.some((s) => s.source === "here") && !ctx.session.registry.has("here")) {
      throw new ToolError(
        "needs_location",
        "The traveller hasn't shared their location, so \"here\" can't be used. Ask where they're " +
          "starting from with ask_clarification and offer_location true; the app offers to share it.",
      );
    }
    if (ctx.session.change && draft.slots[0]!.source !== "here") {
      throw new ToolError(
        "invalid_plan",
        'The traveller is already on the way, so the rest of the trip starts at "here".',
      );
    }
    // Slots that didn't change keep the places already found for them.
    const prev = ctx.session.plan;
    const candidates = new Map<string, Set<string>>();
    for (const s of draft.slots) {
      const old = prev?.draft.slots.find((o) => o.slot === s.slot);
      const kept = prev?.candidates.get(s.slot);
      if (
        old &&
        kept &&
        old.source === s.source &&
        old.query?.toLowerCase() === s.query?.toLowerCase()
      ) {
        candidates.set(s.slot, kept);
      }
    }
    const version = (prev?.version ?? 0) + 1;
    ctx.session.plan = { version, draft, candidates };
    ctx.session.solution = undefined;
    const solver = needsSolver(draft);
    // On a trip under way most stops are known: say which, so they aren't searched again.
    const kept = ctx.session.change && [...candidates].map(([slot, refs]) => [slot, [...refs]]);
    return {
      content: {
        status: "accepted",
        plan_version: version,
        ...(kept?.length && { already_found: Object.fromEntries(kept) }),
        slots: draft.slots.map(describeSlot),
        next:
          "Find each named or category slot with geocode_place or search_nearby_places, passing its slot id." +
          (solver
            ? " This plan has choices or constraints: then call optimize_trip, and save_trip with the stop_refs it returns."
            : ""),
      },
      detail: `v${version}: ${draft.slots.length} slots${version > 1 ? " (revised)" : ""}`,
    };
  },
};

const geocodePlace: ToolSpec<{ slot: string; query: string }> = {
  definition: {
    name: "geocode_place",
    description:
      'Find a specific named place or street address ("Avalon Mall", "40 Water Street"). ' +
      "Returns the best matches, nearest to the map first, each with a ref to use in other tools.",
    strict: true,
    input_schema: {
      type: "object",
      properties: {
        slot: slotSchema,
        query: { type: "string", description: `Name or address, ${QUERY_CHARS}.` },
      },
      required: ["slot", "query"],
      additionalProperties: false,
    },
  },
  args: z.object({ slot: Slot, query: Query }).strict(),
  async run({ slot, query }, ctx) {
    const { plan, slot: target } = lookupSlot(ctx, slot);
    const extras = extrasFor(plan, target);
    const found = await geocodeOrFail(ctx, query, ctx.center, extras && { extras });
    const places = found.map((p) => ctx.session.registry.add(p));
    addCandidates(plan, slot, places);
    return {
      content: { slot, matches: await placesForModel(ctx, places) },
      detail: `${places.length} match${places.length === 1 ? "" : "es"}`,
    };
  },
};

/**
 * The plan's start and destination as refs, for a search along the route between
 * them: "here", or the first match found for that slot. Undefined until both exist.
 */
function routeEnds(ctx: ToolContext, plan: SessionPlan): [string, string] | undefined {
  const refOf = (role: "origin" | "destination") => {
    const s = plan.draft.slots.find((x) => x.role === role);
    if (!s) return undefined;
    if (s.source === "here") return ctx.session.registry.has("here") ? "here" : undefined;
    return plan.candidates.get(s.slot)?.values().next().value;
  };
  const from = refOf("origin");
  const to = refOf("destination");
  return from && to ? [from, to] : undefined;
}

const searchNearby: ToolSpec<{
  slot: string;
  query: string;
  near_ref?: string;
  on_the_way?: boolean;
}> = {
  definition: {
    name: "search_nearby_places",
    description:
      'Find places of a kind ("coffee", "gas station", "pharmacy"). With on_the_way true, ' +
      "searches along the route from the plan's start to its destination and returns the " +
      "places that take you least out of the way first; the start and destination must be " +
      "found already, or in the same batch with geocode_place. Otherwise searches near near_ref, " +
      "or near where the traveller is looking when near_ref is left out, nearest first. " +
      "Returns a few places, each with a ref.",
    strict: true,
    input_schema: {
      type: "object",
      properties: {
        slot: slotSchema,
        query: { type: "string", description: `Kind of place, ${QUERY_CHARS}.` },
        near_ref: { type: "string", description: "Ref of a place to search around." },
        on_the_way: {
          type: "boolean",
          description: "Search along the route between the plan's start and destination.",
        },
      },
      // Required, not optional: every optional property makes the strict tools' grammar
      // costlier, and that showed up as about 0.8 s on every model call (DECISIONS 32).
      required: ["slot", "query", "on_the_way"],
      additionalProperties: false,
    },
  },
  args: z
    .object({
      slot: Slot,
      query: Query,
      near_ref: Ref.optional(),
      on_the_way: z.boolean().optional(),
    })
    .strict()
    .refine((a) => !(a.on_the_way && a.near_ref), {
      message: "Use near_ref or on_the_way, not both.",
    }),
  async run({ slot, query, near_ref, on_the_way }, ctx) {
    const { plan, slot: target } = lookupSlot(ctx, slot);
    if (!on_the_way) {
      const near = near_ref ? place(ctx, near_ref) : ctx.center;
      const extras = extrasFor(plan, target);
      const found = await geocodeOrFail(ctx, query, near, extras && { extras });
      const places = found.map((p) => ctx.session.registry.add(p));
      addCandidates(plan, slot, places);
      return {
        content: { slot, near: near_ref ?? "map view", places: await placesForModel(ctx, places) },
        detail: `${places.length} place${places.length === 1 ? "" : "s"}`,
      };
    }

    if (target.role !== "stop") {
      throw new ToolError(
        "plan_mismatch",
        `Slot ${slot} is the ${target.role}; only a stop can be searched on the way.`,
      );
    }
    const ends = routeEnds(ctx, plan);
    if (!ends) {
      throw new ToolError(
        "plan_mismatch",
        "Searching on the way needs the start and the destination found first. Find them with " +
          "geocode_place, then search again.",
      );
    }
    // The route the stop has to sit on. Without one (routing down), search between the
    // two ends instead, and say so.
    let path: LatLng[];
    let along = "route";
    try {
      // Only for its line: no toll prices needed.
      const needs = { avoid: plan.draft.constraints.avoid, tollPrices: false };
      path = (await routeFor(ctx, ends, plan.draft.mode, needs)).path;
    } catch (err) {
      if (!(err instanceof ToolError)) throw err;
      path = ends.map((ref) => {
        const p = place(ctx, ref);
        return { lat: p.lat, lng: p.lng };
      });
      along = "straight line (routing unavailable)";
    }
    const extras = extrasFor(plan, target);
    const found = await geocodeOrFail(ctx, query, undefined, {
      along: path,
      ...(extras && { extras }),
    });
    const places = found.map((p) => ctx.session.registry.add(p));
    addCandidates(plan, slot, places);
    return {
      content: {
        slot,
        near: { on_the_way: { from: ends[0], to: ends[1] }, along },
        places: await placesForModel(ctx, places),
      },
      detail: `${places.length} place${places.length === 1 ? "" : "s"} on the way`,
    };
  },
};

const computeRoute: ToolSpec<{ stop_refs: string[]; mode: TravelMode }> = {
  definition: {
    name: "compute_route",
    description:
      "Compute the route through the plan's places, one ref per slot in plan order, with the " +
      "plan's mode. Returns distance and travel time per leg and in total, from the routing " +
      "provider, and whether live traffic is included.",
    strict: true,
    input_schema: {
      type: "object",
      properties: {
        stop_refs: {
          type: "array",
          items: { type: "string" },
          description: `Place refs in visiting order, 2 to ${PLAN_LIMITS.slotsMax} of them.`,
        },
        mode: modeSchema,
      },
      required: ["stop_refs", "mode"],
      additionalProperties: false,
    },
  },
  args: z.object({ stop_refs: StopRefs, mode: TravelMode }).strict(),
  async run({ stop_refs, mode }, ctx) {
    const plan = activePlan(ctx);
    stop_refs.forEach((ref) => place(ctx, ref));
    noConsecutiveRepeats(stop_refs);
    matchRoute(ctx, plan, stop_refs, mode);
    const { avoid } = plan.draft.constraints;
    // With its alternatives, so save_trip reuses this route instead of asking again.
    const route = await routeFor(ctx, stop_refs, mode, routeNeeds(plan, mode), true);
    return {
      content: {
        stop_refs,
        mode,
        distance_km: km(route.distanceMeters),
        travel_minutes: min(route.durationSeconds),
        traffic_aware: route.trafficAware,
        ...(avoid.length > 0 && { avoiding: avoid }),
        ...(route.tolls !== undefined && { has_tolls: route.tolls }),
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

const estimateStopDuration: ToolSpec<{ stop_ref: string; kind: StopKind }> = {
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
  args: z.object({ stop_ref: Ref, kind: StopKind }).strict(),
  async run({ stop_ref, kind }, ctx) {
    const plan = activePlan(ctx);
    place(ctx, stop_ref);
    const slot = plan.draft.slots.find(
      (s) => s.role === "stop" && plan.candidates.get(s.slot)?.has(stop_ref),
    );
    if (!slot) {
      throw new ToolError(
        "plan_mismatch",
        `${stop_ref} wasn't found for any stop in plan v${plan.version}. Estimate only stops between the origin and destination.`,
      );
    }
    if (slot.kind !== kind) {
      throw new ToolError(
        "plan_mismatch",
        `Slot ${slot.slot} is a ${slot.kind} stop in the plan, not ${kind}. Use the plan's kind, or revise the plan.`,
      );
    }
    const minutes = DWELL_MINUTES[kind];
    ctx.session.dwell.set(stop_ref, minutes);
    return {
      content: { stop_ref, kind, minutes, source: "fixed estimate table, not live data" },
      detail: `${kind}: ${minutes} min`,
    };
  },
};

const optimizeTrip: ToolSpec<{ choices: { slot: string; ref: string }[] }> = {
  definition: {
    name: "optimize_trip",
    description:
      "Let the solver choose the trip: which found place to use for each category stop, which " +
      "optional stops to keep, and the visiting order (when the plan's order is flexible), to meet " +
      "the plan's constraints and objective. It computes the timings and opening hours itself. " +
      "Call it after every slot has been searched. Returns the visiting order to pass to " +
      "save_trip, or, when the must constraints can't all be met, shows the traveller what " +
      "they could relax and ends your turn.",
    strict: true,
    input_schema: {
      type: "object",
      properties: {
        choices: {
          type: "array",
          description:
            "The ref to use for a slot, when you or the traveller chose one (a named place with several matches). Slots left out: a named slot uses its first match; a category slot lets the solver compare what was found.",
          items: {
            type: "object",
            properties: { slot: slotSchema, ref: { type: "string" } },
            required: ["slot", "ref"],
            additionalProperties: false,
          },
        },
      },
      required: ["choices"],
      additionalProperties: false,
    },
  },
  args: z
    .object({
      choices: z.array(z.object({ slot: Slot, ref: Ref }).strict()).max(PLAN_LIMITS.slotsMax),
    })
    .strict(),
  async run({ choices }, ctx) {
    const plan = activePlan(ctx);
    const { draft } = plan;
    if (!ctx.matrix) {
      throw new ToolError("unavailable", "Trip optimisation isn't configured on this server.");
    }
    const chosen = new Map(choices.map((c) => [c.slot, c.ref]));
    for (const [slot, ref] of chosen) {
      slotOf(plan, slot);
      if (!plan.candidates.get(slot)?.has(ref)) {
        throw new ToolError("plan_mismatch", `${ref} wasn't returned for slot ${slot}.`);
      }
    }

    // Each slot's candidates: one place for "here", named slots and choices; the
    // nearest few for a category, so the matrix stays within one request.
    const pool = (s: DraftSlot) => [...(plan.candidates.get(s.slot) ?? [])];
    const open = draft.slots.filter((s) => s.source === "category" && !chosen.has(s.slot));
    const fixedCount = draft.slots.length - open.length;
    const perCategory = Math.max(
      1,
      Math.min(
        ctx.maxCandidates,
        Math.floor((MATRIX_MAX_POINTS - fixedCount) / Math.max(1, open.length)),
      ),
    );
    const stops: SolverStop[] = draft.slots.map((s) => {
      let refs: string[];
      if (s.source === "here") refs = ["here"];
      else if (chosen.has(s.slot)) refs = [chosen.get(s.slot)!];
      else refs = pool(s).slice(0, s.source === "category" ? perCategory : 1);
      if (refs.length === 0) {
        throw new ToolError(
          "plan_mismatch",
          `Slot ${describeSlot(s)} has no places yet. Search for it first, or revise the plan.`,
        );
      }
      const candidates = refs.map((ref) => {
        const p = place(ctx, ref);
        return {
          ref,
          name: p.name,
          ...(p.hours && { hours: p.hours }),
          ...(p.wheelchairParking !== undefined && { wheelchairParking: p.wheelchairParking }),
          ...(p.wheelchairEntrance !== undefined && { wheelchairEntrance: p.wheelchairEntrance }),
          ...(p.fuelTypes && { fuelTypes: p.fuelTypes }),
          ...(p.evConnectors && { evConnectors: p.evConnectors }),
          ...(p.price && { price: p.price }),
        };
      });
      const label =
        s.role !== "stop"
          ? candidates[0]!.name
          : s.source === "category"
            ? `the ${s.query} stop`
            : candidates[0]!.name;
      return {
        slot: s.slot,
        role: s.role,
        label,
        required: s.required,
        dwellMinutes: s.role === "stop" ? (s.visit_minutes ?? DWELL_MINUTES[s.kind ?? "other"]) : 0,
        kind: s.kind,
        candidates,
      };
    });

    const refs = [...new Set(stops.flatMap((s) => s.candidates.map((c) => c.ref)))];
    let cells;
    try {
      cells = await ctx.matrix(
        refs.map((r) => {
          const p = place(ctx, r);
          return { lat: p.lat, lng: p.lng };
        }),
        draft.mode,
      );
    } catch (err) {
      throw routingToolError(err, "Travel-time lookup");
    }
    const index = new Map(refs.map((r, i) => [r, i]));
    const nowMs = ctx.now().getTime();
    const tz = ctx.utcOffsetMinutes;
    const c = draft.constraints;
    const input: SolveInput = {
      stops,
      order: draft.order,
      rules: draft.order_rules,
      arriveBy: c.arrive_by && {
        atMs: nextClock(c.arrive_by.time, nowMs, tz),
        strength: c.arrive_by.strength,
      },
      maxDetour: c.max_detour_minutes,
      openOnArrival: c.open_on_arrival,
      requirements: requirementsOf(c, draft),
      budget: c.budget,
      objective: draft.objective,
      departMs: nowMs,
      maxWaitMinutes: ctx.maxWaitMinutes,
      travel: (a, b) => cells[index.get(a)!]?.[index.get(b)!] ?? null,
    };

    const result = solve(input);
    if (result.status === "infeasible") {
      const infeasible = infeasibleOf(input, result.nearest, result.all, tz, result.truncated);
      ctx.session.solution = undefined;
      return {
        content: {
          status: "infeasible_shown_to_traveller",
          reasons: infeasible.reasons,
          options: infeasible.options.map((o) => o.label),
          note: "The traveller will pick what to relax. Wait for their answer, then revise the plan with draft_plan.",
        },
        detail: `no option meets every must (${result.considered} compared)`,
        infeasible,
      };
    }

    const best = result.best;
    const reasons = reasonsFor(input, best, result.all, result, tz);
    const visitRefs = best.visits.map((v) => v.candidate.ref);
    ctx.session.solution = {
      planVersion: plan.version,
      mode: draft.mode,
      refs: visitRefs,
      assignment: new Map(best.visits.map((v) => [stops[v.stopIndex]!.slot, v.candidate.ref])),
      skipped: best.skipped.map((i) => stops[i]!.slot),
      input,
      option: best,
      reasons,
      compared: { considered: result.considered, truncated: result.truncated },
    };
    const solution = solutionOf(input, best, reasons, result, tz);
    return {
      content: {
        status: "solved",
        stop_refs: visitRefs,
        skipped_slots: ctx.session.solution.skipped,
        // Summaries for you; the app shows the timeline and checks itself.
        reasons,
        checks: solution.checks.map((ch) => `${ch.label} (${ch.strength}): ${ch.status}`),
        next: "Call save_trip with exactly these stop_refs and the plan's mode.",
      },
      detail: `${result.considered} option${result.considered === 1 ? "" : "s"} compared${result.truncated ? " (capped)" : ""}`,
    };
  },
};

const askClarification: ToolSpec<{
  question: string;
  option_refs: string[];
  offer_location: boolean;
}> = {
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
          description: `Up to ${CLARIFY_OPTIONS_MAX} refs to offer as choices; empty for an open question.`,
        },
        offer_location: {
          type: "boolean",
          description:
            "true when you're asking where the traveller is starting from: the app offers to share their location.",
        },
      },
      required: ["question", "option_refs", "offer_location"],
      additionalProperties: false,
    },
  },
  args: z
    .object({
      question: z.string().trim().min(3).max(300),
      option_refs: z.array(Ref).max(CLARIFY_OPTIONS_MAX),
      offer_location: z.boolean().default(false),
    })
    .strict(),
  async run({ question, option_refs, offer_location }, ctx) {
    const options = option_refs.map((ref) => place(ctx, ref));
    return {
      content: { status: "shown_to_traveller", note: "Wait for their answer." },
      detail: `${options.length} option${options.length === 1 ? "" : "s"}`,
      clarification: { question, options },
      askLocation: offer_location,
    };
  },
};

const saveTrip: ToolSpec<{
  title: string;
  stop_refs: string[];
  mode: TravelMode;
  note: string | null;
}> = {
  definition: {
    name: "save_trip",
    description:
      "Propose the finished trip to the traveller. Nothing is saved until they press Confirm in " +
      "the app, so this never commits anything by itself. The stops must fill the plan's slots in " +
      "order, with the plan's mode; after optimize_trip, use exactly the stop_refs it returned. Ends your turn.",
    strict: true,
    input_schema: {
      type: "object",
      properties: {
        title: { type: "string", description: 'Short trip name, e.g. "Mall, then coffee".' },
        stop_refs: { type: "array", items: { type: "string" } },
        mode: modeSchema,
        note: {
          type: "string",
          description:
            "One or two short sentences to the traveller, shown with the trip (the turn ends here, so this is your reply). Say anything you couldn't check or couldn't do; don't repeat numbers the app shows.",
        },
      },
      required: ["title", "stop_refs", "mode", "note"],
      additionalProperties: false,
    },
  },
  args: z
    .object({
      title: z.string().trim().min(1).max(80),
      stop_refs: StopRefs,
      mode: TravelMode,
      // Required by the schema the API enforces; optional here so older scripts still run.
      note: z.string().trim().max(400).nullable().default(null),
    })
    .strict(),
  async run({ title, stop_refs, mode, note }, ctx) {
    const plan = activePlan(ctx);
    const places = stop_refs.map((ref) => place(ctx, ref));
    noConsecutiveRepeats(stop_refs);
    matchRoute(ctx, plan, stop_refs, mode);
    // Recomputed (or reused from the cache) here, so the proposal's numbers always
    // match its stops: the model can't pair a route with different stops.
    const { avoid } = plan.draft.constraints;
    const route = await routeFor(ctx, stop_refs, mode, routeNeeds(plan, mode), true);
    const sol = currentSolution(ctx, plan);

    const stops = places.map((p, i) => {
      // Only stops in between get a dwell time; the start and destination don't.
      if (i === 0 || i === places.length - 1) return { ...p, dwellMinutes: null };
      if (sol) {
        const stop = sol.input.stops[sol.option.visits[i]!.stopIndex]!;
        return { ...p, dwellMinutes: stop.dwellMinutes };
      }
      const slot = plan.draft.slots[i];
      return { ...p, dwellMinutes: slot?.visit_minutes ?? ctx.session.dwell.get(p.ref) ?? null };
    });

    // The solver ranked options on matrix times; the timeline and checks shown are
    // recomputed on each route's own legs, so they match the route on the map.
    const solutionFor = (r: Route) =>
      sol &&
      solutionOf(
        sol.input,
        evaluate(
          sol.input,
          sol.option.visits,
          r.legs.map((l) => ({ seconds: l.durationSeconds, meters: l.distanceMeters })),
          sol.option.skipped,
        ),
        sol.reasons,
        sol.compared,
        ctx.utcOffsetMinutes,
        { tolls: r.tolls, tollPrice: r.tollPrice },
      );
    const solution = solutionFor(route);
    const avoidChecks = avoidChecksOf(avoid, route);
    // A new proposal replaces any earlier one still waiting.
    for (const p of ctx.session.proposals.values()) {
      if (p.status === "pending") p.status = "expired";
    }
    const { arrive_by } = plan.draft.constraints;
    const deadlineMs = sol
      ? sol.input.arriveBy?.atMs
      : arrive_by && nextClock(arrive_by.time, ctx.now().getTime(), ctx.utcOffsetMinutes);
    const id = randomUUID();
    const etaFor = (r: Route, s: TripSolution | undefined) =>
      forecastEta({
        legs: r.legs,
        dwellMinutes: stops.slice(1).map((p) => p.dwellMinutes),
        ...(s && { waitMinutes: s.timeline.slice(1).map((t) => t.waitMinutes) }),
        mode,
        departAt: ctx.now().getTime(),
        utcOffsetMinutes: ctx.utcOffsetMinutes,
        seed: id,
        deadlineAt: deadlineMs || null,
      }) ?? undefined;
    const eta = etaFor(route, solution);
    const { alternatives, why } = alternativesOf(route, solution, avoidChecks, (r) => {
      const own = solutionFor(r);
      return { solution: own, avoidChecks: avoidChecksOf(avoid, r), eta: etaFor(r, own) };
    });
    const proposal: TripProposal = {
      id,
      title,
      mode,
      stops,
      route: {
        ...proposalRoute(route),
        ...(route.label && { label: route.label }),
        ...(why && { why }),
      },
      dwellMinutes: stops.reduce((n, s) => n + (s.dwellMinutes ?? 0), 0),
      status: "pending",
      objective: plan.draft.objective,
      deadlineAt: deadlineMs ? new Date(deadlineMs).toISOString() : null,
      expiresAt: new Date(ctx.now().getTime() + ctx.proposalTtlMs).toISOString(),
      avoid,
      avoidChecks,
      ...(solution && { solution }),
      ...(eta && { eta }),
      ...(alternatives.length > 0 && { alternatives }),
      ...(ctx.session.change && { change: changeOf(ctx.session.change, stops) }),
    };
    ctx.session.proposals.set(proposal.id, proposal);
    return {
      content: { status: "awaiting_confirmation", proposal_id: proposal.id },
      detail: `${stops.length} stops proposed`,
      proposal,
      ...(note && { note }),
    };
  },
};

/** One name per setting ("fuel_type:diesel"), so a key can't come with another key's value. */
const settingName = (p: PreferenceSetting) => `${p.key}:${p.value}`;
const SETTINGS = new Map(PREFERENCE_SETTINGS.map((p) => [settingName(p), p]));

const offerPreference: ToolSpec<{ preference: string }> = {
  definition: {
    name: "offer_preference",
    description:
      "Offer to remember a standing rule the traveller has just stated for all their trips " +
      '("always avoid tolls", "my car takes diesel"). The app shows a Save button; nothing is ' +
      "saved unless they press it. Not for a wish about this trip only.",
    strict: true,
    input_schema: {
      type: "object",
      properties: { preference: { type: "string", enum: [...SETTINGS.keys()] } },
      required: ["preference"],
      additionalProperties: false,
    },
  },
  args: z.object({ preference: z.enum([...SETTINGS.keys()]) }).strict(),
  async run({ preference }, ctx) {
    const setting = SETTINGS.get(preference)!;
    if (ctx.preferences?.some((p) => settingName(p) === preference)) {
      return { content: { status: "already_saved" }, detail: `${setting.key} already saved` };
    }
    return {
      content: { status: "offered", note: "Not saved: the traveller has to press Save." },
      detail: `${setting.key} offered`,
      offeredPreference: setting,
    };
  },
};

/** A route as a proposal shows it: Google's numbers and line. */
function proposalRoute(r: Route): ProposalRoute {
  return {
    distanceMeters: r.distanceMeters,
    durationSeconds: r.durationSeconds,
    trafficAware: r.trafficAware,
    legs: r.legs,
    path: r.path,
    warnings: r.warnings,
  };
}

const mustMisses = (checks: ConstraintCheck[]) =>
  checks.filter((c) => c.strength === "must" && c.status === "missed");

/**
 * The route's alternatives with their own checks and timeline. One that misses a "must" the
 * recommended route meets says so in its label, and the reasons for the recommended route
 * say which it keeps to.
 */
export function alternativesOf(
  route: Route,
  solution: TripSolution | undefined,
  avoidChecks: ConstraintCheck[],
  checksFor: (r: Route) => {
    solution: TripSolution | undefined;
    avoidChecks: ConstraintCheck[];
    eta?: EtaForecast | undefined;
  },
): { alternatives: ProposalAlternative[]; why: string[] | undefined } {
  const mainMissed = new Set(
    mustMisses([...(solution?.checks ?? []), ...avoidChecks]).map((c) => c.label),
  );
  const missedBy = new Map<string, number>();
  const alternatives = (route.alternatives ?? []).map((alt): ProposalAlternative => {
    const own = checksFor(alt.route);
    const broken = mustMisses([...(own.solution?.checks ?? []), ...own.avoidChecks]).filter(
      (c) => !mainMissed.has(c.label),
    );
    broken.forEach((c) => missedBy.set(c.label, (missedBy.get(c.label) ?? 0) + 1));
    return {
      label: broken.length > 0 ? `${alt.label} · misses a must` : alt.label,
      details: [...broken.map((c) => `Misses a must: ${c.label} (${c.detail}).`), ...alt.details],
      via: alt.via,
      route: proposalRoute(alt.route),
      avoidChecks: own.avoidChecks,
      ...(own.solution && { solution: own.solution }),
      ...(own.eta && { eta: own.eta }),
    };
  });
  const keeps = [...missedBy].map(([label, n]) =>
    n === alternatives.length
      ? `Meets "${label}", which the other ${n === 1 ? "route doesn't" : "routes don't"}.`
      : `Meets "${label}", which one of the others doesn't.`,
  );
  const why = route.why && [...route.why, ...keeps];
  return { alternatives, why };
}

// The registry is typed per tool; the loop only needs the common shape.
type AnyTool = ToolSpec<never>;
export const TOOLS: Record<string, AnyTool> = Object.fromEntries(
  [
    draftPlan,
    geocodePlace,
    searchNearby,
    computeRoute,
    estimateStopDuration,
    optimizeTrip,
    askClarification,
    saveTrip,
    offerPreference,
  ].map((t) => [t.definition.name, t as unknown as AnyTool]),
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
      tool.invalidCode ?? "invalid_args",
      `Invalid arguments for ${name}: ${issue?.path.join(".") || "input"} ${issue?.message ?? ""}`.trim(),
    );
  }
  return tool.run(parsed.data as never, ctx);
}
