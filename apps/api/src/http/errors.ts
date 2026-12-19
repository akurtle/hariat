import type { ErrorRequestHandler, RequestHandler } from "express";
import type { Logger } from "pino";

export type ErrorCode =
  | "VALIDATION_FAILED"
  | "UNAUTHENTICATED"
  | "FORBIDDEN"
  | "NOT_FOUND"
  | "CONFLICT_IDEMPOTENCY"
  | "GONE"
  | "PAYLOAD_TOO_LARGE"
  | "RATE_LIMITED"
  | "AI_TIMEOUT"
  | "AI_BUDGET_EXCEEDED"
  | "ROUTING_UNAVAILABLE"
  | "PROVIDER_MALFORMED"
  | "SERVICE_UNAVAILABLE"
  | "INTERNAL";

const DEFAULT_STATUS: Record<ErrorCode, number> = {
  VALIDATION_FAILED: 400,
  UNAUTHENTICATED: 401,
  FORBIDDEN: 403,
  NOT_FOUND: 404,
  CONFLICT_IDEMPOTENCY: 409,
  GONE: 410,
  PAYLOAD_TOO_LARGE: 413,
  RATE_LIMITED: 429,
  AI_TIMEOUT: 504,
  AI_BUDGET_EXCEEDED: 429,
  ROUTING_UNAVAILABLE: 502,
  PROVIDER_MALFORMED: 502,
  SERVICE_UNAVAILABLE: 503,
  INTERNAL: 500,
};

const DEFAULT_RETRYABLE: Partial<Record<ErrorCode, boolean>> = {
  RATE_LIMITED: true,
  AI_TIMEOUT: true,
  ROUTING_UNAVAILABLE: true,
  SERVICE_UNAVAILABLE: true,
};

export interface ErrorBody {
  error: {
    code: ErrorCode;
    message: string;
    retryable: boolean;
    details?: unknown;
    requestId?: string;
  };
}

/** An error that is safe to show to the client: code + human message (+ optional details). */
export class AppError extends Error {
  readonly status: number;
  readonly retryable: boolean;

  constructor(
    readonly code: ErrorCode,
    message: string,
    opts: { status?: number; retryable?: boolean; details?: unknown; cause?: unknown } = {},
  ) {
    super(message, { cause: opts.cause });
    this.name = "AppError";
    this.status = opts.status ?? DEFAULT_STATUS[code];
    this.retryable = opts.retryable ?? DEFAULT_RETRYABLE[code] ?? false;
    this.details = opts.details;
  }

  readonly details: unknown;
}

/** Errors thrown by express.json() (body-parser) carry a `type` string. */
function fromBodyParser(err: unknown): AppError | undefined {
  if (typeof err !== "object" || err === null || !("type" in err)) return undefined;
  switch ((err as { type: unknown }).type) {
    case "entity.too.large":
      return new AppError("PAYLOAD_TOO_LARGE", "Request body is too large.");
    case "entity.parse.failed":
      return new AppError("VALIDATION_FAILED", "Request body is not valid JSON.");
    case "encoding.unsupported":
    case "charset.unsupported":
      return new AppError("VALIDATION_FAILED", "Unsupported request encoding.");
    default:
      return undefined;
  }
}

export const notFoundHandler: RequestHandler = (_req, _res, next) => {
  next(new AppError("NOT_FOUND", "Route not found."));
};

export function createErrorHandler(logger: Logger): ErrorRequestHandler {
  return (err, req, res, _next) => {
    const known = err instanceof AppError ? err : fromBodyParser(err);
    const appError = known ?? new AppError("INTERNAL", "Something went wrong. Please try again.");

    // Unknown errors are logged in full server-side but never leaked to the client.
    if (!known) {
      (req.log ?? logger).error({ err }, "unhandled error");
    } else if (appError.status >= 500) {
      (req.log ?? logger).warn({ code: appError.code, err: appError.cause }, appError.message);
    }

    const body: ErrorBody = {
      error: {
        code: appError.code,
        message: appError.message,
        retryable: appError.retryable,
        ...(appError.details !== undefined && { details: appError.details }),
        ...(req.id !== undefined && { requestId: String(req.id) }),
      },
    };
    if (res.headersSent) return;
    res.status(appError.status).json(body);
  };
}
