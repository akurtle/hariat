import { randomUUID } from "node:crypto";
import type Anthropic from "@anthropic-ai/sdk";
import {
  metersBetween,
  type LatLng,
  type Place,
  type PlanPlace,
  type Route,
  type TravelMode,
  type TripDraft,
  type TripProposal,
} from "@hariat/shared";
import type { TripChange } from "./change";
import type { SeenNote } from "./notes";
import type { Compared, Option, SolveInput } from "../solver/solve";

/**
 * The place registry: every place the planner may use, keyed by a short ref
 * ("p1", "p2", …). Tools add places; the model can only refer to refs that are
 * already here, so it can never introduce a place or a coordinate of its own.
 */
export class PlaceRegistry {
  private readonly byRef = new Map<string, PlanPlace>();
  private readonly byProviderId = new Map<string, string>();
  private next = 1;

  /**
   * Adds a place (or finds it again) and returns its ref. Found again by a search that
   * asked for more (fuel types, EV plugs), the facts it didn't have are added.
   */
  add(place: Place): PlanPlace {
    const known = this.byProviderId.get(place.id);
    if (known) {
      const entry = this.byRef.get(known)!;
      if (!entry.fuelTypes && place.fuelTypes) entry.fuelTypes = place.fuelTypes;
      if (!entry.evConnectors && place.evConnectors) entry.evConnectors = place.evConnectors;
      return entry;
    }
    const entry: PlanPlace = {
      ref: `p${this.next++}`,
      providerId: place.id,
      name: place.name,
      address: place.address,
      lat: place.lat,
      lng: place.lng,
      provider: place.provider ?? "photon",
      ...(place.hours ? { hours: place.hours } : {}),
      ...(place.wheelchairParking !== undefined && { wheelchairParking: place.wheelchairParking }),
      ...(place.wheelchairEntrance !== undefined && {
        wheelchairEntrance: place.wheelchairEntrance,
      }),
      ...(place.fuelTypes && { fuelTypes: place.fuelTypes }),
      ...(place.evConnectors && { evConnectors: place.evConnectors }),
      ...(place.price && { price: place.price }),
    };
    this.byRef.set(entry.ref, entry);
    this.byProviderId.set(place.id, entry.ref);
    return entry;
  }

  /** The device position, under the fixed ref "here". Replaced if it moves. */
  setHere(position: LatLng): PlanPlace {
    const entry: PlanPlace = {
      ref: "here",
      providerId: "device",
      provider: "device",
      name: "Your location",
      address: "",
      ...position,
    };
    this.byRef.set("here", entry);
    return entry;
  }

  get(ref: string): PlanPlace | undefined {
    return this.byRef.get(ref);
  }

  has(ref: string): boolean {
    return this.byRef.has(ref);
  }

  get size(): number {
    return this.byRef.size;
  }
}

/** A route computed this session, so save_trip reuses it instead of paying for it twice. */
export interface CachedRoute {
  refs: string[];
  mode: TravelMode;
  /** Roads avoided, sorted: a route avoiding tolls is a different route. */
  avoid: string;
  /** Whether toll prices were asked for (a budget): a route without them can't price one. */
  tollPrices: boolean;
  /** Whether it came with its alternatives (save_trip's): one without can't offer a choice. */
  alternatives: boolean;
  /** When it was computed (ms): live traffic goes out of date. */
  at: number;
  route: Route;
}

/** The plan the model wrote with draft_plan, and the places found for each slot. */
export interface SessionPlan {
  version: number;
  draft: TripDraft;
  /** Slot id → refs that a search returned for that slot. Only these may fill it. */
  candidates: Map<string, Set<string>>;
}

/** What optimize_trip chose for the current plan; save_trip must propose exactly this. */
export interface SessionSolution {
  planVersion: number;
  mode: TravelMode;
  /** Visiting order, origin to destination. */
  refs: string[];
  /** Slot id → the ref the solver put there (skipped slots are absent). */
  assignment: Map<string, string>;
  /** Slot ids of optional stops left out. */
  skipped: string[];
  input: SolveInput;
  option: Option;
  reasons: string[];
  compared: Compared;
}

export interface PlannerSession {
  id: string;
  /** The signed-in user it belongs to. A guest's conversation has none until they sign in. */
  userId?: string;
  /** The Claude conversation, append-only (thinking blocks must be passed back unchanged). */
  messages: Anthropic.Beta.BetaMessageParam[];
  registry: PlaceRegistry;
  /** Dwell estimates by place ref, from estimate_stop_duration. */
  dwell: Map<string, number>;
  routes: CachedRoute[];
  /** The current typed plan; every route and proposal must match it. */
  plan?: SessionPlan;
  solution?: SessionSolution;
  proposals: Map<string, TripProposal>;
  /** Set while the conversation is about changing a trip under way. */
  change?: TripChange;
  /** Places named in notes about that trip: text from listings, not evidence. */
  changedPlaces: PlanPlace[];
  /** The traveller's own notes the model was sent; only these can be cited. */
  placeNotes: SeenNote[];
  /** Proposal id → the trip its confirmation saved. */
  savedTrips: Map<string, string>;
  /** Fault injection: failed attempts so far, per tool. */
  faults: Map<string, number>;
  /** Things the model should hear about at the start of the next turn (e.g. "trip saved"). */
  notes: string[];
  /** Set while a turn runs: a session handles one message at a time. */
  busy: boolean;
  lastUsed: number;
}

/**
 * Takes the position sent with a turn. A move of more than `minMoveM` replaces "here" and
 * drops every route and solution worked out from the old position; a smaller one is GPS
 * noise, and the position already in use is kept so those stay valid.
 */
export function shareLocation(session: PlannerSession, position: LatLng, minMoveM: number) {
  const known = session.registry.get("here");
  if (known && metersBetween(known, position) <= minMoveM) return;
  session.registry.setHere(position);
  session.routes = session.routes.filter((r) => !r.refs.includes("here"));
  if (session.solution?.refs.includes("here")) session.solution = undefined;
}

export interface SessionStoreOptions {
  ttlMs: number;
  maxSessions: number;
}

/**
 * In-memory planner sessions. Short-lived by design (see DECISIONS.md, "Planner
 * sessions in memory"): lost on restart and not shared between server processes.
 */
export class SessionStore {
  private readonly sessions = new Map<string, PlannerSession>();

  constructor(
    private readonly opts: SessionStoreOptions,
    private readonly now: () => number = Date.now,
  ) {}

  /** The session for this id, or a new one when the id is missing, unknown or expired. */
  getOrCreate(id: string | undefined): PlannerSession {
    this.sweep();
    const existing = id ? this.sessions.get(id) : undefined;
    if (existing) {
      existing.lastUsed = this.now();
      return existing;
    }
    // Make room: drop the least recently used session.
    if (this.sessions.size >= this.opts.maxSessions) {
      let oldest: PlannerSession | undefined;
      for (const s of this.sessions.values()) {
        if (!s.busy && (!oldest || s.lastUsed < oldest.lastUsed)) oldest = s;
      }
      if (oldest) this.sessions.delete(oldest.id);
    }
    const session: PlannerSession = {
      id: randomUUID(),
      messages: [],
      registry: new PlaceRegistry(),
      dwell: new Map(),
      routes: [],
      proposals: new Map(),
      changedPlaces: [],
      placeNotes: [],
      savedTrips: new Map(),
      faults: new Map(),
      notes: [],
      busy: false,
      lastUsed: this.now(),
    };
    this.sessions.set(session.id, session);
    return session;
  }

  get(id: string): PlannerSession | undefined {
    this.sweep();
    return this.sessions.get(id);
  }

  private sweep() {
    const cutoff = this.now() - this.opts.ttlMs;
    for (const [id, s] of this.sessions) {
      if (!s.busy && s.lastUsed < cutoff) this.sessions.delete(id);
    }
  }
}
