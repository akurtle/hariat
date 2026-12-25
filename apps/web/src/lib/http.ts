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
  method: "GET" | "POST" | "PATCH" | "DELETE",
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

  if (!res.ok) {
    const data = (await res.json().catch(() => null)) as { error?: unknown } | null;
    const message =
      typeof data?.error === "string"
        ? data.error
        : `${capitalize(service)} returned an error (${res.status}). Try again.`;
    throw new HttpError(message, res.status);
  }
  if (res.status === 204) return undefined as T;
  return (await res.json()) as T;
}

const capitalize = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
