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

/**
 * POST JSON and parse a JSON reply. Network failures, timeouts and error
 * statuses all become an HttpError with a readable message (the API's own
 * `error` text when it sends one).
 */
export async function postJson<T>(url: string, body: unknown, timeoutMs: number): Promise<T> {
  let res: Response;
  try {
    res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (err) {
    const timedOut = err instanceof DOMException && err.name === "TimeoutError";
    throw new HttpError(
      timedOut
        ? "The assistant took too long to answer. Try again."
        : "Can't reach the assistant. Check that the API is running, then try again.",
    );
  }

  if (!res.ok) {
    const data = (await res.json().catch(() => null)) as { error?: unknown } | null;
    const message =
      typeof data?.error === "string"
        ? data.error
        : `The assistant returned an error (${res.status}). Try again.`;
    throw new HttpError(message, res.status);
  }
  return (await res.json()) as T;
}
