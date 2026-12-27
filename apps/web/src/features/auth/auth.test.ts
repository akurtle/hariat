import { afterEach, describe, expect, it, vi } from "vitest";
import { listTrips } from "@/features/trips/api";
import { onUnauthorized } from "@/lib/http";
import { deleteAccount, signIn } from "./api";

const answer = (status: number, body: unknown) =>
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response(status === 204 ? null : JSON.stringify(body), { status })),
  );
afterEach(() => vi.unstubAllGlobals());

describe("a sign-in that ended", () => {
  it("is noticed by whichever request finds out, until nobody listens", async () => {
    const heard = vi.fn();
    const stop = onUnauthorized(heard);
    answer(401, { error: "Sign in to see your saved trips." });
    await expect(listTrips()).rejects.toMatchObject({
      status: 401,
      message: "Sign in to see your saved trips.",
    });
    expect(heard).toHaveBeenCalledOnce();
    // Other failures say nothing about who is signed in.
    answer(403, { error: "That password isn't right. Nothing was deleted." });
    await expect(deleteAccount("x")).rejects.toMatchObject({ status: 403 });
    answer(503, {});
    await expect(listTrips()).rejects.toMatchObject({ status: 503 });
    expect(heard).toHaveBeenCalledOnce();
    stop();
    answer(401, {});
    await expect(signIn({ email: "a@example.com", password: "x" })).rejects.toThrow();
    expect(heard).toHaveBeenCalledOnce();
  });
});
