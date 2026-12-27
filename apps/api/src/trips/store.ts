import {
  roundLatLng,
  RouteAvoid,
  TravelMode,
  ViaPoint,
  type SavedTrip,
  type SavedTripSummary,
  type TripStatus,
} from "@hariat/shared";
import { and, desc, eq, gt, sql } from "drizzle-orm";
import { z } from "zod";
import type { Db } from "../db/client";
import { idempotencyKeys, TRIP_RETENTION, tripRevisions, trips } from "../db/schema";

/** One user's saved trips, for the Trips tab. Postgres in the app; a fake in tests. */
export interface TripStore {
  list(): Promise<SavedTripSummary[]>;
  get(id: string): Promise<SavedTrip | null>;
  /** Start (active) or finish (completed) a trip. Null if there's no such trip. */
  setStatus(id: string, status: "active" | "completed"): Promise<SavedTrip | null>;
  /** True if a trip was deleted. */
  remove(id: string): Promise<boolean>;
  /** Deletes them all; how many there were. */
  clear(): Promise<number>;
}

export interface TripStoreOptions {
  /** Newest trips the list shows. */
  listLimit: number;
}

/**
 * The confirmed plan stored with each revision. Read defensively: it's JSON
 * written by an earlier version of the app, so a bad row is skipped, not thrown.
 */
const StoredPlan = z.object({
  mode: TravelMode,
  // Trips saved before avoiding roads existed have none.
  avoid: z.array(RouteAvoid).default([]),
  stops: z
    .array(
      z.object({
        providerId: z.string(),
        name: z.string(),
        address: z.string(),
        lat: z.number(),
        lng: z.number(),
        dwellMinutes: z.number().nullable(),
      }),
    )
    .min(2),
  route: z.object({
    distanceMeters: z.number(),
    durationSeconds: z.number(),
    // Set when an alternative route was chosen; trips saved before that have none.
    via: z.array(ViaPoint).default([]),
  }),
  dwellMinutes: z.number(),
  deadlineAt: z.string().nullable().default(null),
});
type StoredPlan = z.infer<typeof StoredPlan>;

function stopsOf(plan: StoredPlan): SavedTrip["stops"] {
  return plan.stops.map((s) => {
    const isDeviceLocation = s.providerId === "device";
    // Rounded again on the way out, for trips saved before the save path rounded it.
    const at = isDeviceLocation ? roundLatLng(s) : { lat: s.lat, lng: s.lng };
    return {
      name: s.name,
      address: s.address,
      ...at,
      dwellMinutes: s.dwellMinutes,
      isDeviceLocation,
    };
  });
}

/**
 * The store of one user. The owner is fixed here, so no call can forget it: another user's
 * trip id finds nothing.
 */
export function createDbTripStore(
  db: Db,
  owner: string,
  { listLimit }: TripStoreOptions,
): TripStore {
  /** The owner's trips, minus any past their date that the purge hasn't reached yet. */
  const kept = and(eq(trips.userId, owner), gt(trips.purgeAfter, sql`now()`));

  // The latest revision of each trip holds its plan.
  const query = () =>
    db
      .select({
        id: trips.id,
        title: trips.title,
        status: trips.status,
        createdAt: trips.createdAt,
        completedAt: trips.completedAt,
        purgeAfter: trips.purgeAfter,
        plan: tripRevisions.plan,
      })
      .from(trips)
      .innerJoin(
        tripRevisions,
        and(eq(tripRevisions.tripId, trips.id), eq(tripRevisions.version, trips.currentVersion)),
      )
      .where(kept)
      .$dynamic();

  type Row = Awaited<ReturnType<ReturnType<typeof query>["execute"]>>[number];

  function toTrip(row: Row): SavedTrip | null {
    const plan = StoredPlan.safeParse(row.plan);
    if (!plan.success) return null;
    return {
      id: row.id,
      title: row.title ?? "Trip",
      status: row.status as TripStatus,
      mode: plan.data.mode,
      avoid: plan.data.avoid,
      stops: stopsOf(plan.data),
      via: plan.data.route.via,
      planned: {
        distanceMeters: plan.data.route.distanceMeters,
        durationSeconds: plan.data.route.durationSeconds,
        dwellMinutes: plan.data.dwellMinutes,
      },
      deadlineAt: plan.data.deadlineAt,
      createdAt: row.createdAt.toISOString(),
      completedAt: row.completedAt?.toISOString() ?? null,
      keptUntil: row.purgeAfter.toISOString(),
    };
  }

  async function get(id: string): Promise<SavedTrip | null> {
    const [row] = await query().where(and(kept, eq(trips.id, id)));
    return row ? toTrip(row) : null;
  }

  return {
    async list() {
      const rows = await query().orderBy(desc(trips.createdAt)).limit(listLimit);
      return rows.flatMap((row) => {
        const trip = toTrip(row);
        if (!trip) return [];
        const { id, title, status, mode, stops, createdAt } = trip;
        return [{ id, title, status, mode, stopNames: stops.map((s) => s.name), createdAt }];
      });
    },

    get,

    async setStatus(id, status) {
      const updated = await db
        .update(trips)
        .set({
          status,
          completedAt: status === "completed" ? new Date() : null,
          // A trip in use is kept: its 90 days start again.
          purgeAfter: TRIP_RETENTION,
        })
        .where(and(kept, eq(trips.id, id)))
        .returning({ id: trips.id });
      return updated.length ? get(id) : null;
    },

    async remove(id) {
      return db.transaction(async (tx) => {
        // Stops and revisions go with it (ON DELETE CASCADE).
        const deleted = await tx
          .delete(trips)
          .where(and(eq(trips.userId, owner), eq(trips.id, id)))
          .returning({ id: trips.id });
        if (deleted.length === 0) return false;
        // The confirm that saved it kept its response for Idempotency-Key replays: the stops'
        // names and addresses. It goes too, or deleting a trip would leave its places behind.
        await tx
          .delete(idempotencyKeys)
          .where(
            and(
              eq(idempotencyKeys.userId, owner),
              sql`${idempotencyKeys.response} ->> 'tripId' = ${id}`,
            ),
          );
        return true;
      });
    },

    async clear() {
      return db.transaction(async (tx) => {
        const deleted = await tx
          .delete(trips)
          .where(eq(trips.userId, owner))
          .returning({ id: trips.id });
        await tx.delete(idempotencyKeys).where(eq(idempotencyKeys.userId, owner));
        return deleted.length;
      });
    },
  };
}
