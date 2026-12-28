import { and, eq, inArray, isNotNull, like, lt, sql } from "drizzle-orm";
import { GUEST_EMAIL_DOMAIN, GUEST_MS } from "../auth/service";
import type { Db } from "../db/client";
import {
  agentTraces,
  aiUsage,
  authSessions,
  disruptions,
  idempotencyKeys,
  trips,
  users,
} from "../db/schema";

/** How long each kind of row is kept. Trips carry their own date (`purge_after`). */
export interface RetentionOptions {
  /** Planner and chat traces: long enough to look into a problem or compare a week. */
  traceDays: number;
  /** Recorded confirmations: long enough for a retry, no longer. They hold place names. */
  idempotencyDays: number;
  /** Rows deleted per statement, so a first run on a big table can't hit the timeout. */
  batchSize?: number;
}

export interface PurgeResult {
  trips: number;
  traces: number;
  idempotencyKeys: number;
  /** Sign-ins past their date. They stopped working then; this only tidies up. */
  signIns: number;
  /** Guests whose day is over, with everything they saved. */
  guests: number;
}

const DAY_MS = 86_400_000;

/**
 * Deletes everything past its retention date. Safe to run twice, or from two servers at
 * once: each statement only deletes rows that are already due.
 */
export async function purgeExpired(
  db: Db,
  { traceDays, idempotencyDays, batchSize = 1_000 }: RetentionOptions,
  now: Date = new Date(),
): Promise<PurgeResult> {
  const before = (days: number) => new Date(now.getTime() - days * DAY_MS);

  /** Repeats a batched delete until a batch comes back short. */
  async function drain(deleteBatch: () => Promise<number>): Promise<number> {
    let total = 0;
    for (;;) {
      const n = await deleteBatch();
      total += n;
      if (n < batchSize) return total;
    }
  }

  const purgedTrips = await drain(() =>
    db.transaction(async (tx) => {
      // Stops and revisions go with the trip (ON DELETE CASCADE).
      const due = tx
        .select({ id: trips.id })
        .from(trips)
        .where(lt(trips.purgeAfter, now))
        .limit(batchSize);
      const gone = await tx.delete(trips).where(inArray(trips.id, due)).returning({
        id: trips.id,
        userId: trips.userId,
      });
      // So does the recorded confirmation, which copies the stops' names (DECISIONS 6).
      for (const t of gone) {
        await tx
          .delete(idempotencyKeys)
          .where(
            and(
              eq(idempotencyKeys.userId, t.userId),
              sql`${idempotencyKeys.response} ->> 'tripId' = ${t.id}`,
            ),
          );
      }
      return gone.length;
    }),
  );

  const traces = await drain(async () => {
    const due = db
      .select({ id: agentTraces.id })
      .from(agentTraces)
      .where(lt(agentTraces.createdAt, before(traceDays)))
      .limit(batchSize);
    const gone = await db
      .delete(agentTraces)
      .where(inArray(agentTraces.id, due))
      .returning({ id: agentTraces.id });
    return gone.length;
  });

  const keys = await db
    .delete(idempotencyKeys)
    .where(
      and(
        lt(idempotencyKeys.createdAt, before(idempotencyDays)),
        // Always true once committed; a claim still in its transaction isn't visible anyway.
        isNotNull(idempotencyKeys.response),
      ),
    )
    .returning({ key: idempotencyKeys.key });

  const signIns = await db
    .delete(authSessions)
    .where(lt(authSessions.expiresAt, now))
    .returning({ id: authSessions.id });

  // What they own goes too (ON DELETE CASCADE).
  const guests = await db
    .delete(users)
    .where(
      and(
        like(users.email, `%${GUEST_EMAIL_DOMAIN}`),
        lt(users.createdAt, new Date(now.getTime() - GUEST_MS)),
      ),
    )
    .returning({ id: users.id });

  // Only today's count matters; a day's margin costs nothing.
  await db.delete(aiUsage).where(lt(aiUsage.day, before(2).toISOString().slice(0, 10)));

  // Over, and a day more in case someone asks what that card was about.
  await db.delete(disruptions).where(lt(disruptions.activeTo, before(1)));

  return {
    trips: purgedTrips,
    traces,
    idempotencyKeys: keys.length,
    signIns: signIns.length,
    guests: guests.length,
  };
}

export interface PurgeSchedule {
  /** Milliseconds between runs; 0 turns the job off. */
  intervalMs: number;
  run: () => Promise<PurgeResult>;
  log?: (line: string) => void;
}

/**
 * Runs the purge at start-up, then on a timer. A failure is logged and the next run tries
 * again: the API doesn't depend on it. Returns a function that stops it.
 */
export function schedulePurge({ intervalMs, run, log = console.log }: PurgeSchedule): () => void {
  if (intervalMs <= 0) return () => {};
  let running = false;
  const tick = async () => {
    if (running) return; // a slow run is still going
    running = true;
    try {
      const counts = Object.entries(await run()).filter(([, n]) => n > 0);
      if (counts.length) log(`purge: deleted ${counts.map(([k, n]) => `${n} ${k}`).join(", ")}`);
    } catch (err) {
      log(`purge failed (${(err as Error).name}); it will try again`);
    } finally {
      running = false;
    }
  };
  void tick();
  const timer = setInterval(() => void tick(), intervalMs);
  timer.unref();
  return () => clearInterval(timer);
}
