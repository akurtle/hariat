import type { PlaceHours } from "@hariat/shared";
import { describe, expect, it } from "vitest";
import { checkOpening, weekMinute } from "../src/solver/hours";

// Newfoundland time (UTC−3:30), to catch half-hour offset mistakes.
const TZ = -210;
/** Local wall-clock time in the week of Tuesday 22 December 2026, as epoch ms. */
const at = (day: number, h: number, m = 0) => Date.UTC(2026, 11, 20 + day, h, m) - TZ * 60_000; // the 20th is a Sunday (day 0)

const hours = (...periods: PlaceHours["periods"]): PlaceHours => ({
  periods,
  utcOffsetMinutes: TZ,
});
const p = (day: number, hour: number, minute = 0) => ({ day, hour, minute });

// Open 9–5 every weekday.
const NINE_TO_FIVE = hours(...[1, 2, 3, 4, 5].map((d) => ({ open: p(d, 9), close: p(d, 17) })));

describe("opening hours", () => {
  it("reads the time in the place's own offset", () => {
    expect(weekMinute(at(2, 10, 30), TZ)).toBe(2 * 1440 + 630);
  });

  it("is open inside a period and stays open for the visit", () => {
    expect(checkOpening(NINE_TO_FIVE, at(2, 10), 15, 30)).toEqual({
      status: "open",
      waitMinutes: 0,
    });
  });

  it("flags a place that closes before the visit ends", () => {
    expect(checkOpening(NINE_TO_FIVE, at(2, 16, 50), 15, 30).status).toBe("closes_during_visit");
  });

  it("waits for a place that opens soon, within the limit", () => {
    expect(checkOpening(NINE_TO_FIVE, at(2, 8, 45), 15, 30)).toEqual({
      status: "opens_later",
      waitMinutes: 15,
    });
    expect(checkOpening(NINE_TO_FIVE, at(2, 8, 0), 15, 30).status).toBe("closed");
    expect(checkOpening(NINE_TO_FIVE, at(2, 18), 15, 30).status).toBe("closed");
    expect(checkOpening(NINE_TO_FIVE, at(0, 12), 15, 30).status).toBe("closed"); // Sunday
  });

  it("handles periods past midnight and across the end of the week", () => {
    const late = hours({ open: p(5, 20), close: p(6, 2) }, { open: p(6, 22), close: p(0, 2) });
    expect(checkOpening(late, at(6, 1), 30, 0).status).toBe("open"); // Saturday 1 am
    expect(checkOpening(late, at(0, 1), 30, 0).status).toBe("open"); // Sunday 1 am
    expect(checkOpening(late, at(0, 1, 45), 30, 0).status).toBe("closes_during_visit");
  });

  it("treats an open period with no close as always open", () => {
    const always = hours({ open: p(0, 0) });
    for (const t of [at(0, 0), at(3, 13), at(6, 23, 59)]) {
      expect(checkOpening(always, t, 120, 0).status).toBe("open");
    }
  });

  it("is unknown without hours, and closed with no periods at all", () => {
    expect(checkOpening(undefined, at(2, 10), 15, 30).status).toBe("unknown");
    expect(checkOpening(hours(), at(2, 10), 15, 30).status).toBe("closed");
  });
});
