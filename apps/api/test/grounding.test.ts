import { describe, expect, it } from "vitest";
import {
  addData,
  addText,
  checkGrounding,
  emptyEvidence,
  extractQuantities,
} from "../src/planner/grounding";

const read = (text: string) =>
  extractQuantities(text).map(({ unit, value, max }) => ({
    unit,
    value,
    ...(max !== undefined && { max }),
  }));

describe("grounding: reading numbers", () => {
  it("reads durations, ranges and worded times", () => {
    expect(read("It's 25 min by car, then a 5-minute walk.")).toEqual([
      { unit: "minutes", value: 25 },
      { unit: "minutes", value: 5 },
    ]);
    expect(read("About 10-15 minutes, or 1.5 hours on foot.")).toEqual([
      { unit: "minutes", value: 10, max: 15 },
      { unit: "minutes", value: 90 },
    ]);
    expect(read("1 hour 20 minutes, or half an hour if you skip it, or an hour.")).toEqual([
      { unit: "minutes", value: 80 },
      { unit: "minutes", value: 30 },
      { unit: "minutes", value: 60 },
    ]);
    expect(read("Twenty minutes away.")).toEqual([{ unit: "minutes", value: 20 }]);
  });

  it("reads clock times with and without am/pm", () => {
    expect(read("You'd arrive at 12:55 pm, before 1 pm, leaving 9 a.m.")).toEqual([
      { unit: "clock", value: 12 * 60 + 55 },
      { unit: "clock", value: 13 * 60 },
      { unit: "clock", value: 9 * 60 },
    ]);
    expect(extractQuantities("by 2:30")[0]).toMatchObject({
      unit: "clock",
      value: 150,
      alt: { unit: "clock", value: 870 },
    });
    expect(read("Arrives 14:05 or noon.")).toEqual([
      { unit: "clock", value: 845 },
      { unit: "clock", value: 720 },
    ]);
  });

  it("reads distances, money and percentages", () => {
    expect(read("3.2 km, then 500 m, about 2 miles, 1,200 metres.")).toEqual([
      { unit: "meters", value: 3200 },
      { unit: "meters", value: 500 },
      { unit: "meters", value: 3218.68 },
      { unit: "meters", value: 1200 },
    ]);
    expect(read("Parking is $4.50, about 12 dollars, 20% cheaper.")).toEqual([
      { unit: "money", value: 4.5 },
      { unit: "money", value: 12 },
      { unit: "percent", value: 20 },
    ]);
  });

  it("reads money in any currency, by symbol, word or code", () => {
    for (const price of ["£12", "€12", "12 EUR", "CAD 12", "12 pounds"]) {
      expect(read(`Parking is ${price}.`), price).toEqual([{ unit: "money", value: 12 }]);
    }
  });

  it("ignores numbers without a unit", () => {
    expect(read("Two stops: 40 Water Street, then Route 1, option 3.")).toEqual([]);
  });
});

describe("grounding: checking a reply", () => {
  // SYNTHETIC tool results, shaped like route_trip's and optimize_trip's.
  function evidence() {
    const ev = emptyEvidence();
    addText(ev, "[The traveller's local time is 12:30.]\n\nCoffee then the mall by 1", true);
    addData(
      ev,
      {
        distance_km: 6.4,
        travel_minutes: 14,
        legs: [
          { distance_km: 1.1, travel_minutes: 4 },
          { distance_km: 5.3, travel_minutes: 10 },
        ],
        reasons: ["Fastest of 4 options compared: arrives 12:59 pm."],
      },
      -210,
    );
    addData(ev, { kind: "coffee", minutes: 15 }, -210);
    return ev;
  }

  it("accepts numbers from the tools, the traveller and simple sums", () => {
    const r = checkGrounding(
      "It's 6.4 km and about 14 minutes of driving, plus 15 min for coffee: around 30 minutes " +
        "in all. You'd get to the mall at 12:59 pm, just before 1 pm.",
      evidence(),
    );
    expect(r.quantities).toHaveLength(6);
    expect(r.ungrounded).toEqual([]);
  });

  it("accepts rounding and times derived from now", () => {
    // 12:30 now + 14 min travel = 12:44; "about an hour" isn't anything here.
    const r = checkGrounding("Leave now and you're there by 12:45 pm.", evidence());
    expect(r.ungrounded).toEqual([]);
  });

  it("flags a made-up travel time, distance, price or chance", () => {
    const r = checkGrounding(
      "It's a 40 minute drive, 25 km, with $8 parking and a 30% chance of rain.",
      evidence(),
    );
    expect(r.ungrounded.map((q) => q.text)).toEqual(["40 minute", "25 km", "$8", "30%"]);
  });

  it("checks a price against the amounts the tools returned, in any currency", () => {
    const ev = emptyEvidence();
    addData(ev, { price: { currency: "GBP", low: 5, high: 10 } }, 0);
    expect(checkGrounding("Lunch is £5 to £10.", ev).ungrounded).toEqual([]);
    expect(checkGrounding("Lunch is £25.", ev).ungrounded).toHaveLength(1);
  });

  it("flags a clock time that matches nothing", () => {
    const r = checkGrounding("You'll arrive at 3:15 pm.", evidence());
    expect(r.ungrounded.map((q) => q.text)).toEqual(["3:15 pm"]);
  });

  it("reads key units in structured data, epoch times as local clock", () => {
    const ev = emptyEvidence();
    // 2026-12-22 16:25 UTC is 12:55 in St. John's (UTC-3:30).
    addData(
      ev,
      { durationSeconds: 1500, distanceMeters: 4000, arriveMs: Date.UTC(2026, 11, 22, 16, 25) },
      -210,
    );
    expect(ev.minutes).toEqual([25]);
    expect(ev.meters).toEqual([4000]);
    expect(ev.clocks).toEqual([12 * 60 + 55]);
  });

  it("with no evidence, any number is ungrounded", () => {
    const r = checkGrounding("Signal Hill is about 10 minutes away.", emptyEvidence());
    expect(r.ungrounded).toHaveLength(1);
  });
});
