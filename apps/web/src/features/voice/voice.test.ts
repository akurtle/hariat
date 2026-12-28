import type { PlanResponse, TripProposal } from "@hariat/shared";
import { afterEach, describe, expect, it, vi } from "vitest";
import { answerIn } from "./confirm";
import { addFix, still, type Motion } from "./driving";
import { canListen, listen } from "./recognizer";
import { firstSentences, spokenReply } from "./spokenReply";

// SYNTHETIC: made-up places, positions and speech results.

describe("a spoken confirm", () => {
  const said = (text: string, confidence: number | null = 0.95) =>
    answerIn({ text, confidence }, 0.7);

  it("takes only the exact phrases", () => {
    for (const t of ["Confirm", "Yes.", "yes, confirm", "confirm it"]) expect(said(t)).toBe("yes");
    for (const t of ["cancel", "No", "no thanks"]) expect(said(t)).toBe("no");
  });

  it("never reads a negation or a longer request as a yes", () => {
    for (const t of [
      "don't confirm",
      "do not confirm",
      "confirm but skip the gas",
      "yes add a pharmacy",
      "no wait confirm",
      "",
    ])
      expect(said(t)).toBeNull();
  });

  it("asks again when the yes wasn't clear, or the browser can't say how clear it was", () => {
    expect(said("confirm", 0.4)).toBe("unclear");
    expect(said("confirm", null)).toBe("unclear");
    expect(said("cancel", 0.1)).toBe("no");
  });
});

describe("spoken replies", () => {
  const response = (r: Partial<PlanResponse>): PlanResponse => ({
    sessionId: "s",
    reply: "Here's the trip.",
    source: "ai",
    steps: [],
    ...r,
  });
  const proposal = (p: Partial<TripProposal> = {}) =>
    ({
      id: "p",
      title: "Signal Hill",
      status: "pending",
      dwellMinutes: 15,
      route: { durationSeconds: 3_960 },
      ...p,
    }) as TripProposal;

  it("keeps to two sentences, and St. John's isn't the end of one", () => {
    expect(firstSentences("In St. John's it's open. Go now. It's sunny. Bye.")).toBe(
      "In St. John's it's open. Go now.",
    );
    expect(firstSentences("No full stop")).toBe("No full stop");
  });

  it("doesn't read out the numbers of cited notes", () => {
    expect(spokenReply(response({ reply: "Your note says it's quiet [1]. Enjoy [1] [2]." }))).toBe(
      "Your note says it's quiet. Enjoy.",
    );
  });

  it("reads a trip with its time in words, then asks for a yes or no", () => {
    expect(spokenReply(response({ proposal: proposal() }))).toBe(
      "Here's the trip. About 1 hour 21 minutes in all. Say confirm or cancel.",
    );
  });

  it("reads what a change does instead of the reply", () => {
    const change = {
      tripId: "t",
      version: 1,
      next: 1,
      added: ["Harbour Fuel"],
      removed: ["Cafe"],
      reordered: false,
    };
    expect(spokenReply(response({ proposal: proposal({ change }) }))).toMatch(
      /^Adds Harbour Fuel\. Drops Cafe\. About/,
    );
  });

  it("reads a question's options by name, without addresses", () => {
    const options = ["Avalon Mall", "Village Mall"].map((name, i) => ({
      ref: `p${i}`,
      providerId: `x${i}`,
      provider: "google" as const,
      name,
      address: "48 Kenmount Road",
      lat: 47,
      lng: -52,
    }));
    const said = spokenReply(
      response({ reply: "Which mall?", clarification: { question: "Which mall?", options } }),
    );
    expect(said).toBe("Which mall? 1, Avalon Mall. 2, Village Mall.");
  });

  it("doesn't send a driver to the Directions form when the planner fails", () => {
    const said = spokenReply(
      response({ source: "fallback", reply: "I've put it into the Directions form." }),
    );
    expect(said).not.toContain("form");
  });
});

describe("driving speed", () => {
  const limits = { lockKmh: 10, windowMs: 8_000 };
  /** A fix every second, moving north at this speed. */
  const travel = (kmh: number, seconds: number, accuracyM: number | null = 10, m = still) => {
    let motion: Motion = m;
    for (let s = 0; s <= seconds; s++) {
      const lat = 47.56 + (kmh / 3.6) * s * (1 / 111_195);
      motion = addFix(motion, { lat, lng: -52.71 }, accuracyM, s * 1000, limits);
    }
    return motion;
  };

  it("notices a car, but not a walk", () => {
    expect(travel(40, 12).fastAt).toBe(12_000);
    expect(travel(5, 60).fastAt).toBeNull();
  });

  it("doesn't take a wandering position for movement", () => {
    let m = still;
    for (let s = 0; s < 60; s++)
      m = addFix(m, { lat: 47.56 + (s % 2) * 0.0003, lng: -52.71 }, 40, s * 1000, limits);
    expect(m.fastAt).toBeNull();
  });

  it("remembers when the car was last fast, once it stops", () => {
    const driving = travel(40, 12);
    const at = driving.fixes.at(-1)!;
    let m = driving;
    for (let s = 1; s <= 30; s++) m = addFix(m, at.position, 10, at.at + s * 1000, limits);
    expect(m.fastAt).toBeGreaterThanOrEqual(12_000);
    expect(m.fastAt).toBeLessThan(21_000);
  });
});

describe("listening", () => {
  afterEach(() => vi.unstubAllGlobals());

  class FakeRecognition {
    static last: FakeRecognition;
    lang = "";
    onresult: ((e: unknown) => void) | null = null;
    onerror: ((e: unknown) => void) | null = null;
    onend: (() => void) | null = null;
    start = vi.fn();
    stop = vi.fn();
    abort = vi.fn();
    constructor() {
      FakeRecognition.last = this;
    }
    says(transcript: string, confidence: number, isFinal: boolean) {
      this.onresult?.({ results: [Object.assign([{ transcript, confidence }], { isFinal })] });
    }
  }
  const handlers = () => ({
    onInterim: vi.fn(),
    onHeard: vi.fn(),
    onError: vi.fn(),
    onEnd: vi.fn(),
  });
  const begin = () => {
    vi.stubGlobal("SpeechRecognition", FakeRecognition);
    const h = handlers();
    return { h, session: listen("en-CA", h), r: FakeRecognition.last };
  };

  it("passes on the words as they come, then the final text once", () => {
    const { h, r } = begin();
    r.says("take me", 0, false);
    r.says(" take me home ", 0.9, true);
    r.says("again", 0.9, true);
    r.onend?.();
    expect(r.lang).toBe("en-CA");
    expect(h.onInterim).toHaveBeenCalledExactlyOnceWith("take me");
    expect(h.onHeard).toHaveBeenCalledExactlyOnceWith({ text: "take me home", confidence: 0.9 });
    expect(h.onError).not.toHaveBeenCalled();
    expect(h.onEnd).toHaveBeenCalledOnce();
  });

  it("treats a confidence of 0 as unknown", () => {
    const { h, r } = begin();
    r.says("confirm", 0, true);
    expect(h.onHeard).toHaveBeenCalledWith({ text: "confirm", confidence: null });
  });

  it("says why it didn't work: blocked, or nothing heard", () => {
    const blocked = begin();
    blocked.r.onerror?.({ error: "not-allowed" });
    blocked.r.onend?.();
    expect(blocked.h.onError).toHaveBeenCalledExactlyOnceWith("denied");

    const silent = begin();
    silent.r.onend?.();
    expect(silent.h.onError).toHaveBeenCalledExactlyOnceWith("nothing");
  });

  it("hears nothing after it's cancelled", () => {
    const { h, session, r } = begin();
    session.cancel();
    r.says("confirm", 0.9, true);
    r.onend?.();
    expect(r.abort).toHaveBeenCalled();
    expect(h.onHeard).not.toHaveBeenCalled();
    expect(h.onEnd).not.toHaveBeenCalled();
  });

  it("isn't offered where the browser can't do it", () => {
    expect(canListen()).toBe(false);
  });
});
