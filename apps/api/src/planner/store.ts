import { roundLatLng, type PlanStop } from "@hariat/shared";
import type { Db } from "../db/client";
import { DEMO_USER_EMAIL, ensureDemoUserId } from "../db/demoUser";
import { agentTraces, trips, tripRevisions, tripStops } from "../db/schema";
import type { PlannerTraceSink, TripSaver } from "./service";

export { DEMO_USER_EMAIL };

/** "Your location" is never stored exactly: ~100 m, wherever it appears in the trip. */
const coarseIfDevice = (s: PlanStop): PlanStop =>
  s.providerId === "device" ? { ...s, ...roundLatLng(s) } : s;

/** Saves a confirmed proposal: the trip, its stops in order, and the plan as revision 1. */
export function createDbTripSaver(db: Db): TripSaver {
  let userId: Promise<string> | undefined;
  return async (proposal) => {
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
      const [trip] = await tx
        .insert(trips)
        .values({
          userId: owner,
          title: proposal.title,
          originLabel: origin.name,
          originLat: coarse.lat,
          originLng: coarse.lng,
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
      return tripId;
    });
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
