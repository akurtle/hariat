import { afterEach, describe, expect, it, vi } from "vitest";
import { postJson, requestJson } from "./http";

function stubFetch(status = 200, body: unknown = { ok: true }) {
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

const sentHeaders = (fetchMock: ReturnType<typeof stubFetch>) =>
  (fetchMock.mock.calls[0] as unknown as [string, RequestInit])[1].headers as Record<
    string,
    string
  >;

afterEach(() => vi.unstubAllGlobals());

describe("http", () => {
  it("sends extra headers alongside the JSON content type", async () => {
    const fetchMock = stubFetch();
    await postJson(
      "/x",
      { a: 1 },
      { timeoutMs: 1000, headers: { "Idempotency-Key": "k-1234567" } },
    );
    expect(sentHeaders(fetchMock)).toEqual({
      "Idempotency-Key": "k-1234567",
      "Content-Type": "application/json",
    });
  });

  it("sends no content type without a body", async () => {
    const fetchMock = stubFetch(204);
    await requestJson("DELETE", "/x", undefined, { timeoutMs: 1000 });
    expect(sentHeaders(fetchMock)).toEqual({});
  });

  it("uses the API's error text", async () => {
    stubFetch(409, { error: "That key was used for another request." });
    await expect(postJson("/x", {}, { timeoutMs: 1000 })).rejects.toMatchObject({
      message: "That key was used for another request.",
      status: 409,
    });
  });
});
