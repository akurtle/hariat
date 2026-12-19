import { describe, expect, it } from "vitest";
import { createRedactor, roundCoord } from "../src/observability/redact";

const redact = createRedactor({ salt: "pepper" });

describe("redact", () => {
  it("rounds coordinates to 2 decimals (~1 km)", () => {
    expect(roundCoord(47.561534)).toBe(47.56);
    expect(redact({ lat: 47.561534, lng: -52.712577, speed: 13.37 })).toEqual({
      lat: 47.56,
      lng: -52.71,
      speed: 13.37, // non-coordinate numbers untouched
    });
  });

  it("hashes identifiers deterministically and case-insensitively, with the salt", () => {
    const a = redact({ email: "Demo@Example.com" }) as { email: string };
    const b = redact({ email: "demo@example.com " }) as { email: string };
    const other = createRedactor({ salt: "different" })({ email: "demo@example.com" }) as {
      email: string;
    };
    expect(a.email).toMatch(/^h:[0-9a-f]{12}$/);
    expect(a.email).toBe(b.email);
    expect(other.email).not.toBe(a.email);
  });

  it("removes secrets regardless of key casing", () => {
    expect(
      redact({
        password: "p",
        Authorization: "Bearer x",
        cookie: "sid=1",
        apiKey: "k",
        "x-goog-api-key": "g",
      }),
    ).toEqual({
      password: "[REDACTED]",
      Authorization: "[REDACTED]",
      cookie: "[REDACTED]",
      apiKey: "[REDACTED]",
      "x-goog-api-key": "[REDACTED]",
    });
  });

  it("drops user free text and addresses unless traceContent is on", () => {
    const input = { text: "take me home to 12 Elm St", address: "12 Elm St" };
    expect(redact(input)).toEqual({ text: "[TEXT len=25]", address: "[TEXT len=9]" });
    expect(createRedactor({ salt: "s", traceContent: true })(input)).toEqual(input);
  });

  it("scrubs email addresses embedded in other strings", () => {
    expect(redact({ msg: "contact demo@example.com now" })).toEqual({ msg: "contact [email] now" });
  });

  it("walks nested objects and arrays, and survives cycles", () => {
    const cyclic: Record<string, unknown> = {
      stops: [{ lat: 1.23456, lng: 2.34567 }],
      user: { email: "a@b.co" },
    };
    cyclic.self = cyclic;
    const out = redact(cyclic) as Record<string, unknown>;
    expect(out.stops).toEqual([{ lat: 1.23, lng: 2.35 }]);
    expect((out.user as { email: string }).email).toMatch(/^h:/);
    expect(out.self).toBe("[Circular]");
  });

  it("does not mutate its input", () => {
    const input = { lat: 47.561534, password: "p" };
    redact(input);
    expect(input).toEqual({ lat: 47.561534, password: "p" });
  });

  it("redacts inside Error messages", () => {
    const out = redact({ err: new Error("bad login for demo@example.com") }) as {
      err: { message: string };
    };
    expect(out.err.message).toBe("bad login for [email]");
  });
});
