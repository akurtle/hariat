import { describe, expect, it } from "vitest";
import { changeLines } from "./change";

const base = { tripId: "t", version: 1, next: 1, added: [], removed: [], reordered: false };

describe("what a change to a trip says", () => {
  it("names the stops added and dropped, and a new order", () => {
    expect(changeLines({ ...base, added: ["Harbour Fuel"], removed: ["Cafe"] })).toEqual([
      "Adds Harbour Fuel",
      "Drops Cafe",
    ]);
    expect(changeLines({ ...base, reordered: true })[0]).toMatch(/different order/);
    expect(changeLines(base)).toEqual(["Same stops, planned again from where you are"]);
  });
});
