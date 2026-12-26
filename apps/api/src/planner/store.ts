import {
  roundLatLng,
  type ConfirmResponse,
  type PlanStop,
  type TripProposal,
} from "@hariat/shared";
import { and, eq } from "drizzle-orm";
import type { Db } from "../db/client";
import { DEMO_USER_EMAIL, ensureDemoUserId, findDemoUserId } from "../db/demoUser";
import { agentTraces, idempotencyKeys, trips, tripRevisions, tripStops } from "../db/schema";
import {
  IdempotencyReplay,
  type ConfirmationLookup,
  type PlannerTraceSink,
  type TripSaver,
} from "./service";

export { DEMO_USER_EMAIL };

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

/**
 * Saves a confirmed proposal: the trip, its stops in order, and the plan as revision 1.
 * With an Idempotency-Key, the key is claimed first in the same transaction: a concurrent
 * request with the same key waits on it, then finds it taken and replays the response.
 */
export function createDbTripSaver(db: Db): TripSaver {
  let userId: Promise<string> | undefined;
  return async (proposal, claim) => {
    userId ??= ensureDemoUserId(db).catch((err: unknown) => {
      userId = undefined; // try again next time
      throw err;
    });
    const owner = await userId;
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

      await tx.insert(tripStops).values(
        // Stop 0 is the origin (stored on the trip); the rest are waypoints and the destination.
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
        })),
      );

      await tx.insert(tripRevisions).values({
        tripId,
        version: 1,
        reason: "confirmed planner proposal",
        // The plan as confirmed, minus the drawn path (large, and derivable again).
        plan: { ...proposal, stops, route: { ...proposal.route, path: undefined } },
      });
      if (claim) {
        await tx
          .update(idempotencyKeys)
          .set({ response: recordedResponse(tripId, proposal), statusCode: 200 })
          .where(and(eq(idempotencyKeys.userId, owner), eq(idempotencyKeys.key, claim.key)));
      }
      return tripId;
    });
  };
}

/** Finds a confirmation recorded under an Idempotency-Key (for the demo user). */
export function createDbConfirmationLookup(db: Db): ConfirmationLookup {
  return async (key) => {
    const owner = await findDemoUserId(db);
    if (!owner) return undefined;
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
