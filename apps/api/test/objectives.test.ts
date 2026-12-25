import { TripDraft } from "@hariat/shared";
import { describe, expect, it } from "vitest";
import { parsePlacesResponse } from "../src/places/google";

const draft = (mode: string, objective: string) => ({
  summary: "Test trip",
  mode,
  slots: [
    {
      slot: "s1",
      role: "origin",
      source: "here",
      query: null,
      kind: null,
      required: true,
      visit_minutes: null,
    },
    {
      slot: "s2",
      role: "destination",
      source: "named",
      query: "Signal Hill",
      kind: null,
      required: true,
      visit_minutes: null,
    },
  ],
  order: "fixed",
  order_rules: [],
  constraints: { arrive_by: null, max_detour_minutes: null, open_on_arrival: "ignore" },
  objective,
});

describe("trip objectives in the plan", () => {
  it("accepts every objective for driving", () => {
    for (const o of ["fastest", "fewest_stops", "lowest_fuel", "accessible", "balanced"]) {
      expect(TripDraft.safeParse(draft("drive", o)).success).toBe(true);
    }
  });

  it("refuses lowest fuel for walking or cycling, and says what to use", () => {
    const r = TripDraft.safeParse(draft("walk", "lowest_fuel"));
    expect(r.success).toBe(false);
    expect(JSON.stringify(r.error?.issues)).toMatch(/lowest_fuel.*is for driving/);
    expect(TripDraft.safeParse(draft("walk", "balanced")).success).toBe(true);
  });
});

describe("Google Places accessibility", () => {
  it("reads an accessible entrance alongside parking, and leaves out what Google doesn't say", () => {
    const place = (id: string, accessibilityOptions?: object) => ({
      id,
      displayName: { text: id },
      location: { latitude: 47.56, longitude: -52.71 },
      ...(accessibilityOptions && { accessibilityOptions }),
    });
    const [both, entranceOnly, none] = parsePlacesResponse({
      places: [
        place("both", { wheelchairAccessibleEntrance: true, wheelchairAccessibleParking: false }),
        place("entrance", { wheelchairAccessibleEntrance: false }),
        place("none"),
      ],
    });
    expect(both).toMatchObject({ wheelchairEntrance: true, wheelchairParking: false });
    expect(entranceOnly).toMatchObject({ wheelchairEntrance: false });
    expect(entranceOnly).not.toHaveProperty("wheelchairParking");
    expect(none).not.toHaveProperty("wheelchairEntrance");
  });
});
