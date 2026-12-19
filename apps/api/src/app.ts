import { randomUUID } from "node:crypto";
import cookieParser from "cookie-parser";
import cors from "cors";
import express, { type Express } from "express";
import helmet from "helmet";
import type { Logger } from "pino";
import { pinoHttp } from "pino-http";
import type { Config } from "./config";
import { AppError, createErrorHandler, notFoundHandler } from "./http/errors";
import { limiter, originGuard } from "./http/security";
import { httpSerializers } from "./observability/logger";

/** Anything that can tell us whether the database is reachable (kept abstract for tests). */
export interface HealthProbe {
  ping(): Promise<void>;
}

export interface AppDeps {
  config: Config;
  logger: Logger;
  db?: HealthProbe;
}

const REQUEST_ID = /^[A-Za-z0-9_-]{8,64}$/;
const startedAt = Date.now();

export function createApp({ config, logger, db }: AppDeps): Express {
  const app = express();

  app.disable("x-powered-by");
  app.set("trust proxy", false);

  app.use(
    pinoHttp({
      logger,
      serializers: httpSerializers,
      genReqId: (req, res) => {
        const incoming = req.headers["x-request-id"];
        const id =
          typeof incoming === "string" && REQUEST_ID.test(incoming) ? incoming : randomUUID();
        res.setHeader("X-Request-Id", id);
        return id;
      },
      autoLogging: { ignore: (req) => req.url === "/api/health" },
    }),
  );
  app.use(helmet());
  app.use(originGuard([config.WEB_ORIGIN]));
  app.use(cors({ origin: config.WEB_ORIGIN, credentials: true }));
  app.use(limiter({ windowMs: 60_000, limit: 300, keyPrefix: "global" }));
  app.use(express.json({ limit: "32kb" }));
  app.use(cookieParser());

  // Liveness: the process is up.
  app.get("/api/health", (_req, res) => {
    res.json({ ok: true, uptimeS: Math.round((Date.now() - startedAt) / 1000) });
  });

  // Readiness: dependencies are reachable.
  app.get("/api/health/ready", async (_req, res) => {
    if (!db) throw new AppError("SERVICE_UNAVAILABLE", "Database not configured.");
    try {
      await db.ping();
    } catch (cause) {
      throw new AppError("SERVICE_UNAVAILABLE", "Database unreachable.", { cause });
    }
    res.json({ ok: true, db: "up" });
  });

  app.use(notFoundHandler);
  app.use(createErrorHandler(logger));
  return app;
}
