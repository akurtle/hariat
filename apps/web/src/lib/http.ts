/** An error whose message is written for the person using the app. */
export class HttpError extends Error {
  constructor(
    message: string,
    readonly status?: number,
  ) {
    super(message);
    this.name = "HttpError";
  }
}

export interface PostOptions {
  timeoutMs: number;
  /** Cancels the request; it then rejects with the signal's AbortError, not an HttpError. */
  signal?: AbortSignal;
  /** Who is answering, for the error messages: "the assistant", "routing", … */
  service?: string;
  /** Extra request headers, such as Idempotency-Key. */
  headers?: Record<string, string>;
}

/** True when a request was cancelled on purpose (a newer one replaced it). */
export const isAbort = (err: unknown) => err instanceof DOMException && err.name === "AbortError";

/**
 * POST JSON and parse a JSON reply. Network failures, timeouts and error
 * statuses all become an HttpError with a readable message (the API's own
 * `error` text when it sends one).
 */
export function postJson<T>(url: string, body: unknown, opts: PostOptions): Promise<T> {
  return requestJson<T>("POST", url, body, opts);
}

/**
 * Any method, same error handling as postJson. GET and DELETE send no body;
 * a 204 reply resolves with undefined.
 */
export async function requestJson<T>(
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE",
  url: string,
  body: unknown,
  opts: PostOptions,
): Promise<T> {
  const service = opts.service ?? "the assistant";
  const timeout = AbortSignal.timeout(opts.timeoutMs);
  let res: Response;
  try {
    res = await fetch(url, {
      method,
      headers: {
        ...opts.headers,
        ...(body !== undefined && { "Content-Type": "application/json" }),
      },
      ...(body !== undefined && { body: JSON.stringify(body) }),
      signal: opts.signal ? AbortSignal.any([timeout, opts.signal]) : timeout,
    });
  } catch (err) {
    if (opts.signal?.aborted) throw err;
    const timedOut = err instanceof DOMException && err.name === "TimeoutError";
    throw new HttpError(
      timedOut
        ? `${capitalize(service)} took too long to answer. Try again.`
        : `Can't reach ${service}. Check that the API is running, then try again.`,
    );
  }

  if (!res.ok) throw await errorOf(res, service);
  if (res.status === 204) return undefined as T;
  return (await res.json()) as T;
}

const unauthorized = new Set<() => void>();
/** Calls `listener` whenever the API answers 401: not signed in, or not any more. */
export function onUnauthorized(listener: () => void): () => void {
  unauthorized.add(listener);
  return () => void unauthorized.delete(listener);
}

/** The API's own error text when it sends one, else a readable default. */
async function errorOf(res: Response, service: string): Promise<HttpError> {
  if (res.status === 401) for (const listener of unauthorized) listener();
  const data = (await res.json().catch(() => null)) as { error?: unknown } | null;
  const message =
    typeof data?.error === "string"
      ? data.error
      : `${capitalize(service)} returned an error (${res.status}). Try again.`;
  return new HttpError(message, res.status);
}

/**
 * POST JSON and read a newline-delimited JSON stream back, calling `onLine` for
 * each line as it arrives. Resolves when the stream ends. A server that answers
 * with plain JSON instead (no stream) gives that one object as the only line.
 * Errors are handled as in postJson; the timeout covers the whole stream.
 */
export async function postStream(
  url: string,
  body: unknown,
  onLine: (line: unknown) => void,
  opts: PostOptions,
): Promise<void> {
  const service = opts.service ?? "the assistant";
  const timeout = AbortSignal.timeout(opts.timeoutMs);
  const signal = opts.signal ? AbortSignal.any([timeout, opts.signal]) : timeout;
  const failed = (err: unknown): never => {
    if (opts.signal?.aborted) throw err;
    const timedOut =
      timeout.aborted || (err instanceof DOMException && err.name === "TimeoutError");
    throw new HttpError(
      timedOut
        ? `${capitalize(service)} took too long to answer. Try again.`
        : `Can't reach ${service}. Check that the API is running, then try again.`,
    );
  };

  let res: Response;
  try {
    res = await fetch(url, {
      method: "POST",
      headers: { ...opts.headers, "Content-Type": "application/json", Accept: NDJSON },
      body: JSON.stringify(body),
      signal,
    });
  } catch (err) {
    return failed(err);
  }
  if (!res.ok) throw await errorOf(res, service);
  if (!res.headers.get("Content-Type")?.includes(NDJSON) || !res.body) {
    onLine(await res.json());
    return;
  }

  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = "";
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += value;
      let newline = buffer.indexOf("\n");
      while (newline >= 0) {
        const line = buffer.slice(0, newline).trim();
        buffer = buffer.slice(newline + 1);
        if (line) onLine(JSON.parse(line));
        newline = buffer.indexOf("\n");
      }
    }
  } catch (err) {
    void reader.cancel().catch(() => {});
    if (err instanceof SyntaxError || err instanceof HttpError) throw err;
    return failed(err);
  }
  if (buffer.trim()) onLine(JSON.parse(buffer));
}

const NDJSON = "application/x-ndjson";

const capitalize = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
