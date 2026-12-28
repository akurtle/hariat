/**
 * DB integration tests: run against the real Postgres as the least-privilege app role.
 * Needs `pnpm db:setup`; run with `pnpm test:int`. Skipped when DATABASE_URL is unset.
 * Each test creates its own rows and the afterAll cleans up.
 */
import { randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { PreferenceSetting } from "@hariat/shared";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDbTraceSink } from "../src/chat/trace";
import { loadDotEnv } from "../src/config";
import { createDb, type Database } from "../src/db/client";
import {
  agentTraces,
  idempotencyKeys,
  preferences,
  tripRevisions,
  trips,
  tripStops,
  users,
} from "../src/db/schema";
import { IdempotencyReplay } from "../src/planner/service";
import {
  createDbConfirmationLookup,
  createDbPlannerTraceSink,
  createDbTripSaver,
  DEMO_USER_EMAIL,
} from "../src/planner/store";
import { createDbPreferenceStore } from "../src/preferences/store";
import { purgeExpired } from "../src/jobs/purge";
import { createDbTripStore } from "../src/trips/store";

loadDotEnv();
const url = process.env.DATABASE_URL;

describe.skipIf(!url)("database schema (as hariat_app)", () => {
  let database: Database;
  const createdUsers: string[] = [];
  const createdTraces: string[] = [];
  // Trips saved for the shared demo user: removed one by one, never via the user,
  // so running the tests doesn't wipe trips saved while trying the app.
  const createdTrips: string[] = [];
  const createdKeys: string[] = [];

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
    for (const key of createdKeys) {
      await database.db.delete(idempotencyKeys).where(eq(idempotencyKeys.key, key));
    }
    for (const id of createdTrips) await database.db.delete(trips).where(eq(trips.id, id));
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

  it("saves a confirmed planner proposal: trip, ordered stops and revision", async () => {
    const save = createDbTripSaver(database.db);
    // SYNTHETIC proposal, shaped like the planner's.
    const tripId = await save({
      id: randomUUID(),
      title: "Coffee, then the mall",
      mode: "drive",
      stops: [
        {
          ref: "here",
          providerId: "device",
          provider: "device",
          name: "Your location",
          address: "",
          lat: 47.56153,
          lng: -52.71264,
          dwellMinutes: null,
        },
        {
          ref: "p1",
          providerId: "N3",
          provider: "photon",
          name: "Jumping Bean",
          address: "Water Street",
          lat: 47.5658,
          lng: -52.7076,
          dwellMinutes: 15,
        },
        {
          ref: "p2",
          providerId: "W1",
          provider: "photon",
          name: "Avalon Mall",
          address: "Thorburn Road",
          lat: 47.5613,
          lng: -52.7539,
          dwellMinutes: null,
        },
      ],
      route: {
        distanceMeters: 4000,
        durationSeconds: 600,
        trafficAware: true,
        legs: [],
        path: [{ lat: 1, lng: 2 }],
        warnings: [],
      },
      dwellMinutes: 15,
      status: "pending",
      expiresAt: new Date().toISOString(),
      objective: "lowest_fuel",
      deadlineAt: "2026-12-22T20:30:00.000Z",
      avoid: ["tolls"],
      avoidChecks: [],
    });

    const [demo] = await database.db
      .select()
      .from(users)
      .where(eq(sql`lower(${users.email})`, DEMO_USER_EMAIL));
    createdTrips.push(tripId);
    const [trip] = await database.db.select().from(trips).where(eq(trips.id, tripId));
    // The origin is coarsened to ~100 m before it's stored.
    expect(trip).toMatchObject({
      userId: demo!.id,
      title: "Coffee, then the mall",
      originLat: 47.562,
      originLng: -52.713,
      objective: "lowest_fuel",
      deadlineAt: new Date("2026-12-22T20:30:00.000Z"),
    });

    const stops = await database.db
      .select()
      .from(tripStops)
      .where(eq(tripStops.tripId, tripId))
      .orderBy(tripStops.seq);
    expect(stops.map((s) => [s.seq, s.role, s.name, s.providerPlaceId, s.dwellMin])).toEqual([
      [0, "waypoint", "Jumping Bean", "N3", 15],
      [1, "destination", "Avalon Mall", "W1", null],
    ]);
    const [rev] = await database.db
      .select()
      .from(tripRevisions)
      .where(eq(tripRevisions.tripId, tripId));
    expect(rev!.version).toBe(1);
    const plan = rev!.plan as { route: { path?: unknown }; stops: { lat: number; lng: number }[] };
    expect(plan.route.path).toBeUndefined();
    // "Your location" is coarsened in the stored plan too; named places keep full precision.
    expect(plan.stops[0]).toMatchObject({ lat: 47.562, lng: -52.713 });
    expect(plan.stops[2]).toMatchObject({ lat: 47.5613, lng: -52.7539 });
    // The roads avoided are kept, so the saved trip is routed the same way later.
    expect(await createDbTripStore(database.db, { listLimit: 50 }).get(tripId)).toMatchObject({
      avoid: ["tolls"],
    });
  });

  it("claims an Idempotency-Key with the trip and replays it instead of saving twice", async () => {
    const save = createDbTripSaver(database.db);
    const lookup = createDbConfirmationLookup(database.db);
    const key = `int-${randomUUID()}`;
    createdKeys.push(key);
    // SYNTHETIC proposal: from the device to one named place.
    const proposal = {
      id: randomUUID(),
      title: `Test claim ${randomUUID()}`,
      mode: "drive" as const,
      stops: [
        {
          ref: "here",
          providerId: "device",
          provider: "device" as const,
          name: "Your location",
          address: "",
          lat: 47.56153,
          lng: -52.71264,
          dwellMinutes: null,
        },
        {
          ref: "p1",
          providerId: "W1",
          provider: "photon" as const,
          name: "Avalon Mall",
          address: "Thorburn Road",
          lat: 47.5613,
          lng: -52.7539,
          dwellMinutes: null,
        },
      ],
      route: {
        distanceMeters: 4000,
        durationSeconds: 600,
        trafficAware: true,
        legs: [],
        path: [{ lat: 1, lng: 2 }],
        warnings: [],
      },
      dwellMinutes: 15,
      status: "pending" as const,
      expiresAt: new Date().toISOString(),
      avoid: [],
      avoidChecks: [],
      objective: "fastest" as const,
      deadlineAt: null,
    };
    expect(await lookup(key)).toBeUndefined();

    const tripId = await save(proposal, { key, requestHash: "hash-a" });
    createdTrips.push(tripId);

    const recorded = await lookup(key);
    expect(recorded?.requestHash).toBe("hash-a");
    expect(recorded?.response.tripId).toBe(tripId);
    expect(recorded?.response.proposal.status).toBe("confirmed");
    // The recorded copy keeps no route line and only the coarse device position.
    expect(recorded?.response.proposal.route.path).toEqual([]);
    expect(recorded?.response.proposal.stops[0]).toMatchObject({ lat: 47.562, lng: -52.713 });

    // The same key again: nothing new is saved, the first answer comes back.
    const again = await save(proposal, { key, requestHash: "hash-a" }).catch((e: unknown) => e);
    expect(again).toBeInstanceOf(IdempotencyReplay);
    expect((again as IdempotencyReplay).recorded.response.tripId).toBe(tripId);
    const titled = await database.db.select().from(trips).where(eq(trips.title, proposal.title));
    expect(titled).toHaveLength(1);

    // Deleting the trip deletes the recorded response too: it holds the stops' names.
    expect(await createDbTripStore(database.db, { listLimit: 50 }).remove(tripId)).toBe(true);
    expect(await lookup(key)).toBeUndefined();
  });

  it("reads saved trips back, starts and finishes one, and deletes it with its stops", async () => {
    const save = createDbTripSaver(database.db);
    const store = createDbTripStore(database.db, { listLimit: 50 });
    // SYNTHETIC proposal: walk from a named place to another.
    const tripId = await save({
      id: randomUUID(),
      title: `Test walk ${randomUUID()}`,
      mode: "walk",
      stops: [
        {
          ref: "p1",
          providerId: "W1",
          provider: "photon",
          name: "Avalon Mall",
          address: "Thorburn Road",
          lat: 47.5613,
          lng: -52.7539,
          dwellMinutes: null,
        },
        {
          ref: "p2",
          providerId: "R4",
          provider: "photon",
          name: "Signal Hill",
          address: "St. John's",
          lat: 47.5701,
          lng: -52.6819,
          dwellMinutes: null,
        },
      ],
      route: {
        distanceMeters: 6000,
        durationSeconds: 4500,
        trafficAware: false,
        legs: [],
        path: [],
        warnings: [],
      },
      dwellMinutes: 0,
      status: "pending",
      expiresAt: new Date().toISOString(),
      avoid: [],
      avoidChecks: [],
      objective: "fastest" as const,
      deadlineAt: null,
    });
    createdTrips.push(tripId);

    const listed = (await store.list()).find((t) => t.id === tripId);
    expect(listed).toMatchObject({
      status: "planned",
      mode: "walk",
      stopNames: ["Avalon Mall", "Signal Hill"],
    });

    const trip = await store.get(tripId);
    // A named origin comes back exact (from the stored plan), not the trip row's ~100 m copy.
    expect(trip!.stops[0]).toMatchObject({ lat: 47.5613, lng: -52.7539, isDeviceLocation: false });
    expect(trip!.planned).toEqual({ distanceMeters: 6000, durationSeconds: 4500, dwellMinutes: 0 });
    // A trip saved before avoiding roads existed has no avoid in its plan: it reads as none.
    await database.db
      .update(tripRevisions)
      .set({ plan: sql`${tripRevisions.plan} - 'avoid'` })
      .where(eq(tripRevisions.tripId, tripId));
    expect((await store.get(tripId))!.avoid).toEqual([]);

    // A trip past its date is gone for the user even before the purge runs.
    const expire = (date: Date) =>
      database.db.update(trips).set({ purgeAfter: date }).where(eq(trips.id, tripId));
    await expire(new Date(Date.now() - 1_000));
    expect(await store.get(tripId)).toBeNull();
    expect((await store.list()).some((t) => t.id === tripId)).toBe(false);
    expect(await store.setStatus(tripId, "active")).toBeNull();
    // Using it a day before the end starts its 90 days again.
    await expire(new Date(Date.now() + 86_400_000));

    const started = await store.setStatus(tripId, "active");
    expect(started!.status).toBe("active");
    expect(Date.parse(started!.keptUntil) - Date.now()).toBeGreaterThan(89 * 86_400_000);
    const done = await store.setStatus(tripId, "completed");
    expect(done).toMatchObject({ status: "completed", completedAt: expect.any(String) });

    expect(await store.remove(tripId)).toBe(true);
    expect(await store.get(tripId)).toBeNull();
    expect(await store.remove(tripId)).toBe(false);
    const left = await database.db.select().from(tripStops).where(eq(tripStops.tripId, tripId));
    expect(left).toHaveLength(0);
    expect(await store.get(randomUUID())).toBeNull();
  });

  it("purges what is past its date and nothing else", async () => {
    const userId = await newUser();
    const now = new Date();
    const daysAgo = (n: number) => new Date(now.getTime() - n * 86_400_000);
    const [due, kept] = await database.db
      .insert(trips)
      .values([
        { userId, title: "due", purgeAfter: daysAgo(1) },
        { userId, title: "kept" },
      ])
      .returning({ id: trips.id });
    const [oldTrace, newTrace] = [randomUUID(), randomUUID()];
    createdTraces.push(oldTrace, newTrace);
    await database.db.insert(agentTraces).values([
      { traceId: oldTrace, step: 0, kind: "chat", outcome: "ok", createdAt: daysAgo(15) },
      { traceId: newTrace, step: 0, kind: "chat", outcome: "ok", createdAt: daysAgo(13) },
    ]);
    const claim = (key: string, tripId: string, createdAt: Date) => ({
      userId,
      key,
      endpoint: "confirm",
      requestHash: "h",
      response: { tripId },
      createdAt,
    });
    await database.db.insert(idempotencyKeys).values([
      // Recent, but its trip is due: it goes with the trip.
      claim("key-of-due-trip", due!.id, now),
      claim("key-old-claim", kept!.id, daysAgo(3)),
      claim("key-recent", kept!.id, daysAgo(1)),
    ]);

    // Batches of one, so the loop that empties a big table runs too.
    const counts = await purgeExpired(
      database.db,
      { traceDays: 14, idempotencyDays: 2, batchSize: 1 },
      now,
    );
    expect(counts.trips).toBeGreaterThanOrEqual(1);

    const left = await database.db.select().from(trips).where(eq(trips.userId, userId));
    expect(left.map((t) => t.title)).toEqual(["kept"]);
    const keys = await database.db
      .select()
      .from(idempotencyKeys)
      .where(eq(idempotencyKeys.userId, userId));
    expect(keys.map((k) => k.key)).toEqual(["key-recent"]);
    const traceLeft = async (id: string) =>
      (await database.db.select().from(agentTraces).where(eq(agentTraces.traceId, id))).length;
    expect(await traceLeft(oldTrace)).toBe(0);
    expect(await traceLeft(newTrace)).toBe(1);
  });

  it("writes one redacted trace row per planner step", async () => {
    const traceId = randomUUID();
    createdTraces.push(traceId);
    await createDbPlannerTraceSink(database.db)({
      traceId,
      sessionId: randomUUID(),
      outcome: "proposal",
      promptVersion: "planner-v1",
      steps: [
        {
          kind: "model",
          ok: true,
          detail: "tool_use",
          latencyMs: 900,
          tokensIn: 1200,
          tokensOut: 80,
          model: "claude-opus-5-5",
        },
        {
          kind: "tool",
          name: "geocode_place",
          ok: false,
          detail: "upstream after 2 attempts",
          latencyMs: 40,
          attempts: 2,
          errorCode: "upstream",
        },
      ],
    });
    const rows = await database.db
      .select()
      .from(agentTraces)
      .where(eq(agentTraces.traceId, traceId))
      .orderBy(agentTraces.step);
    expect(rows.map((r) => [r.step, r.kind, r.toolName, r.outcome, r.errorCode])).toEqual([
      [0, "planner_model", null, "ok", null],
      [1, "planner_tool", "geocode_place", "error", "upstream"],
    ]);
  });

  it("saves, replaces and deletes the demo user's preferences, restoring any already set", async () => {
    const store = createDbPreferenceStore(database.db);
    // The demo user may hold preferences set while trying the app: put them back after.
    const before = await store.list();
    try {
      await store.set({ key: "fuel_type", value: "lpg" });
      await store.set({ key: "fuel_type", value: "premium" });
      await store.set({ key: "avoid_tolls", value: true });
      const saved = await store.list();
      expect(saved.filter((p) => p.key === "fuel_type")).toEqual([
        expect.objectContaining({ key: "fuel_type", value: "premium" }),
      ]);
      expect(saved.map((p) => p.key)).toContain("avoid_tolls");

      expect(await store.remove("fuel_type")).toBe(true);
      expect(await store.remove("fuel_type")).toBe(false);
      expect((await store.list()).some((p) => p.key === "fuel_type")).toBe(false);

      expect(await store.clear()).toBeGreaterThanOrEqual(1);
      expect(await store.list()).toEqual([]);
    } finally {
      await store.clear();
      for (const p of before)
        await store.set(PreferenceSetting.parse({ key: p.key, value: p.value }));
    }
  });
});
