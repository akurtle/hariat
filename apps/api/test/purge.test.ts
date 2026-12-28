import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { schedulePurge, type PurgeResult } from "../src/jobs/purge";

const NONE: PurgeResult = { trips: 0, traces: 0, idempotencyKeys: 0, signIns: 0, guests: 0 };

// What it deletes is tested against Postgres, in db.int.test.ts.
describe("purge schedule", () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it("runs at start-up, then every interval, until stopped", async () => {
    const run = vi.fn(async () => NONE);
    const stop = schedulePurge({ intervalMs: 1_000, run, log: () => {} });
    expect(run).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(2_500);
    expect(run).toHaveBeenCalledTimes(3);
    stop();
    await vi.advanceTimersByTimeAsync(5_000);
    expect(run).toHaveBeenCalledTimes(3);
  });

  it("says what it deleted, and nothing when there was nothing", async () => {
    const log = vi.fn();
    const run = vi.fn(async () => NONE).mockResolvedValueOnce({ ...NONE, trips: 2, traces: 40 });
    const stop = schedulePurge({ intervalMs: 1_000, run, log });
    await vi.advanceTimersByTimeAsync(3_000);
    expect(log.mock.calls).toEqual([["purge: deleted 2 trips, 40 traces"]]);
    stop();
  });

  it("survives a failure and tries again", async () => {
    const log = vi.fn();
    const run = vi.fn(async () => NONE).mockRejectedValueOnce(new Error("connect ECONNREFUSED"));
    const stop = schedulePurge({ intervalMs: 1_000, run, log });
    await vi.advanceTimersByTimeAsync(1_000);
    expect(run).toHaveBeenCalledTimes(2);
    expect(log.mock.calls).toEqual([["purge failed (Error); it will try again"]]);
    stop();
  });

  it("doesn't start a second run while one is going", async () => {
    let finish = (_: PurgeResult) => {};
    const run = vi.fn(() => new Promise<PurgeResult>((r) => (finish = r)));
    const stop = schedulePurge({ intervalMs: 1_000, run, log: () => {} });
    await vi.advanceTimersByTimeAsync(3_000);
    expect(run).toHaveBeenCalledTimes(1);
    finish(NONE);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(run).toHaveBeenCalledTimes(2);
    stop();
  });

  it("is off with an interval of 0", () => {
    const run = vi.fn(async () => NONE);
    schedulePurge({ intervalMs: 0, run });
    expect(run).not.toHaveBeenCalled();
  });
});
