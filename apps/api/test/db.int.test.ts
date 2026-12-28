/**
 * DB integration tests: run against the real Postgres as the least-privilege app role.
 * Needs `pnpm db:setup`; run with `pnpm test:int`. Skipped when DATABASE_URL is unset.
 * Each test creates its own rows and the afterAll cleans up.
 */
import { randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDbUsageStore } from "../src/ai/budget";
import { createAuth } from "../src/auth/service";
import { createDbAuthStore } from "../src/auth/store";
import { createDbTraceSink } from "../src/chat/trace";
import { loadDotEnv } from "../src/config";
import { createDb, type Database } from "../src/db/client";
import { DEMO_USER_EMAIL, ensureDemoUserId } from "../src/db/demoUser";
import {
  agentTraces,
  authSessions,
  disruptions,
  evalRuns,
  idempotencyKeys,
  preferences,
  tripRevisions,
  trips,
  tripStops,
  users,
} from "../src/db/schema";
import { IdempotencyReplay, TripMovedOn } from "../src/planner/service";
import {
  createDbConfirmationLookup,
  createDbPlannerTraceSink,
  createDbRunningTrips,
  createDbTripSaver,
} from "../src/planner/store";
import { createDbPlaceNoteStore } from "../src/notes/store";
import { createDbPreferenceStore } from "../src/preferences/store";
import { createDbInspectStore } from "../src/inspect/store";
import type { CaseResult } from "../eval/harness";
import type { EvalRun } from "../eval/report";
import { saveEvalRun } from "../eval/save";
import { createDbDisruptionStore } from "../src/disruptions/store";
import { purgeExpired } from "../src/jobs/purge";
import { createDbTripStore } from "../src/trips/store";

loadDotEnv();
const url = process.env.DATABASE_URL;

describe.skipIf(!url)("database schema (as hariat_app)", () => {
  let database: Database;
  const createdUsers: string[] = [];
  const createdTraces: string[] = [];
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

  it("has all 15 tables", async () => {
    const r = await database.db.execute(
      sql`select table_name from information_schema.tables where table_schema = 'public' order by 1`,
    );
    expect(r.rows.map((row) => row.table_name)).toEqual([
      "agent_sessions",
      "agent_traces",
      "ai_usage",
      "auth_sessions",
      "disruptions",
      "eval_events",
      "eval_runs",
      "idempotency_keys",
      "pending_actions",
      "place_notes",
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
    const userId = await newUser();
    const save = createDbTripSaver(database.db);
    // SYNTHETIC proposal, shaped like the planner's.
    const tripId = await save(userId, {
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

    createdTrips.push(tripId);
    const [trip] = await database.db.select().from(trips).where(eq(trips.id, tripId));
    // The origin is coarsened to ~100 m before it's stored.
    expect(trip).toMatchObject({
      userId,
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
    expect(
      await createDbTripStore(database.db, userId, { listLimit: 50 }).get(tripId),
    ).toMatchObject({
      avoid: ["tolls"],
    });
  });

  it("claims an Idempotency-Key with the trip and replays it instead of saving twice", async () => {
    const userId = await newUser();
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
    expect(await lookup(userId, key)).toBeUndefined();

    const tripId = await save(userId, proposal, { key, requestHash: "hash-a" });
    createdTrips.push(tripId);

    const recorded = await lookup(userId, key);
    expect(recorded?.requestHash).toBe("hash-a");
    expect(recorded?.response.tripId).toBe(tripId);
    expect(recorded?.response.proposal.status).toBe("confirmed");
    // The recorded copy keeps no route line and only the coarse device position.
    expect(recorded?.response.proposal.route.path).toEqual([]);
    expect(recorded?.response.proposal.stops[0]).toMatchObject({ lat: 47.562, lng: -52.713 });

    // The same key again: nothing new is saved, the first answer comes back.
    const again = await save(userId, proposal, { key, requestHash: "hash-a" }).catch(
      (e: unknown) => e,
    );
    expect(again).toBeInstanceOf(IdempotencyReplay);
    expect((again as IdempotencyReplay).recorded.response.tripId).toBe(tripId);
    const titled = await database.db.select().from(trips).where(eq(trips.title, proposal.title));
    expect(titled).toHaveLength(1);

    // Deleting the trip deletes the recorded response too: it holds the stops' names.
    expect(await createDbTripStore(database.db, userId, { listLimit: 50 }).remove(tripId)).toBe(
      true,
    );
    expect(await lookup(userId, key)).toBeUndefined();
  });

  it("reads saved trips back, starts and finishes one, and deletes it with its stops", async () => {
    const userId = await newUser();
    const save = createDbTripSaver(database.db);
    const store = createDbTripStore(database.db, userId, { listLimit: 50 });
    // SYNTHETIC proposal: walk from a named place to another.
    const tripId = await save(userId, {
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

  it("reroutes a running trip as its next revision, once", async () => {
    const userId = await newUser();
    const save = createDbTripSaver(database.db);
    const store = createDbTripStore(database.db, userId, { listLimit: 50 });
    // SYNTHETIC proposal: three places in a row.
    const place = (id: string, lng: number) => ({
      ref: id,
      providerId: id,
      provider: "photon" as const,
      name: id,
      address: "",
      lat: 47.56,
      lng,
      dwellMinutes: null,
    });
    const tripId = await save(userId, {
      id: randomUUID(),
      title: `Test reroute ${randomUUID()}`,
      mode: "drive",
      stops: [place("A", -52.74), place("B", -52.72), place("C", -52.7)],
      route: {
        distanceMeters: 3000,
        durationSeconds: 600,
        trafficAware: true,
        legs: [],
        path: [],
        warnings: [],
        via: [
          { leg: 0, lat: 47.561, lng: -52.73 },
          { leg: 1, lat: 47.561, lng: -52.71 },
        ],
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
    // On the way from B to C.
    const change = {
      stopsAhead: [{ lat: 47.56, lng: -52.7 }],
      via: [{ leg: 0, lat: 47.565, lng: -52.71 }],
      extraSeconds: 120,
      extraMeters: 400,
      reason: "rerouted: SIMULATED closure",
    };
    expect(await store.reroute(tripId, change)).toBe("mismatch"); // not started
    await store.setStatus(tripId, "active");
    expect(
      await store.reroute(tripId, { ...change, stopsAhead: [{ lat: 47.5, lng: -52.7 }] }),
    ).toBe("mismatch");
    const other = createDbTripStore(database.db, await newUser(), { listLimit: 50 });
    expect(await other.reroute(tripId, change)).toBeNull();

    // Tapped twice at once.
    const [trip] = await Promise.all([
      store.reroute(tripId, change),
      store.reroute(tripId, change),
    ]);
    expect(trip).toMatchObject({
      status: "active",
      via: [
        { leg: 0, lat: 47.561, lng: -52.73 },
        { leg: 1, lat: 47.565, lng: -52.71 },
      ],
      planned: { durationSeconds: 720, distanceMeters: 3400 },
    });
    const revisions = await database.db
      .select({ version: tripRevisions.version, reason: tripRevisions.reason })
      .from(tripRevisions)
      .where(eq(tripRevisions.tripId, tripId))
      .orderBy(tripRevisions.version);
    expect(revisions).toEqual([
      { version: 1, reason: "confirmed planner proposal" },
      { version: 2, reason: "rerouted: SIMULATED closure" },
    ]);
  });

  it("changes a trip under way as its next revision, unless it has moved on", async () => {
    const userId = await newUser();
    const save = createDbTripSaver(database.db);
    const store = createDbTripStore(database.db, userId, { listLimit: 50 });
    const load = createDbRunningTrips(database.db);
    // SYNTHETIC proposals, shaped like the planner's.
    const place = (id: string, lng: number, dwellMinutes: number | null = null) => ({
      ref: id,
      providerId: id,
      provider: "photon" as const,
      name: id,
      address: "",
      lat: 47.56,
      lng,
      dwellMinutes,
    });
    const leg = { distanceMeters: 1000, durationSeconds: 100 };
    const proposal = {
      id: randomUUID(),
      title: `Test change ${randomUUID()}`,
      mode: "drive" as const,
      stops: [
        place("A", -52.74),
        place("B", -52.72, 10),
        place("C", -52.7, 15),
        place("D", -52.69),
      ],
      route: {
        distanceMeters: 3000,
        durationSeconds: 300,
        trafficAware: true,
        legs: [leg, leg, leg],
        path: [],
        warnings: [],
        via: [
          { leg: 0, lat: 47.561, lng: -52.73 },
          { leg: 2, lat: 47.561, lng: -52.695 },
        ],
      },
      dwellMinutes: 25,
      status: "pending" as const,
      expiresAt: new Date().toISOString(),
      avoid: [],
      avoidChecks: [],
      objective: "fastest" as const,
      deadlineAt: null,
    };
    const tripId = await save(userId, proposal);
    createdTrips.push(tripId);
    expect(await load(userId, tripId)).toBeNull(); // not started
    await store.setStatus(tripId, "active");
    expect(await load(await newUser(), tripId)).toBeNull();
    const running = await load(userId, tripId);
    expect(running).toMatchObject({ version: 1, title: proposal.title });
    expect(running!.stops.map((s) => s.providerId)).toEqual(["A", "B", "C", "D"]);

    // B reached: from there, skip C and add E.
    const { lat, lng } = { lat: 47.56, lng: -52.715 };
    const changed = {
      ...proposal,
      id: randomUUID(),
      title: "Changed",
      stops: [
        { ...place("device", lng), lat, provider: "device" as const, name: "Your location" },
        place("E", -52.705, 5),
        place("D", -52.69),
      ],
      route: {
        ...proposal.route,
        distanceMeters: 2500,
        durationSeconds: 250,
        legs: [leg, leg],
        via: [{ leg: 1, lat: 47.562, lng: -52.695 }],
      },
      dwellMinutes: 5,
      change: { tripId, version: 1, next: 2, added: ["E"], removed: ["C"], reordered: false },
    };
    expect(await save(userId, changed)).toBe(tripId);
    expect(await store.get(tripId)).toMatchObject({
      title: proposal.title,
      status: "active",
      stops: [{ name: "A" }, { name: "B" }, { name: "E" }, { name: "D" }],
      via: [
        { leg: 0, lat: 47.561 },
        { leg: 2, lat: 47.562 },
      ],
      planned: { distanceMeters: 3500, durationSeconds: 350, dwellMinutes: 15 },
    });
    const rows = await database.db
      .select({ name: tripStops.name, role: tripStops.role })
      .from(tripStops)
      .where(eq(tripStops.tripId, tripId))
      .orderBy(tripStops.seq);
    expect(rows).toEqual([
      { name: "B", role: "waypoint" },
      { name: "E", role: "waypoint" },
      { name: "D", role: "destination" },
    ]);
    // The same offer again: the trip is at revision 2 now.
    await expect(save(userId, changed)).rejects.toBeInstanceOf(TripMovedOn);
    await store.setStatus(tripId, "completed");
    await expect(
      save(userId, { ...changed, change: { ...changed.change, version: 2 } }),
    ).rejects.toBeInstanceOf(TripMovedOn);
  });

  it("reads the disruptions in force, skips a broken one, and clears only simulated ones", async () => {
    const store = createDbDisruptionStore(database.db);
    const geometry = {
      type: "LineString" as const,
      coordinates: [
        [-52.71, 47.56],
        [-52.7, 47.56],
      ] as [number, number][],
    };
    const id = await store.addSimulated({
      kind: "closure",
      severity: "high",
      geometry,
      minutes: 30,
    });
    const now = new Date();
    const hour = 3_600_000;
    const rows = await database.db
      .insert(disruptions)
      .values([
        { kind: "closure", source: "PROVIDER", geometry, activeTo: new Date(+now + hour) },
        { kind: "closure", source: "PROVIDER", geometry: { type: "Point" } },
        {
          kind: "closure",
          source: "PROVIDER",
          geometry,
          activeFrom: new Date(+now - 72 * hour),
          activeTo: new Date(+now - 48 * hour),
        },
      ])
      .returning({ id: disruptions.id });
    const [inForce, broken, over] = rows.map((r) => r.id);
    try {
      const found = await store.current(now);
      expect(found.find((d) => d.id === id)).toMatchObject({ source: "SIMULATED", geometry });
      const ids = found.map((d) => d.id);
      expect(ids).toContain(inForce);
      expect(ids).not.toContain(broken);
      expect(ids).not.toContain(over);

      await purgeExpired(database.db, { traceDays: 14, idempotencyDays: 2 }, now);
      expect(await store.clearSimulated()).toBeGreaterThanOrEqual(1);
      const left = (await database.db.select({ id: disruptions.id }).from(disruptions)).map(
        (r) => r.id,
      );
      expect(left).toContain(inForce);
      expect(left).not.toContain(over);
      expect(left).not.toContain(id);
    } finally {
      for (const r of rows) {
        await database.db.delete(disruptions).where(eq(disruptions.id, r.id));
      }
    }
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
    await database.db.insert(authSessions).values([
      { userId, tokenHash: `old-${randomUUID()}`, expiresAt: daysAgo(1) },
      { userId, tokenHash: `new-${randomUUID()}`, expiresAt: daysAgo(-1) },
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
    const signIns = await database.db
      .select()
      .from(authSessions)
      .where(eq(authSessions.userId, userId));
    expect(signIns.map((r) => r.tokenHash.slice(0, 4))).toEqual(["new-"]);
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

  it("reads a planner turn back from its trace, newest first", async () => {
    const traceId = randomUUID();
    createdTraces.push(traceId);
    await createDbPlannerTraceSink(database.db)({
      traceId,
      sessionId: randomUUID(),
      outcome: "proposal",
      promptVersion: "test",
      replyCheck: { numbers: 2, ungrounded: 0, replaced: false },
      steps: [
        { kind: "model", ok: true, detail: "tool_use", latencyMs: 900, tokensIn: 50, model: "m" },
        {
          kind: "tool",
          name: "geocode_place",
          ok: false,
          detail: "upstream",
          errorCode: "upstream",
          latencyMs: 100,
          attempts: 2,
        },
      ],
    });
    const store = createDbInspectStore(database.db);
    const list = await store.traces();
    expect(list.map((t) => t.at)).toEqual(
      list
        .map((t) => t.at)
        .sort()
        .reverse(),
    );
    expect(list.find((t) => t.traceId === traceId)).toMatchObject({
      outcome: "proposal",
      steps: 2,
      failedSteps: 1,
      callMs: 1_000,
      tokensIn: 50,
      model: "m",
    });
    const trace = await store.trace(traceId);
    expect(trace?.replyCheck).toEqual({ numbers: 2, ungrounded: 0, replaced: false });
    expect(trace?.calls.map((c) => [c.name, c.ok, c.errorCode, c.attempts])).toEqual([
      ["model", true, null, null],
      ["geocode_place", false, "upstream", 2],
    ]);
    expect(await store.trace(randomUUID())).toBeNull();
  });

  it("saves an eval run once, and reads its failures first", async () => {
    // SYNTHETIC run.
    const check = (pass: boolean) => ({ label: "Ends well", kind: "outcome" as const, pass });
    const evalCase = (id: string, pass: boolean): CaseResult => ({
      id,
      title: `Case ${id}`,
      capability: "A",
      mode: "replay",
      expected: "A trip",
      expectOutcome: ["proposal"],
      asked: false,
      actual: "proposal",
      finalOutcome: "proposal",
      pass,
      checks: [check(pass)],
      turns: [],
    });
    const run: EvalRun = {
      mode: "replay",
      model: `test-${randomUUID()}`,
      promptVersion: "test",
      gitSha: "abc1234+",
      startedAt: new Date().toISOString(),
      durationMs: 5,
      options: {},
      cases: [evalCase("A10", true), evalCase("A2", true), evalCase("B1", false)],
    };
    const id = await saveEvalRun(database.db, run);
    try {
      expect(await saveEvalRun(database.db, run)).toBeNull();
      const store = createDbInspectStore(database.db);
      const saved = await store.evalRun(id!);
      expect(saved).toMatchObject({ cases: 3, passed: 2, gitSha: "abc1234+" });
      expect(saved?.results.map((r) => r.caseId)).toEqual(["B1", "A2", "A10"]);
      expect(saved?.results[0]).toMatchObject({ passed: false, title: "Case B1", slowestMs: 0 });
      expect((await store.evalRuns()).map((r) => r.id)).toContain(id);
    } finally {
      await database.db.delete(evalRuns).where(eq(evalRuns.id, id!));
    }
  });

  it("saves, replaces and deletes a user's preferences, and only theirs", async () => {
    const store = createDbPreferenceStore(database.db, await newUser());
    const other = createDbPreferenceStore(database.db, await newUser());
    await other.set({ key: "fuel_type", value: "diesel" });
    await store.set({ key: "fuel_type", value: "lpg" });
    await store.set({ key: "fuel_type", value: "premium" });
    await store.set({ key: "avoid_tolls", value: true });
    expect(await store.list()).toEqual([
      expect.objectContaining({ key: "avoid_tolls", value: true }),
      expect.objectContaining({ key: "fuel_type", value: "premium" }),
    ]);

    // Using one records when, and only on that one; a new value hasn't been used yet.
    await store.used(["fuel_type"]);
    expect((await store.list()).map((p) => typeof p.lastUsedAt)).toEqual(["object", "string"]);
    expect((await other.list())[0]!.lastUsedAt).toBeNull();
    await store.set({ key: "fuel_type", value: "premium" });
    expect((await store.list())[1]!.lastUsedAt).toBeNull();

    expect(await store.remove("fuel_type")).toBe(true);
    expect(await store.remove("fuel_type")).toBe(false);
    expect(await store.clear()).toBe(1);
    expect(await store.list()).toEqual([]);
    expect(await other.list()).toHaveLength(1);
  });

  it("keeps a user's notes about places, one per place, and only theirs", async () => {
    const [ada, grace] = [await newUser(), await newUser()];
    const mine = createDbPlaceNoteStore(database.db, ada);
    const theirs = createDbPlaceNoteStore(database.db, grace);

    await mine.set("cafe-1", { placeName: "Test Café", text: "Quiet" });
    await mine.set("cafe-1", { placeName: "Test Café", text: "Loud now" });
    await theirs.set("cafe-1", { placeName: "Test Café", text: "Grace's" });
    expect(await mine.list()).toMatchObject([
      { placeId: "cafe-1", text: "Loud now", stale: false },
    ]);
    expect(await mine.about(["cafe-1", "cafe-2"])).toHaveLength(1);
    expect(await mine.about(["cafe-2"])).toEqual([]);
    expect(await mine.about([])).toEqual([]);

    await database.db.execute(
      sql`update place_notes set updated_at = now() - interval '400 days' where user_id = ${ada}`,
    );
    expect((await mine.list())[0]!.stale).toBe(true);

    expect(await mine.remove("cafe-1")).toBe(true);
    expect(await mine.remove("cafe-1")).toBe(false);
    expect(await theirs.list()).toHaveLength(1);

    await database.db.execute(
      sql`insert into place_notes (user_id, place_id, place_name, text)
          select ${ada}, 'p' || n, 'Place', 'x' from generate_series(1, 200) n`,
    );
    expect(await mine.set("one-more", { placeName: "Place", text: "x" })).toBe("full");
    expect(await mine.set("p1", { placeName: "Place", text: "y" })).toMatchObject({ text: "y" });
    expect(await mine.clear()).toBe(200);
    expect(await theirs.clear()).toBe(1);
  });

  it("keeps one user's trips out of another's reach", async () => {
    const [owner, stranger] = [await newUser(), await newUser()];
    const place = (ref: string, name: string) => ({
      ref,
      providerId: ref,
      provider: "photon" as const,
      name,
      address: "",
      lat: 47.56,
      lng: -52.71,
      dwellMinutes: null,
    });
    const key = `int-${randomUUID()}`;
    const save = createDbTripSaver(database.db);
    // SYNTHETIC proposal.
    const proposal = {
      id: randomUUID(),
      title: "Private",
      mode: "walk" as const,
      stops: [place("p1", "A"), place("p2", "B")],
      route: {
        distanceMeters: 1,
        durationSeconds: 1,
        trafficAware: false,
        legs: [],
        path: [],
        warnings: [],
      },
      dwellMinutes: 0,
      status: "pending" as const,
      expiresAt: new Date().toISOString(),
      avoid: [],
      avoidChecks: [],
      objective: "fastest" as const,
      deadlineAt: null,
    };
    const tripId = await save(owner, proposal, { key, requestHash: "h" });

    const theirs = createDbTripStore(database.db, stranger, { listLimit: 50 });
    expect(await theirs.list()).toEqual([]);
    expect(await theirs.get(tripId)).toBeNull();
    expect(await theirs.setStatus(tripId, "active")).toBeNull();
    expect(await theirs.remove(tripId)).toBe(false);
    expect(await theirs.clear()).toBe(0);
    // Not through a guessed Idempotency-Key either.
    const lookup = createDbConfirmationLookup(database.db);
    expect(await lookup(stranger, key)).toBeUndefined();

    const mine = createDbTripStore(database.db, owner, { listLimit: 50 });
    expect((await mine.get(tripId))!.status).toBe("planned");
    expect(await mine.clear()).toBe(1);
    expect(await mine.list()).toEqual([]);
    expect(await lookup(owner, key)).toBeUndefined();
  });

  it("signs up, signs in, expires a sign-in and deletes the account with all it owns", async () => {
    let now = new Date();
    const auth = createAuth(createDbAuthStore(database.db), { sessionMs: 60_000, now: () => now });
    const email = `test+${randomUUID()}@example.com`;
    const up = (await auth.signUp(email, "correct horse battery"))!;
    createdUsers.push(up.user.id);
    expect(await auth.signUp(email, "another password")).toBeUndefined();
    expect(await auth.signIn(email, "wrong password")).toBeUndefined();
    const again = (await auth.signIn(email, "correct horse battery"))!;
    expect(await auth.userOf(again.token)).toEqual({ id: up.user.id, email });

    // Neither the password nor a usable token is in the database.
    const [user] = await database.db.select().from(users).where(eq(users.id, up.user.id));
    expect(user!.passwordHash).toMatch(/^scrypt\$/);
    const stored = await database.db
      .select()
      .from(authSessions)
      .where(eq(authSessions.userId, up.user.id));
    expect(stored).toHaveLength(2);
    expect(stored.map((r) => r.tokenHash)).not.toContain(again.token);

    await auth.signOut(up.token);
    expect(await auth.userOf(up.token)).toBeUndefined();
    now = new Date(now.getTime() + 61_000);
    expect(await auth.userOf(again.token)).toBeUndefined();

    await createDbPreferenceStore(database.db, up.user.id).set({ key: "avoid_tolls", value: true });
    expect(await auth.deleteAccount(up.user.id, "wrong password")).toBe(false);
    expect(await auth.deleteAccount(up.user.id, "correct horse battery")).toBe(true);
    expect(await auth.signIn(email, "correct horse battery")).toBeUndefined();
    const left = await database.db
      .select()
      .from(preferences)
      .where(eq(preferences.userId, up.user.id));
    expect(left).toEqual([]);
  });

  it("makes guests, turns one into an account, and deletes the rest after a day", async () => {
    const auth = createAuth(createDbAuthStore(database.db), { sessionMs: 60_000 });
    const [left, stays, joins] = [await auth.guest(), await auth.guest(), await auth.guest()];
    createdUsers.push(left.user.id, stays.user.id, joins.user.id);
    const email = `test+${randomUUID()}@example.com`;
    const up = (await auth.signUp(email, "correct horse battery", joins.token))!;
    expect(up.user).toEqual({ id: joins.user.id, email });
    expect(await auth.userOf(joins.token)).toBeUndefined();
    expect(await auth.userOf(up.token)).toEqual({ id: joins.user.id, email });

    const exists = async (id: string) =>
      (await database.db.select().from(users).where(eq(users.id, id))).length === 1;
    await auth.signOut(left.token);
    expect(await exists(left.user.id)).toBe(false);

    const dayOld = new Date(Date.now() - 25 * 60 * 60_000);
    for (const id of [stays.user.id, joins.user.id]) {
      await database.db.update(users).set({ createdAt: dayOld }).where(eq(users.id, id));
    }
    const fresh = await auth.guest();
    createdUsers.push(fresh.user.id);
    await purgeExpired(database.db, { traceDays: 14, idempotencyDays: 2 });
    expect(await exists(stays.user.id)).toBe(false);
    expect(await exists(joins.user.id)).toBe(true);
    expect(await exists(fresh.user.id)).toBe(true);
  });

  it("adds up a user's tokens per day, and purges old days", async () => {
    const userId = await newUser();
    const usage = createDbUsageStore(database.db);
    const today = new Date().toISOString().slice(0, 10);
    expect(await usage.used(userId, today)).toBe(0);
    await Promise.all([usage.add(userId, today, 100), usage.add(userId, today, 50)]);
    await usage.add(userId, "2026-01-01", 7);
    expect(await usage.used(userId, today)).toBe(150);
    await purgeExpired(database.db, { traceDays: 14, idempotencyDays: 2 });
    expect(await usage.used(userId, "2026-01-01")).toBe(0);
    expect(await usage.used(userId, today)).toBe(150);
  });

  it("gives the demo account one id, and nobody can sign in to it", async () => {
    const id = await ensureDemoUserId(database.db);
    expect(await ensureDemoUserId(database.db)).toBe(id);
    const auth = createAuth(createDbAuthStore(database.db), { sessionMs: 60_000 });
    expect(await auth.signIn(DEMO_USER_EMAIL, "!")).toBeUndefined();
    expect(await auth.signUp(DEMO_USER_EMAIL, "correct horse battery")).toBeUndefined();
  });
});
