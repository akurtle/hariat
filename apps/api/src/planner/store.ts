import { roundLatLng } from "@hariat/shared";
import { eq, sql } from "drizzle-orm";
import type { Db } from "../db/client";
import { agentTraces, trips, tripRevisions, tripStops, users } from "../db/schema";
import type { PlannerTraceSink, TripSaver } from "./service";

/**
 * Until sign-in exists, confirmed trips belong to one demo user (see DECISIONS.md,
 * "Saved trips belong to a demo user for now"). Its password hash can never match.
 */
export const DEMO_USER_EMAIL = "demo@hariat.local";

async function demoUserId(db: Db): Promise<string> {
  await db
    .insert(users)
    .values({ email: DEMO_USER_EMAIL, passwordHash: "!", displayName: "Demo traveller" })
    .onConflictDoNothing();
  const [row] = await db
    .select({ id: users.id })
    .from(users)
    .where(eq(sql`lower(${users.email})`, DEMO_USER_EMAIL));
  if (!row) throw new Error("demo user missing");
  return row.id;
}

/** Saves a confirmed proposal: the trip, its stops in order, and the plan as revision 1. */
export function createDbTripSaver(db: Db): TripSaver {
  let userId: Promise<string> | undefined;
  return async (proposal) => {
    userId ??= demoUserId(db).catch((err: unknown) => {
      userId = undefined; // try again next time
      throw err;
    });
    const owner = await userId;
    const origin = proposal.stops[0]!;
    // The origin is kept at ~100 m (the schema's precision), even when it's "Your location".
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
        proposal.stops.slice(1).map((s, i, rest) => ({
          tripId,
          seq: i,
          role: i === rest.length - 1 ? "destination" : "waypoint",
          provider: s.providerId === "device" ? "device" : "photon",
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
        plan: { ...proposal, route: { ...proposal.route, path: undefined } },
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
        argsRedacted: { attempts: s.attempts ?? null, turnOutcome: t.outcome },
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
