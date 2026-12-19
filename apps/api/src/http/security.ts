import type { RequestHandler } from "express";
import { rateLimit } from "express-rate-limit";
import { AppError } from "./errors";

/**
 * Reject cross-origin browser requests. Browsers always send `Origin` on cross-origin
 * and on state-changing requests, so this complements SameSite cookies as a CSRF defense.
 * Requests with no Origin (curl, server-to-server, same-origin GET) pass through:
 * they are still subject to authentication.
 */
export function originGuard(allowedOrigins: readonly string[]): RequestHandler {
  const allowed = new Set(allowedOrigins);
  return (req, _res, next) => {
    const origin = req.headers.origin;
    if (origin === undefined || allowed.has(origin)) return next();
    next(new AppError("FORBIDDEN", "Origin not allowed."));
  };
}

/** Standard limiter that answers with our error envelope instead of plain text. */
export function limiter(opts: {
  windowMs: number;
  limit: number;
  keyPrefix: string;
}): RequestHandler {
  return rateLimit({
    windowMs: opts.windowMs,
    limit: opts.limit,
    standardHeaders: "draft-8",
    legacyHeaders: false,
    identifier: opts.keyPrefix,
    handler: (_req, _res, next) => {
      next(
        new AppError("RATE_LIMITED", "Too many requests. Please slow down and try again shortly."),
      );
    },
  });
}
