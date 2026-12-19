import { CHAT_LIMITS, ChatRequest } from "@hariat/shared";
import express, { type ErrorRequestHandler, type Express } from "express";
import { rateLimit } from "express-rate-limit";
import type { ChatHandler } from "./chat/service";

/** Anything that can tell us whether the database is reachable (kept abstract for tests). */
export interface HealthProbe {
  ping(): Promise<void>;
}

export interface RateLimitOptions {
  windowMs: number;
  /** Requests allowed per client IP per window. */
  limit: number;
}

export interface AppDeps {
  db?: HealthProbe;
  chat?: ChatHandler;
  /** Caps /api/chat per client: each request can spend AI and geocoder quota. */
  chatRateLimit?: RateLimitOptions;
  /** Express "trust proxy" value; set only when a known proxy sets X-Forwarded-For. */
  trustProxy?: boolean | number;
}

export function createApp({ db, chat, chatRateLimit, trustProxy = false }: AppDeps = {}): Express {
  const app = express();
  app.set("trust proxy", trustProxy);

  const chatLimiter = chatRateLimit
    ? rateLimit({
        windowMs: chatRateLimit.windowMs,
        limit: chatRateLimit.limit,
        standardHeaders: "draft-8",
        legacyHeaders: false,
        handler: (_req, res) => {
          res.status(429).json({ error: "Too many requests. Wait a minute, then try again." });
        },
      })
    : (_req: unknown, _res: unknown, next: () => void) => next();

  const parseBody = express.json({ limit: CHAT_LIMITS.bodyMaxBytes });
  app.post("/api/chat", chatLimiter, parseBody, async (req, res) => {
    const input = ChatRequest.safeParse(req.body);
    if (!input.success) {
      res.status(400).json({
        error: `Send a message between 1 and ${CHAT_LIMITS.messageMaxChars} characters.`,
      });
      return;
    }
    if (!chat) {
      res.status(503).json({ error: "Chat is not configured." });
      return;
    }
    res.json(await chat(input.data));
  });

  app.get("/api/health", (_req, res) => {
    res.json({ ok: true });
  });

  app.get("/api/health/ready", async (_req, res) => {
    try {
      if (!db) throw new Error("no database configured");
      await db.ping();
      res.json({ ok: true, db: "up" });
    } catch {
      res.status(503).json({ ok: false, db: "down" });
    }
  });

  app.use((_req, res) => {
    res.status(404).json({ error: "Not found" });
  });

  const onError: ErrorRequestHandler = (err, _req, res, _next) => {
    const status = typeof err?.status === "number" ? err.status : 500;
    if (status >= 500) console.error(err);
    res.status(status).json({ error: status >= 500 ? "Internal error" : err.message });
  };
  app.use(onError);

  return app;
}
