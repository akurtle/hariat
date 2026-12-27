import {
  PLAN_LIMITS,
  type PlanPlace,
  type RouteAvoid,
  type TravelMode,
  type TripProposal,
} from "@hariat/shared";
import type { PlannerSession } from "./session";

/**
 * Changing a trip that's under way (DECISIONS 52). The stops still ahead become the
 * conversation's current plan, so the planner revises it like any plan it wrote itself, and
 * Confirm writes the trip's next revision.
 */

/** A saved trip being driven, as its latest revision has it. */
export interface RunningTrip {
  id: string;
  title: string;
  version: number;
  mode: TravelMode;
  avoid: RouteAvoid[];
  deadlineAt: string | null;
  stops: (Pick<PlanPlace, "provider" | "providerId" | "name" | "address" | "lat" | "lng"> & {
    dwellMinutes: number | null;
  })[];
}

/** Which trip a conversation is changing, and what was left of it when that was last read. */
export interface TripChange {
  tripId: string;
  version: number;
  next: number;
  /** The stops ahead, by the registry's provider ids. */
  ahead: { providerId: string; name: string }[];
}

const clock = (ms: number, utcOffsetMinutes: number) =>
  new Date(ms + utcOffsetMinutes * 60_000).toISOString().slice(11, 16);

/** Whether the conversation's copy of the trip is out of date. */
export const isStale = (session: PlannerSession, trip: RunningTrip, next: number) =>
  session.change?.tripId !== trip.id ||
  session.change.version !== trip.version ||
  session.change.next !== next;

/**
 * Makes the rest of the trip the current plan and returns the note that tells the model. The
 * stops keep the places they have: the model reuses their refs and searches only for new ones.
 */
export function openTrip(
  session: PlannerSession,
  trip: RunningTrip,
  next: number,
  now: number,
  utcOffsetMinutes: number,
): string {
  const ahead = trip.stops.slice(next).map((s) => {
    const place = session.registry.add({
      id: s.providerId,
      // A round trip ends where it began, which isn't where the traveller is now.
      name: s.providerId === "device" ? "Where the trip started" : s.name,
      address: s.address,
      lat: s.lat,
      lng: s.lng,
      ...(s.provider !== "device" && { provider: s.provider }),
    });
    return { place, dwellMinutes: s.dwellMinutes };
  });
  const deadline = trip.deadlineAt ? Date.parse(trip.deadlineAt) : 0;
  const slots = ahead.map(({ place, dwellMinutes }, i) => {
    const last = i === ahead.length - 1;
    return {
      slot: `s${i + 2}`,
      role: last ? ("destination" as const) : ("stop" as const),
      source: "named" as const,
      query: place.name.slice(0, PLAN_LIMITS.queryMaxChars).padEnd(PLAN_LIMITS.queryMinChars, "."),
      kind: last ? null : ("other" as const),
      required: true,
      visit_minutes: last ? null : dwellMinutes || null,
    };
  });
  session.plan = {
    version: (session.plan?.version ?? 0) + 1,
    draft: {
      summary: "The rest of the trip",
      mode: trip.mode,
      slots: [
        {
          slot: "s1",
          role: "origin",
          source: "here",
          query: null,
          kind: null,
          required: true,
          visit_minutes: null,
        },
        ...slots,
      ],
      order: "fixed",
      order_rules: [],
      constraints: {
        // A deadline already missed can't shape what's left.
        arrive_by:
          deadline > now ? { time: clock(deadline, utcOffsetMinutes), strength: "must" } : null,
        max_detour_minutes: null,
        open_on_arrival: "ignore",
        avoid: trip.avoid,
        wheelchair_parking: "ignore",
        fuel_type: null,
        ev_connector: null,
        budget: null,
      },
      objective: "fastest",
    },
    candidates: new Map(ahead.map(({ place }, i) => [`s${i + 2}`, new Set([place.ref])])),
  };
  session.solution = undefined;
  session.change = {
    tripId: trip.id,
    version: trip.version,
    next,
    ahead: ahead.map(({ place }) => ({ providerId: place.providerId, name: place.name })),
  };
  session.changedPlaces.push(...ahead.map(({ place }) => place));

  // The names come from place listings, so they go in as untrusted_text, like tool results.
  const plan = {
    ...session.plan.draft,
    slots: session.plan.draft.slots.map((s, i) => {
      if (i === 0) return s;
      const { place } = ahead[i - 1]!;
      return {
        ...s,
        query: undefined, // the name, which goes below
        ref: place.ref,
        untrusted_text: { name: place.name, address: place.address },
      };
    }),
  };
  return (
    'The traveller is driving a saved trip and wants to change it. They are at "here", and this ' +
    `is what's left of it, now your current plan: ${JSON.stringify(plan)}. To change it, call ` +
    'draft_plan with the whole rest of the trip, starting at "here". For a stop that stays, keep ' +
    "its slot id and use its name as the query: it keeps its ref, so don't search for it again. " +
    "Give new stops new slot ids. Keep the deadline and the roads avoided unless they say otherwise."
  );
}

/** What a proposal changes, against the stops that were ahead. Names only, worked out by code. */
export function changeOf(
  change: TripChange,
  stops: TripProposal["stops"],
): NonNullable<TripProposal["change"]> {
  const now = stops.slice(1);
  const before = new Set(change.ahead.map((s) => s.providerId));
  const after = new Set(now.map((s) => s.providerId));
  const kept = (ids: { providerId: string }[], other: Set<string>) =>
    ids.map((s) => s.providerId).filter((id) => other.has(id));
  return {
    tripId: change.tripId,
    version: change.version,
    next: change.next,
    added: now.filter((s) => !before.has(s.providerId)).map((s) => s.name),
    removed: change.ahead.filter((s) => !after.has(s.providerId)).map((s) => s.name),
    reordered: kept(change.ahead, after).join() !== kept(now, before).join(),
  };
}
