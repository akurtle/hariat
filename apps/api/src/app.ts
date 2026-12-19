import { CHAT_LIMITS, ChatRequest } from "@hariat/shared";
import express, { type ErrorRequestHandler, type Express } from "express";
import type { ChatHandler } from "./chat/service";

/** Anything that can tell us whether the database is reachable (kept abstract for tests). */
export interface HealthProbe {
  ping(): Promise<void>;
}

export function createApp({ db, chat }: { db?: HealthProbe; chat?: ChatHandler } = {}): Express {
  const app = express();

  app.post("/api/chat", express.json({ limit: CHAT_LIMITS.bodyMaxBytes }), async (req, res) => {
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
