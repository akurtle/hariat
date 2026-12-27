import type { PlaceNote } from "@hariat/shared";
import request from "supertest";
import { describe, expect, it, vi } from "vitest";
import { createApp } from "../src/app";
import type { PlaceNoteStore } from "../src/notes/store";
import type { PlannerModel } from "../src/planner/model";
import { citationsOf, noteForModel, noteSeen, readCitations } from "../src/planner/notes";
import { createPlanner, type PlannerDeps } from "../src/planner/service";
import { SessionStore } from "../src/planner/session";
import { EVAL_OPTIONS } from "../eval/harness";
import { createWorld, HERE, NOW } from "../eval/fixtures";
import { draftPlan, geocode, scripted, slot, text, type Step } from "../eval/script";

// SYNTHETIC notes and places.

const note = (over: Partial<PlaceNote> = {}): PlaceNote => ({
  placeId: "F-rooms",
  placeName: "The Rooms",
  text: "Free for 90 minutes on the street.",
  updatedAt: "2026-11-03T15:00:00.000Z",
  stale: false,
  ...over,
});

const newSession = () => new SessionStore({ ttlMs: 1000, maxSessions: 1 }).getOrCreate(undefined);

describe("citations", () => {
  it("numbers the notes cited, in order, and shows each once", () => {
    const s = newSession();
    noteSeen(s, note());
    noteSeen(s, note({ placeId: "b", placeName: "B" }));
    const r = readCitations(s, "Good [n2], also [n1, n2]. Yes [N1].");
    expect(r.reply).toBe("Good [1], also [2] [1]. Yes [2].");
    expect(r.unknown).toBe(false);
    expect(citationsOf(s, r.cited).map((c) => c.placeName)).toEqual(["B", "The Rooms"]);
  });

  it("notices an id that was never sent, alone or beside a real one", () => {
    const s = newSession();
    noteSeen(s, note());
    expect(readCitations(s, "Yes [n9].").unknown).toBe(true);
    expect(readCitations(s, "Yes [n1, n9].").unknown).toBe(true);
    expect(readCitations(s, "Nothing cited [1].")).toMatchObject({ unknown: false, cited: [] });
  });

  it("keeps a note's id until the note is rewritten", () => {
    const s = newSession();
    expect(noteSeen(s, note()).id).toBe("n1");
    expect(noteSeen(s, note()).id).toBe("n1");
    expect(noteSeen(s, note({ text: "Changed" })).id).toBe("n2");
  });

  it("sends the model no place id, and says when a note is old", () => {
    const sent = noteForModel(noteSeen(newSession(), note({ stale: true })));
    expect(sent).toEqual({
      id: "n1",
      written: "2026-11-03",
      may_be_out_of_date: true,
      text: "Free for 90 minutes on the street.",
    });
  });
});

describe("notes in a planner turn", () => {
  const plan = draftPlan([
    slot("s1", "origin", "here"),
    slot("s2", "destination", "named", "The Rooms"),
  ]);
  const ask = async (reply: string, deps: Partial<PlannerDeps> = {}, userId?: string) => {
    const steps: Step[] = [() => [plan, geocode("s2", "The Rooms")], () => [text(reply)]];
    const inner = scripted(steps);
    const sent: string[] = [];
    const model: PlannerModel = (req) => {
      sent.push(JSON.stringify(req.messages));
      return inner(req);
    };
    const planner = createPlanner({
      model,
      sessions: new SessionStore({ ttlMs: 60_000, maxSessions: 5 }),
      geocode: createWorld().geocode,
      options: EVAL_OPTIONS,
      now: () => NOW,
      ...deps,
    });
    const response = await planner.turn(
      { message: "How is parking at The Rooms?", here: HERE },
      { ...(userId && { userId }) },
    );
    return { response, sent };
  };

  it("lets a cited note back up a number, and not an uncited one", async () => {
    const notesAbout = async () => [note()];
    const cited = await ask("You can park for 90 minutes [n1].", { notesAbout });
    expect(cited.response.reply).toBe("You can park for 90 minutes [1].");
    expect(cited.response.citations).toEqual([
      {
        placeName: "The Rooms",
        text: note().text,
        updatedAt: note().updatedAt,
        stale: false,
      },
    ]);

    const uncited = await ask("You can park for 90 minutes.", { notesAbout });
    expect(uncited.response.reply).not.toContain("90");
    expect(uncited.response.citations).toBeUndefined();
  });

  it("asks only for the places found, as the user who is asking", async () => {
    const notesAbout = vi.fn(async () => []);
    await ask("Done.", { notesAbout }, "user-1");
    expect(notesAbout.mock.calls).toEqual([["user-1", ["F-rooms"]]]);
  });

  it("plans without them when they can't be read", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { response, sent } = await ask("Found it.", {
      notesAbout: () => Promise.reject(new Error("connection refused")),
    });
    expect(response.reply).toBe("Found it.");
    expect(sent.at(-1)).not.toContain("traveller_note");
    warn.mockRestore();
  });
});

// ---------------------------------------------------------------------------

function memoryStore(): PlaceNoteStore {
  const saved = new Map<string, PlaceNote>();
  return {
    list: async () => [...saved.values()],
    about: async (ids) => [...saved.values()].filter((n) => ids.includes(n.placeId)),
    set: async (placeId, n) => {
      if (saved.size >= 2 && !saved.has(placeId)) return "full";
      const row = note({ placeId, ...n });
      saved.set(placeId, row);
      return row;
    },
    remove: async (id) => saved.delete(id),
    clear: async () => {
      const n = saved.size;
      saved.clear();
      return n;
    },
  };
}

describe("place notes API", () => {
  const appWith = (store: PlaceNoteStore) =>
    createApp({
      demoUser: async () => ({ id: "user-1", email: "demo@hariat.local", demo: true }),
      placeNotes: () => store,
    });
  const body = { placeName: "Test Café", text: "Quiet" };

  it("writes, lists, replaces and deletes a note", async () => {
    const app = appWith(memoryStore());
    // An OpenStreetMap id can hold a slash.
    const at = `/api/place-notes/${encodeURIComponent("node/123")}`;
    expect((await request(app).put(at).send(body)).body).toMatchObject({ placeId: "node/123" });
    await request(app)
      .put(at)
      .send({ ...body, text: "  Loud  " });
    const { notes } = (await request(app).get("/api/place-notes")).body;
    expect(notes).toMatchObject([{ placeId: "node/123", text: "Loud" }]);
    expect((await request(app).delete(at)).status).toBe(204);
    expect((await request(app).delete(at)).status).toBe(404);
  });

  it("refuses an empty or long note, extra fields, and one too many", async () => {
    const app = appWith(memoryStore());
    for (const bad of [
      { ...body, text: " " },
      { ...body, text: "x".repeat(301) },
      { ...body, userId: "someone-else" },
      { text: "Quiet" },
    ]) {
      expect((await request(app).put("/api/place-notes/a").send(bad)).status).toBe(400);
    }
    await request(app).put("/api/place-notes/a").send(body);
    await request(app).put("/api/place-notes/b").send(body);
    expect((await request(app).put("/api/place-notes/c").send(body)).status).toBe(409);
    expect((await request(app).delete("/api/place-notes")).body).toEqual({ deleted: 2 });
  });

  it("needs a sign-in, and a store", async () => {
    const guest = createApp({ placeNotes: () => memoryStore() });
    expect((await request(guest).get("/api/place-notes")).status).toBe(401);
    expect((await request(createApp()).get("/api/place-notes")).status).toBe(503);
  });
});
