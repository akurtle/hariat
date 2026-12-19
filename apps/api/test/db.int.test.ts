/**
 * DB integration tests: run against the real Postgres as the least-privilege app role.
 * Needs `pnpm db:setup`; run with `pnpm test:int`. Skipped when DATABASE_URL is unset.
 * Each test creates its own rows and the afterAll cleans up.
 */
import { randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDbTraceSink } from "../src/chat/trace";
import { loadDotEnv } from "../src/config";
import { createDb, type Database } from "../src/db/client";
import { agentTraces, preferences, trips, tripStops, users } from "../src/db/schema";

loadDotEnv();
const url = process.env.DATABASE_URL;

describe.skipIf(!url)("database schema (as hariat_app)", () => {
  let database: Database;
  const createdUsers: string[] = [];
  const createdTraces: string[] = [];

  async function newUser() {
    const [u] = await database.db
      .insert(users)
      .values({ email: `test+${randomUUID()}@example.com`, passwordHash: "x" })
      .returning({ id: users.id });
    createdUsers.push(u!.id);
    return u!.id;
  }

  /** Postgres error code of a rejected statement (drizzle wraps the pg error in `cause`). */
  async function pgErrorCode(p: Promise<unknown>): Promise<string | undefined> {
    try {
      await p;
      return undefined;
    } catch (err) {
      const e = err as { code?: string; cause?: { code?: string } };
      return e.cause?.code ?? e.code;
    }
  }

  beforeAll(() => {
    database = createDb({
      connectionString: url!,
      poolMax: 2,
      // Generous: CI runners and busy laptops can be slow to hand out the first connection.
      connectTimeoutMs: 10_000,
      idleTimeoutMs: 1_000,
      statementTimeoutMs: 5_000,
      applicationName: "hariat-api-test",
    });
  });

  afterAll(async () => {
    for (const id of createdUsers) await database.db.delete(users).where(eq(users.id, id));
    for (const id of createdTraces) {
      await database.db.delete(agentTraces).where(eq(agentTraces.traceId, id));
    }
    await database.close();
  });

  it("connects as the app role, not the owner", async () => {
    const r = await database.db.execute(sql`select current_user as u`);
    expect(r.rows[0]).toEqual({ u: "hariat_app" });
  });

  it("has all 13 tables", async () => {
    const r = await database.db.execute(
      sql`select table_name from information_schema.tables where table_schema = 'public' order by 1`,
    );
    expect(r.rows.map((row) => row.table_name)).toEqual([
      "agent_sessions",
      "agent_traces",
      "auth_sessions",
      "disruptions",
      "eval_events",
      "eval_runs",
      "idempotency_keys",
      "pending_actions",
      "preferences",
      "trip_revisions",
      "trip_stops",
      "trips",
      "users",
    ]);
  });

  it("app role can insert a trip with stops (step 1.5 check), with defaults applied", async () => {
    const userId = await newUser();
    const [trip] = await database.db
      .insert(trips)
      .values({ userId, title: "To Avalon Mall", originLat: 47.573, originLng: -52.733 })
      .returning();
    expect(trip!.status).toBe("planned");
    expect(trip!.objective).toBe("balanced");
    // Retention default: purge_after is ~90 days out.
    const days = (trip!.purgeAfter.getTime() - Date.now()) / 86_400_000;
    expect(days).toBeGreaterThan(89);
    expect(days).toBeLessThan(91);

    await database.db.insert(tripStops).values({
      tripId: trip!.id,
      seq: 0,
      role: "destination",
      provider: "fixture",
      providerPlaceId: "avalon-mall",
      name: "Avalon Mall",
      lat: 47.56153,
      lng: -52.75327,
    });
    const stops = await database.db.select().from(tripStops).where(eq(tripStops.tripId, trip!.id));
    expect(stops[0]!.lat).toBe(47.56153);
  });

  it("stores trip origins at ~100 m precision only (privacy)", async () => {
    const userId = await newUser();
    const [trip] = await database.db
      .insert(trips)
      .values({ userId, originLat: 47.5615349, originLng: -52.7125771 })
      .returning();
    expect(trip!.originLat).toBe(47.562);
    expect(trip!.originLng).toBe(-52.713);
  });

  it("CHECK constraints reject invalid enums and inferred preferences", async () => {
    const userId = await newUser();
    expect(
      await pgErrorCode(database.db.insert(trips).values({ userId, status: "teleporting" })),
    ).toBe("23514");
    expect(
      await pgErrorCode(
        database.db
          .insert(preferences)
          .values({ userId, key: "avoid_tolls", value: true, source: "inferred" }),
      ),
    ).toBe("23514");
  });

  it("emails are unique case-insensitively", async () => {
    const email = `Case+${randomUUID()}@Example.com`;
    const [u] = await database.db
      .insert(users)
      .values({ email, passwordHash: "x" })
      .returning({ id: users.id });
    createdUsers.push(u!.id);
    expect(
      await pgErrorCode(
        database.db.insert(users).values({ email: email.toLowerCase(), passwordHash: "x" }),
      ),
    ).toBe("23505");
  });

  it("deleting a user cascades to all their data", async () => {
    const userId = await newUser();
    const [trip] = await database.db.insert(trips).values({ userId }).returning();
    await database.db.insert(preferences).values({ userId, key: "avoid_tolls", value: true });

    await database.db.delete(users).where(eq(users.id, userId));

    expect(await database.db.select().from(trips).where(eq(trips.id, trip!.id))).toHaveLength(0);
    expect(
      await database.db.select().from(preferences).where(eq(preferences.userId, userId)),
    ).toHaveLength(0);
  });

  it("app role cannot change the schema or read migration history", async () => {
    expect(await pgErrorCode(database.db.execute(sql`create table _nope (id int)`))).toBe("42501");
    expect(
      await pgErrorCode(database.db.execute(sql`alter table trips add column _nope int`)),
    ).toBe("42501");
    expect(
      await pgErrorCode(database.db.execute(sql`select * from drizzle.__drizzle_migrations`)),
    ).toBe("42501");
  });

  it("stores a chat trace as counts and enums only", async () => {
    const traceId = randomUUID();
    createdTraces.push(traceId);
    await createDbTraceSink(database.db)({
      traceId,
      outcome: "ok",
      latencyMs: 812.4,
      source: "ai",
      searchCount: 2,
      resultCount: 7,
      failedSearches: 0,
      model: "claude-opus-5-5",
      tokensIn: 410,
      tokensOut: 96,
      promptVersion: "parse-v1",
    });

    const [row] = await database.db
      .select()
      .from(agentTraces)
      .where(eq(agentTraces.traceId, traceId));
    expect(row).toMatchObject({
      step: 0,
      kind: "chat",
      outcome: "ok",
      errorCode: null,
      latencyMs: 812,
      model: "claude-opus-5-5",
      tokensIn: 410,
      tokensOut: 96,
      userHash: null,
      argsRedacted: { source: "ai", searchCount: 2, resultCount: 7, failedSearches: 0 },
    });
  });
});
