import { preferenceLabel, PreferenceSetting } from "@hariat/shared";
import { afterEach, describe, expect, it, vi } from "vitest";
import { deleteAllPreferences, deletePreference, listPreferences, savePreference } from "./api";
import { lastUsed } from "./lastUsed";

function stubFetch(status = 200, body: unknown = {}) {
  const fetchMock = vi.fn(
    async () =>
      new Response(status === 204 ? null : JSON.stringify(body), {
        status,
        headers: { "Content-Type": "application/json" },
      }),
  );
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

const sent = (fetchMock: ReturnType<typeof stubFetch>) => {
  const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
  return { url, method: init.method, body: init.body ? JSON.parse(String(init.body)) : undefined };
};

afterEach(() => vi.unstubAllGlobals());

describe("lastUsed", () => {
  it("says the day, with the year only when it isn't this one", () => {
    const now = new Date();
    expect(lastUsed(null)).toBe("Not used in a trip yet");
    expect(lastUsed(now.toISOString())).not.toContain(String(now.getFullYear()));
    expect(lastUsed("2019-06-15T12:00:00Z")).toContain("2019");
  });
});

describe("preferences API client", () => {
  it("saves a setting with PUT to its key, sending only the value", async () => {
    const f = stubFetch(200, { key: "fuel_type", value: "diesel", updatedAt: "x" });
    await savePreference({ key: "fuel_type", value: "diesel" });
    expect(sent(f)).toEqual({
      url: "/api/preferences/fuel_type",
      method: "PUT",
      body: { value: "diesel" },
    });
  });

  it("lists, deletes one, and deletes all", async () => {
    let f = stubFetch(200, { preferences: [] });
    expect(await listPreferences()).toEqual({ preferences: [] });
    expect(sent(f)).toMatchObject({ url: "/api/preferences", method: "GET" });

    f = stubFetch(204);
    await deletePreference("avoid_tolls");
    expect(sent(f)).toMatchObject({ url: "/api/preferences/avoid_tolls", method: "DELETE" });

    f = stubFetch(200, { deleted: 3 });
    expect(await deleteAllPreferences()).toEqual({ deleted: 3 });
    expect(sent(f)).toMatchObject({ url: "/api/preferences", method: "DELETE" });
  });

  it("passes on the API's own error text", async () => {
    stubFetch(400, { error: "That isn't a valid value for fuel_type." });
    await expect(savePreference({ key: "fuel_type", value: "diesel" })).rejects.toThrow(
      "That isn't a valid value for fuel_type.",
    );
  });
});

describe("preference labels", () => {
  it("names each setting the same way in the settings and on the plan", () => {
    const cases: [unknown, string][] = [
      [{ key: "travel_mode", value: "bicycle" }, "Cycle by default"],
      [{ key: "avoid_tolls", value: true }, "Avoid tolls"],
      [{ key: "avoid_highways", value: true }, "Avoid highways"],
      [{ key: "wheelchair_parking", value: "must" }, "Wheelchair-accessible parking (must)"],
      [{ key: "fuel_type", value: "lpg" }, "Fuel: propane (LPG)"],
      [{ key: "ev_connector", value: "nacs" }, "Charger: NACS (Tesla)"],
      [{ key: "objective", value: "fewest_stops" }, "Plan for: fewest stops"],
    ];
    for (const [setting, label] of cases) {
      expect(preferenceLabel(PreferenceSetting.parse(setting))).toBe(label);
    }
  });
});
