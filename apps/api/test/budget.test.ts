import { describe, expect, it, vi } from "vitest";
import {
  billable,
  createMemoryUsageStore,
  createTokenBudget,
  type TokenBudget,
} from "../src/ai/budget";
import { createChatHandler } from "../src/chat/service";
import { createPlanner } from "../src/planner/service";
import { SessionStore } from "../src/planner/session";
import type { PlannerModel } from "../src/planner/model";
import { EVAL_OPTIONS } from "../eval/harness";

const setup = (perUser = 100, perGuest = 50) => {
  let now = new Date("2026-12-27T23:00:00Z");
  const budget = createTokenBudget({
    perUser,
    perGuest,
    store: createMemoryUsageStore(),
    now: () => now,
  });
  return { budget, tomorrow: () => (now = new Date("2026-12-28T00:00:01Z")) };
};

describe("daily token budget", () => {
  it("counts everything but tokens read from the prompt cache", () => {
    const call = { tokensIn: 10, tokensOut: 5, cacheWriteTokens: 3, cacheReadTokens: 9_000 };
    expect(billable(call)).toBe(18);
    expect(billable({})).toBe(0);
  });

  it("is each person's own, and starts again at midnight UTC", async () => {
    const { budget, tomorrow } = setup();
    await budget.spend({ userId: "ada" }, 100);
    await budget.spend({ ip: "1.1.1.1" }, 50);
    expect(await budget.allows({ userId: "ada" })).toBe(false);
    expect(await budget.allows({ userId: "bob" })).toBe(true);
    expect(await budget.allows({ ip: "1.1.1.1" })).toBe(false);
    expect(await budget.allows({ ip: "2.2.2.2" })).toBe(true);
    // Signed in, the address doesn't matter.
    expect(await budget.allows({ userId: "bob", ip: "1.1.1.1" })).toBe(true);
    // A new guest account doesn't bring a new budget.
    expect(await budget.allows({ userId: "g1", guest: true, ip: "1.1.1.1" })).toBe(false);
    await budget.spend({ userId: "g2", guest: true, ip: "3.3.3.3" }, 50);
    expect(await budget.allows({ userId: "g3", guest: true, ip: "3.3.3.3" })).toBe(false);
    tomorrow();
    expect(await budget.allows({ userId: "ada" })).toBe(true);
    expect(await budget.allows({ ip: "1.1.1.1" })).toBe(true);
  });

  it("is off at 0", async () => {
    const { budget } = setup(0, 0);
    await budget.spend({ userId: "ada" }, 1e9);
    await budget.spend({}, 1e9);
    expect(await budget.allows({ userId: "ada" })).toBe(true);
    expect(await budget.allows({})).toBe(true);
  });
});

/** A model that answers with one line, for 60 tokens. */
const model = () =>
  vi.fn<PlannerModel>(
    async () =>
      ({
        model: "scripted",
        content: [{ type: "text", text: "Where to?", citations: null }],
        stop_reason: "end_turn",
        usage: { input_tokens: 50, output_tokens: 10, cache_read_input_tokens: 5_000 },
      }) as never,
  );
const plannerWith = (m: PlannerModel, budget: TokenBudget) =>
  createPlanner({
    model: m,
    budget,
    sessions: new SessionStore({ ttlMs: 60_000, maxSessions: 10 }),
    geocode: async () => [],
    options: { ...EVAL_OPTIONS, faults: {} },
  });

describe("a turn past the budget", () => {
  it("calls no model and opens the Directions form, for that person only", async () => {
    const m = model();
    const planner = plannerWith(m, setup().budget);
    const ask = (userId: string) => planner.turn({ message: "Take me to Signal Hill" }, { userId });
    expect((await ask("ada")).source).toBe("ai"); // 60 of 100
    const second = await ask("ada"); // 120: the turn that crosses it still finishes
    expect(second.source).toBe("ai");
    const third = await ask("ada");
    expect(third).toMatchObject({ source: "fallback", fallbackReason: "budget" });
    expect(third.reply).toMatch(/tomorrow/);
    expect(third.prefill?.length).toBeGreaterThan(0);
    expect(m).toHaveBeenCalledTimes(2);
    expect((await ask("bob")).source).toBe("ai");
    // The conversation isn't left busy.
    const again = await planner.turn(
      { message: "Hi", sessionId: third.sessionId },
      { userId: "ada" },
    );
    expect(again.fallbackReason).toBe("budget");
  });

  it("still plans when the count can't be read or written", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const down = () => Promise.reject(new Error("db down"));
    const planner = plannerWith(model(), { allows: down, spend: down });
    expect((await planner.turn({ message: "Hi" }, { userId: "ada" })).source).toBe("ai");
    warn.mockRestore();
  });

  it("covers /api/chat's parser too", async () => {
    const parse = vi.fn(async () => ({
      reply: "",
      queries: [],
      source: "ai" as const,
      usage: { model: "m", tokensIn: 40, tokensOut: 20 },
    }));
    const overBudget = vi.fn(async () => ({
      reply: "",
      queries: [],
      source: "basic" as const,
      fallbackReason: "budget" as const,
    }));
    const chat = createChatHandler({
      parse,
      geocode: async () => [],
      budget: { tokens: setup().budget, overBudget },
    });
    const req = { message: "coffee", history: [] };
    expect((await chat(req, { ip: "1.1.1.1" })).source).toBe("ai");
    expect((await chat(req, { ip: "1.1.1.1" })).fallbackReason).toBe("budget");
    expect(parse).toHaveBeenCalledOnce();
  });
});
