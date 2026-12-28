import request from "supertest";
import { describe, expect, it, vi } from "vitest";
import { createApp, type AppDeps } from "../src/app";
import { hashPassword, verifyPassword } from "../src/auth/password";
import { createAuth } from "../src/auth/service";
import { createMemoryAuthStore } from "../src/auth/store";
import { createMemoryPreferenceStore, type PreferenceStore } from "../src/preferences/store";
import { PlannerError, type Planner } from "../src/planner/service";

const PASSWORD = "correct horse battery";

function setup(deps: AppDeps = {}, sessionMs = 60_000) {
  let now = new Date("2026-12-27T12:00:00Z");
  const stores = new Map<string, PreferenceStore>();
  const app = createApp({
    auth: createAuth(createMemoryAuthStore(), { sessionMs, now: () => now }),
    sessionMs,
    preferences: (id) => {
      if (!stores.has(id)) stores.set(id, createMemoryPreferenceStore());
      return stores.get(id)!;
    },
    ...deps,
  });
  return { app, later: (ms: number) => (now = new Date(now.getTime() + ms)) };
}
type App = ReturnType<typeof setup>["app"];

/** Signs up in a browser of its own (a cookie jar). */
async function browser(app: App, email: string) {
  const agent = request.agent(app);
  const res = await agent.post("/api/auth/signup").send({ email, password: PASSWORD });
  expect(res.status).toBe(201);
  return agent;
}

describe("passwords", () => {
  it("are salted, and only the right one matches", async () => {
    const [a, b] = await Promise.all([hashPassword(PASSWORD), hashPassword(PASSWORD)]);
    expect(a).not.toBe(b);
    expect(a).not.toContain(PASSWORD);
    expect(await verifyPassword(PASSWORD, a)).toBe(true);
    expect(await verifyPassword("correct horse batterY", a)).toBe(false);
    // The demo user's hash, and anything else that isn't ours.
    for (const stored of ["!", "", "scrypt$1$1$1$AA==$AA=="]) {
      expect(await verifyPassword("", stored)).toBe(false);
    }
  });
});

describe("accounts API", () => {
  it("signs up, stays signed in by cookie, signs out", async () => {
    const { app } = setup();
    const agent = request.agent(app);
    expect((await agent.get("/api/auth/me")).body).toEqual({ user: null });
    const up = await agent
      .post("/api/auth/signup")
      .send({ email: " Ada@Example.com ", password: PASSWORD });
    expect(up.status).toBe(201);
    expect(up.body).toEqual({ user: { email: "ada@example.com", demo: false } });
    const cookie = String(up.headers["set-cookie"]);
    expect(cookie).toMatch(/^hariat_session=[\w-]{43};.*HttpOnly; SameSite=Lax$/);
    expect(cookie).not.toMatch(/Secure/); // http://localhost
    expect((await agent.get("/api/auth/me")).body.user.email).toBe("ada@example.com");

    expect((await agent.post("/api/auth/signout")).status).toBe(204);
    expect((await agent.get("/api/auth/me")).body).toEqual({ user: null });
    // The old cookie is dead on the server too, not just gone from this browser.
    const stolen = await request(app).get("/api/auth/me").set("Cookie", cookie.split(";")[0]!);
    expect(stolen.body).toEqual({ user: null });
  });

  it("marks the cookie Secure when the web app is on https", async () => {
    const { app } = setup({ webOrigin: "https://nav.example" });
    const res = await request(app)
      .post("/api/auth/signup")
      .send({ email: "a@example.com", password: PASSWORD });
    expect(String(res.headers["set-cookie"])).toMatch(/; Secure/);
  });

  it("gives one answer for a wrong password and an unknown email", async () => {
    const { app } = setup();
    await browser(app, "ada@example.com");
    const signIn = (email: string, password: string) =>
      request(app).post("/api/auth/signin").send({ email, password });
    const [wrong, unknown] = [
      await signIn("ada@example.com", "not the password"),
      await signIn("bob@example.com", PASSWORD),
    ];
    expect([wrong.status, unknown.status]).toEqual([401, 401]);
    expect(wrong.body).toEqual(unknown.body);
    expect(wrong.headers["set-cookie"]).toBeUndefined();
    expect((await signIn("ADA@example.com", PASSWORD)).status).toBe(200);
  });

  it("refuses a taken email, a short password and anything malformed", async () => {
    const { app } = setup();
    await browser(app, "ada@example.com");
    const signUp = (body: object) => request(app).post("/api/auth/signup").send(body);
    expect((await signUp({ email: "ada@example.com", password: PASSWORD })).status).toBe(409);
    expect((await signUp({ email: "demo@hariat.local", password: PASSWORD })).status).toBe(409);
    const short = await signUp({ email: "b@example.com", password: "short" });
    expect(short.status).toBe(400);
    expect(short.body.error).toMatch(/at least 10 characters/);
    for (const body of [{}, { email: "nope", password: PASSWORD }, { email: ["a"], password: 1 }]) {
      expect((await signUp(body)).status).toBe(400);
    }
    const extra = { email: "c@example.com", password: PASSWORD, demo: true };
    expect((await signUp(extra)).status).toBe(400);
  });

  it("ends a sign-in after its time, and ignores a made-up cookie", async () => {
    const { app, later } = setup();
    const agent = await browser(app, "ada@example.com");
    expect((await agent.get("/api/preferences")).status).toBe(200);
    later(61_000);
    expect((await agent.get("/api/preferences")).status).toBe(401);
    for (const value of ["x", "a".repeat(43), "", "'; drop table users; --"]) {
      const res = await request(app)
        .get("/api/preferences")
        .set("Cookie", `hariat_session=${value}`);
      expect(res.status, value).toBe(401);
    }
  });

  it("deletes an account only with its password", async () => {
    const { app } = setup();
    const agent = await browser(app, "ada@example.com");
    const del = (password: string) => agent.delete("/api/auth/account").send({ password });
    expect((await del("wrong password")).status).toBe(403);
    expect((await agent.get("/api/auth/me")).body.user).not.toBeNull();
    expect((await del(PASSWORD)).status).toBe(204);
    expect((await agent.get("/api/auth/me")).body.user).toBeNull();
    const back = { email: "ada@example.com", password: PASSWORD };
    expect((await request(app).post("/api/auth/signin").send(back)).status).toBe(401);
    expect((await request(app).delete("/api/auth/account").send(back)).status).toBe(401);
  });

  it("caps password guesses, and says so plainly when accounts are down", async () => {
    const { app } = setup({ authRateLimit: { windowMs: 60_000, limit: 2 } });
    const guess = () =>
      request(app).post("/api/auth/signin").send({ email: "a@example.com", password: "guess" });
    expect([(await guess()).status, (await guess()).status, (await guess()).status]).toEqual([
      401, 401, 429,
    ]);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    expect((await request(createApp()).get("/api/auth/me")).status).toBe(503);
    warn.mockRestore();
  });
});

describe("who a request acts for", () => {
  it("is the signed-in user: nobody sees or changes another's data", async () => {
    const { app } = setup();
    const [ada, bob] = [
      await browser(app, "ada@example.com"),
      await browser(app, "bob@example.com"),
    ];
    await ada.put("/api/preferences/avoid_tolls").send({ value: true });
    expect((await bob.get("/api/preferences")).body.preferences).toEqual([]);
    expect((await bob.delete("/api/preferences")).body).toEqual({ deleted: 0 });
    expect((await ada.get("/api/preferences")).body.preferences).toHaveLength(1);
  });

  it("is nobody for a guest: saved data needs a sign-in, planning doesn't", async () => {
    const turn = vi.fn<Planner["turn"]>(async () => ({ sessionId: "s" }) as never);
    const confirm = vi.fn<Planner["confirm"]>();
    const { app } = setup({ planner: { turn, confirm, reject: vi.fn() }, trips: vi.fn() });
    for (const path of ["/api/trips", "/api/preferences"]) {
      const res = await request(app).get(path);
      expect(res.status).toBe(401);
      expect(res.body.error).toMatch(/^Sign in to /);
    }
    expect((await request(app).post("/api/plan").send({ message: "Signal Hill" })).status).toBe(
      200,
    );
    expect(turn.mock.calls[0]![1]!.userId).toBeUndefined();
    const id = "11111111-1111-4111-8111-111111111111";
    const res = await request(app)
      .post(`/api/plan/proposals/${id}/confirm`)
      .set("Idempotency-Key", "key-12345")
      .send({ sessionId: id });
    expect(res.status).toBe(401);
    expect(confirm).not.toHaveBeenCalled();
  });

  it("is passed to the planner from the cookie", async () => {
    const turn = vi.fn<Planner["turn"]>(async () => ({ sessionId: "s" }) as never);
    const confirm = vi.fn<Planner["confirm"]>(() =>
      Promise.reject(new PlannerError("not_found", "gone")),
    );
    const { app } = setup({ planner: { turn, confirm, reject: vi.fn() } });
    const ada = await browser(app, "ada@example.com");
    await ada.post("/api/plan").send({ message: "Signal Hill" });
    const userId = turn.mock.calls[0]![1]!.userId;
    expect(userId).toMatch(/^[0-9a-f-]{36}$/);
    const id = "11111111-1111-4111-8111-111111111111";
    await ada
      .post(`/api/plan/proposals/${id}/confirm`)
      .set("Idempotency-Key", "key-12345")
      .send({ sessionId: id });
    expect(confirm.mock.calls[0]![2]).toBe(userId);
  });

  describe("continuing as a guest", () => {
    const asGuest = async (app: App) => {
      const agent = request.agent(app);
      const res = await agent.post("/api/auth/guest");
      expect(res.status).toBe(201);
      expect(res.body.user).toMatchObject({ demo: false, guest: true });
      // Ends with the browser.
      expect(String(res.headers["set-cookie"])).not.toMatch(/Max-Age|Expires/i);
      return agent;
    };
    const saved = async (agent: { get: (url: string) => request.Test }) =>
      (await agent.get("/api/preferences")).body.preferences;

    it("saves without an email, for that browser only, and once", async () => {
      const { app } = setup();
      const [one, two] = [await asGuest(app), await asGuest(app)];
      expect((await one.put("/api/preferences/avoid_tolls").send({ value: true })).status).toBe(
        200,
      );
      expect(await saved(one)).toHaveLength(1);
      expect(await saved(two)).toEqual([]);
      // Pressing it again carries on as the same guest.
      expect((await one.post("/api/auth/guest")).status).toBe(200);
      expect(await saved(one)).toHaveLength(1);
    });

    it("lasts a day at most, and leaving ends it", async () => {
      const { app, later } = setup({}, 7 * 86_400_000);
      const [one, two] = [await asGuest(app), await asGuest(app)];
      await one.post("/api/auth/signout");
      expect((await one.get("/api/auth/me")).body.user).toBeNull();
      expect((await two.get("/api/auth/me")).body.user.guest).toBe(true);
      later(86_400_001);
      expect((await two.get("/api/auth/me")).body.user).toBeNull();
    });

    it("becomes the account they create, with what they saved", async () => {
      const { app } = setup();
      const guest = await asGuest(app);
      await guest.put("/api/preferences/avoid_tolls").send({ value: true });
      await browser(app, "taken@example.com");
      const signUp = (email: string) =>
        guest.post("/api/auth/signup").send({ email, password: PASSWORD });
      expect((await signUp("taken@example.com")).status).toBe(409);
      expect((await signUp("me@guest.hariat.local")).status).toBe(409);
      expect((await signUp("ada@example.com")).body.user).toEqual({
        email: "ada@example.com",
        demo: false,
      });
      expect(await saved(guest)).toHaveLength(1);
    });
  });

  it("is the shared demo account when that's switched on, unless signed in", async () => {
    const demoUser = async () => ({ id: "demo", email: "demo@hariat.local", demo: true });
    const { app } = setup({ demoUser });
    const guest = request(app);
    expect((await guest.get("/api/auth/me")).body.user).toEqual({
      email: "demo@hariat.local",
      demo: true,
    });
    await guest.put("/api/preferences/avoid_tolls").send({ value: true });
    const ada = await browser(app, "ada@example.com");
    expect((await ada.get("/api/preferences")).body.preferences).toEqual([]);
    // A page that still offers it: they carry on as the demo account.
    expect((await guest.post("/api/auth/guest")).body.user.demo).toBe(true);
    // Nobody can delete the shared account.
    expect((await guest.delete("/api/auth/account").send({ password: "!" })).status).toBe(401);
  });
});
