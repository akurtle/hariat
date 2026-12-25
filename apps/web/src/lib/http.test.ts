import { afterEach, describe, expect, it, vi } from "vitest";
import { HttpError, postJson, postStream, requestJson } from "./http";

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

/** A response whose body arrives in the given chunks. */
function streamed(chunks: string[], contentType = "application/x-ndjson") {
  const body = new ReadableStream<Uint8Array>({
    start(c) {
      for (const chunk of chunks) c.enqueue(new TextEncoder().encode(chunk));
      c.close();
    },
  });
  vi.stubGlobal(
    "fetch",
    vi.fn(
      async () => new Response(body, { status: 200, headers: { "Content-Type": contentType } }),
    ),
  );
}

describe("postStream", () => {
  it("reads one JSON line at a time, even split across chunks", async () => {
    streamed(['{"a":1}\n{"b"', ':2}\n\n{"c":3}']);
    const lines: unknown[] = [];
    await postStream("/x", {}, (l) => lines.push(l), { timeoutMs: 1000 });
    expect(lines).toEqual([{ a: 1 }, { b: 2 }, { c: 3 }]);
  });

  it("asks for the stream and treats a plain JSON answer as its only line", async () => {
    stubFetch(200, { reply: "hi" });
    const lines: unknown[] = [];
    await postStream("/x", {}, (l) => lines.push(l), { timeoutMs: 1000 });
    expect(lines).toEqual([{ reply: "hi" }]);
    expect(sentHeaders(fetch as unknown as ReturnType<typeof stubFetch>)).toMatchObject({
      Accept: "application/x-ndjson",
    });
  });

  it("stops at an error a line raises", async () => {
    streamed(['{"type":"error"}\n{"never":true}\n']);
    const lines: unknown[] = [];
    const reading = postStream(
      "/x",
      {},
      (l) => {
        lines.push(l);
        throw new HttpError("Still working on your last message.", 409);
      },
      { timeoutMs: 1000 },
    );
    await expect(reading).rejects.toMatchObject({ status: 409 });
    expect(lines).toHaveLength(1);
  });

  it("uses the API's error text when the request is refused before streaming", async () => {
    stubFetch(429, { error: "Too many requests. Wait a minute, then try again." });
    await expect(postStream("/x", {}, () => {}, { timeoutMs: 1000 })).rejects.toMatchObject({
      message: "Too many requests. Wait a minute, then try again.",
    });
  });
});
