import {
  roundLatLng,
  type ConfirmResponse,
  type PlanStop,
  type TripProposal,
} from "@hariat/shared";
import { and, eq, gt, sql } from "drizzle-orm";
import type { Db } from "../db/client";
import { agentTraces, idempotencyKeys, trips, tripRevisions, tripStops } from "../db/schema";
import { parseStoredPlan } from "../trips/store";
import {
  IdempotencyReplay,
  type ConfirmationLookup,
  type PlannerTraceSink,
  type TripSaver,
  TripMovedOn,
} from "./service";
import type { RunningTrip } from "./change";

/** "Your location" is never stored exactly: ~100 m, wherever it appears in the trip. */
const coarseIfDevice = (s: PlanStop): PlanStop =>
  s.providerId === "device" ? { ...s, ...roundLatLng(s) } : s;

const CONFIRM_ENDPOINT = "POST /api/plan/proposals/:id/confirm";

/**
 * The response kept for an Idempotency-Key replay: the confirmed proposal without its drawn
 * path (large, and it starts at the device's exact position) and with "Your location"
 * coarsened, like the trip itself.
 */
function recordedResponse(tripId: string, proposal: TripProposal): ConfirmResponse {
  return {
    tripId,
    proposal: {
      ...proposal,
      status: "confirmed",
      stops: proposal.stops.map(coarseIfDevice),
      route: { ...proposal.route, path: [] },
    },
  };
}

type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];

/** Stop 0 is the origin (stored on the trip); the rest are waypoints and the destination. */
const stopRows = (tripId: string, stops: PlanStop[]) =>
  stops.slice(1).map((s, i, rest) => ({
    tripId,
    seq: i,
    role: i === rest.length - 1 ? "destination" : "waypoint",
    provider: s.provider,
    providerPlaceId: s.providerId,
    name: s.name,
    address: s.address || null,
    lat: s.lat,
    lng: s.lng,
    dwellMin: s.dwellMinutes,
  }));

/** The trip as it is now, with its plan, locked if a change is about to be written. */
async function latest(db: Db | Tx, owner: string, tripId: string, lock = false) {
  const query = db
    .select({
      title: trips.title,
      status: trips.status,
      version: trips.currentVersion,
      plan: tripRevisions.plan,
    })
    .from(trips)
    .innerJoin(
      tripRevisions,
      and(eq(tripRevisions.tripId, trips.id), eq(tripRevisions.version, trips.currentVersion)),
    )
    .where(and(eq(trips.userId, owner), eq(trips.id, tripId), gt(trips.purgeAfter, sql`now()`)))
    .$dynamic();
  const [row] = await (lock ? query.for("update", { of: trips }) : query);
  if (!row || row.status !== "active") return null;
  const plan = parseStoredPlan(row.plan);
  return plan && { ...row, plan, stored: row.plan as StoredTrip };
}
/** What a saved plan is, beyond what's checked when it's read. */
type StoredTrip = Omit<TripProposal, "alternatives">;

/** For the planner: this user's trip, if it's under way. */
export function createDbRunningTrips(db: Db) {
  return async (owner: string, tripId: string): Promise<RunningTrip | null> => {
    const trip = await latest(db, owner, tripId);
    if (!trip) return null;
    const { mode, avoid, deadlineAt } = trip.plan;
    return {
      id: tripId,
      title: trip.title ?? "Trip",
      version: trip.version,
      mode,
      avoid,
      deadlineAt,
      stops: trip.plan.stops.map((s, i) => ({
        ...s,
        provider: trip.stored.stops[i]!.provider,
      })),
    };
  };
}

/**
 * Writes a change to a trip under way as its next revision: the stops already visited, then
 * the ones proposed. Where the traveller was when they asked isn't a stop, so it isn't kept.
 */
async function revise(
  tx: Tx,
  owner: string,
  proposal: TripProposal,
  change: NonNullable<TripProposal["change"]>,
): Promise<string> {
  const { tripId, next } = change;
  const trip = await latest(tx, owner, tripId, true);
  if (!trip || trip.version !== change.version) throw new TripMovedOn();
  const { stored } = trip;
  const stops = [...stored.stops.slice(0, next), ...proposal.stops.slice(1).map(coarseIfDevice)];
  // Driven already: the legs up to the last stop reached, as they were planned.
  const driven = (stored.route.legs ?? []).slice(0, next - 1);
  const add = (f: (l: { distanceMeters: number; durationSeconds: number }) => number) =>
    driven.reduce((n, l) => n + f(l), 0);
  const version = trip.version + 1;
  const plan: StoredTrip = {
    ...proposal,
    title: stored.title,
    stops,
    dwellMinutes: stops.reduce((n, s) => n + (s.dwellMinutes ?? 0), 0),
    route: {
      ...proposal.route,
      path: [],
      legs: [...driven, ...proposal.route.legs],
      distanceMeters: add((l) => l.distanceMeters) + proposal.route.distanceMeters,
      durationSeconds: add((l) => l.durationSeconds) + proposal.route.durationSeconds,
      via: [
        ...trip.plan.route.via.filter((v) => v.leg < next - 1),
        ...(proposal.route.via ?? []).map((v) => ({ ...v, leg: v.leg + next - 1 })),
      ],
    },
  };
  await tx
    .insert(tripRevisions)
    .values({ tripId, version, reason: "changed on the way by the traveller", plan });
  await tx.delete(tripStops).where(eq(tripStops.tripId, tripId));
  await tx.insert(tripStops).values(stopRows(tripId, stops));
  await tx
    .update(trips)
    .set({
      currentVersion: version,
      deadlineAt: proposal.deadlineAt ? new Date(proposal.deadlineAt) : null,
    })
    .where(eq(trips.id, tripId));
  return tripId;
}

/**
 * Saves a confirmed proposal: the trip, its stops in order, and the plan as revision 1.
 * With an Idempotency-Key, the key is claimed first in the same transaction: a concurrent
 * request with the same key waits on it, then finds it taken and replays the response.
 */
export function createDbTripSaver(db: Db): TripSaver {
  return async (owner, proposal, claim) => {
    const stops = proposal.stops.map(coarseIfDevice);
    const origin = stops[0]!;
    // The trip row keeps the origin at ~100 m (the schema's precision) for every trip.
    const coarse = roundLatLng(origin);

    return db.transaction(async (tx) => {
      if (claim) {
        const claimed = await tx
          .insert(idempotencyKeys)
          .values({
            userId: owner,
            key: claim.key,
            endpoint: CONFIRM_ENDPOINT,
            requestHash: claim.requestHash,
          })
          .onConflictDoNothing()
          .returning({ key: idempotencyKeys.key });
        if (claimed.length === 0) {
          const [row] = await tx
            .select({
              requestHash: idempotencyKeys.requestHash,
              response: idempotencyKeys.response,
            })
            .from(idempotencyKeys)
            .where(and(eq(idempotencyKeys.userId, owner), eq(idempotencyKeys.key, claim.key)));
          throw new IdempotencyReplay({
            requestHash: row!.requestHash,
            response: row!.response as ConfirmResponse,
          });
        }
      }

      const record = async (tripId: string) => {
        if (claim) {
          await tx
            .update(idempotencyKeys)
            .set({ response: recordedResponse(tripId, proposal), statusCode: 200 })
            .where(and(eq(idempotencyKeys.userId, owner), eq(idempotencyKeys.key, claim.key)));
        }
        return tripId;
      };
      if (proposal.change) return record(await revise(tx, owner, proposal, proposal.change));

      const [trip] = await tx
        .insert(trips)
        .values({
          userId: owner,
          title: proposal.title,
          originLabel: origin.name,
          originLat: coarse.lat,
          originLng: coarse.lng,
          objective: proposal.objective,
          deadlineAt: proposal.deadlineAt ? new Date(proposal.deadlineAt) : null,
        })
        .returning({ id: trips.id });
      const tripId = trip!.id;

      await tx.insert(tripStops).values(stopRows(tripId, stops));

      await tx.insert(tripRevisions).values({
        tripId,
        version: 1,
        reason: "confirmed planner proposal",
        // The plan as confirmed, minus the drawn path (large, and derivable again).
        plan: { ...proposal, stops, route: { ...proposal.route, path: undefined } },
      });
      return record(tripId);
    });
  };
}

/** Finds a confirmation recorded under one user's Idempotency-Key. */
export function createDbConfirmationLookup(db: Db): ConfirmationLookup {
  return async (owner, key) => {
    const [row] = await db
      .select({ requestHash: idempotencyKeys.requestHash, response: idempotencyKeys.response })
      .from(idempotencyKeys)
      .where(
        and(
          eq(idempotencyKeys.userId, owner),
          eq(idempotencyKeys.key, key),
          eq(idempotencyKeys.endpoint, CONFIRM_ENDPOINT),
        ),
      );
    // Rows are only ever committed with their response (same transaction as the trip).
    return row?.response
      ? { requestHash: row.requestHash, response: row.response as ConfirmResponse }
      : undefined;
  };
}

/** One agent_traces row per planner step. Redacted by construction: no text, no places. */
export function createDbPlannerTraceSink(db: Db): PlannerTraceSink {
  return async (t) => {
    if (t.steps.length === 0) return;
    await db.insert(agentTraces).values(
      t.steps.map((s, i) => ({
        traceId: t.traceId,
        sessionId: t.sessionId,
        step: i,
        kind: s.kind === "model" ? "planner_model" : "planner_tool",
        toolName: s.name ?? null,
        argsRedacted: {
          attempts: s.attempts ?? null,
          turnOutcome: t.outcome,
          ...(s.kind === "model" && {
            cacheReadTokens: s.cacheReadTokens ?? 0,
            cacheWriteTokens: s.cacheWriteTokens ?? 0,
          }),
          // The reply check, once per turn, on its last row: counts only.
          ...(i === t.steps.length - 1 && t.replyCheck && { replyCheck: t.replyCheck }),
        },
        outcome: s.ok ? "ok" : "error",
        errorCode: s.errorCode ?? (s.ok ? null : s.detail) ?? t.fallbackReason ?? null,
        latencyMs: s.latencyMs,
        tokensIn: s.tokensIn ?? null,
        tokensOut: s.tokensOut ?? null,
        model: s.model ?? null,
        promptVersion: t.promptVersion,
      })),
    );
  };
}
