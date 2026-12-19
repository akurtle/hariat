import { pino, type DestinationStream, type Logger } from "pino";
import type { Config } from "../config";
import { createRedactor } from "./redact";

/**
 * Request/response serializers for pino-http. They must be passed to pinoHttp() itself:
 * pino-http replaces the logger's own req/res serializers with its defaults, which would
 * log the full URL (query strings can hold addresses), all headers (cookies) and the client IP.
 * With wrapSerializers (the pino-http default) `req` here is pino-http's serialized request.
 */
export const httpSerializers = {
  req: (req: { id?: unknown; method?: string; url?: string }) => ({
    id: req.id,
    method: req.method,
    path: req.url?.split("?")[0],
  }),
  // pino-http's pre-serialized res reports statusCode=null until headers are flushed; read the raw one.
  res: (res: { statusCode?: number | null; raw?: { statusCode?: number } }) => ({
    statusCode: res.raw?.statusCode ?? res.statusCode,
  }),
};

export interface LoggerOptions {
  /** Test hook: write JSON lines here instead of stdout (disables pretty printing). */
  destination?: DestinationStream;
  level?: string;
}

/**
 * Structured JSON logger. Every log object passes through the PII redactor.
 * Note: pino applies `formatters.log` before serializers, so serializers must emit
 * already-minimal objects (see httpSerializers).
 */
export function createLogger(config: Config, opts: LoggerOptions = {}): Logger {
  const redact = createRedactor({
    salt: config.SESSION_SECRET,
    traceContent: config.TRACE_CONTENT,
  });
  const pretty = config.NODE_ENV === "development" && !opts.destination;

  const options = {
    level: opts.level ?? (config.NODE_ENV === "test" ? "silent" : config.LOG_LEVEL),
    base: { service: "hariat-api" },
    formatters: {
      log: (object: Record<string, unknown>) => redact(object) as Record<string, unknown>,
    },
    serializers: { ...httpSerializers, err: pino.stdSerializers.err },
    ...(pretty && {
      transport: {
        target: "pino-pretty",
        options: { singleLine: true, translateTime: "SYS:HH:MM:ss" },
      },
    }),
  };
  return opts.destination ? pino(options, opts.destination) : pino(options);
}
