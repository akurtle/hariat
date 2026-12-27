import { afterEach, describe, expect, it, vi } from "vitest";
import { deleteAllNotes, deleteNote, saveNote } from "./api";
import { writtenOn } from "./format";

afterEach(() => vi.unstubAllGlobals());

describe("place notes API client", () => {
  it("puts the place id in the path safely, and only the name and text in the body", async () => {
    const calls: [string, RequestInit][] = [];
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      calls.push([url, init]);
      return init.method === "PUT"
        ? new Response("{}", { headers: { "Content-Type": "application/json" } })
        : new Response(null, { status: 204 });
    });
    await saveNote("node/12?x", { placeName: "Test Café", text: "Quiet" });
    await deleteNote("node/12?x");
    await deleteAllNotes();
    expect(calls.map(([url, init]) => `${init.method} ${url}`)).toEqual([
      "PUT /api/place-notes/node%2F12%3Fx",
      "DELETE /api/place-notes/node%2F12%3Fx",
      "DELETE /api/place-notes",
    ]);
    expect(JSON.parse(String(calls[0]![1].body))).toEqual({
      placeName: "Test Café",
      text: "Quiet",
    });
  });
});

describe("writtenOn", () => {
  it("always says the year", () => {
    expect(writtenOn("2025-06-10T15:00:00.000Z")).toContain("2025");
  });
});
