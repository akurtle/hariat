import type { RequestHandler } from "express";
import helmet from "helmet";

/**
 * Response headers for the API. It only ever answers JSON, so its policy allows nothing at
 * all: a response opened as a page can't run a script, load anything or be framed. The web
 * app's own page policy is in apps/web/vite.config.ts.
 */
export function apiHeaders(): RequestHandler {
  return helmet({
    contentSecurityPolicy: {
      useDefaults: false,
      directives: {
        defaultSrc: ["'none'"],
        baseUri: ["'none'"],
        formAction: ["'none'"],
        frameAncestors: ["'none'"],
      },
    },
    referrerPolicy: { policy: "no-referrer" },
    xFrameOptions: { action: "deny" },
  });
}

const READS: ReadonlySet<string> = new Set(["GET", "HEAD", "OPTIONS"]);

/**
 * Refuses a write another website asks a visitor's browser to make (CSRF). A browser always
 * sends Origin with such a request, and a page can't fake it. A request with neither header
 * isn't from a web page (curl, a test), so it carries nobody's cookies and is let through.
 */
export function sameOriginWrites(webOrigin: string): RequestHandler {
  const allowed = new URL(webOrigin).origin;
  return (req, res, next) => {
    if (READS.has(req.method)) return next();
    const origin = req.get("Origin");
    const site = req.get("Sec-Fetch-Site");
    const ok = origin !== undefined ? origin === allowed : !site || site === "same-origin";
    if (ok) return next();
    res.status(403).json({ error: "This request came from another site, so it was refused." });
  };
}

/**
 * An unexpected error for the log: its class, its code and where it was thrown. Not its
 * message: a failed query's message holds the query's values, which can be names and places.
 */
export function errorForLog(err: unknown): string {
  if (!(err instanceof Error)) return `non-error thrown (${typeof err})`;
  const { cause } = err as { cause?: unknown };
  const code = (e: unknown) => {
    const c = (e as { code?: unknown } | undefined)?.code;
    return typeof c === "string" && /^[A-Za-z0-9_]{1,40}$/.test(c) ? c : undefined;
  };
  const at = err.stack?.split("\n").find((l) => /^\s+at /.test(l));
  return [
    err.name,
    code(err) ?? code(cause),
    cause instanceof Error ? `caused by ${cause.name}` : undefined,
    at?.trim(),
  ]
    .filter(Boolean)
    .join(" · ");
}
