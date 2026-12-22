import {
  CHAT_LIMITS,
  ChatRequest,
  PLACE_SEARCH_LIMITS,
  PlaceSearchRequest,
  ROUTE_LIMITS,
  RouteRequest,
  type PlaceSearchResponse,
} from "@hariat/shared";
import express, { type ErrorRequestHandler, type Express, type RequestHandler } from "express";
import { rateLimit } from "express-rate-limit";
import type { Geocoder } from "./chat/geocode";
import type { ChatHandler } from "./chat/service";
import { RoutingError, type RoutingErrorKind, type Router } from "./routing/types";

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
  /** Place search for the From/To form. The same geocoder the chat uses. */
  geocode?: Geocoder;
  /** Caps /api/places/search per client: the form searches as the user types. */
  placesRateLimit?: RateLimitOptions;
  route?: Router;
  /** Caps /api/route per client: each request is a billed Routes API call. */
  routeRateLimit?: RateLimitOptions;
  /** Express "trust proxy" value; set only when a known proxy sets X-Forwarded-For. */
  trustProxy?: boolean | number;
}

/** What the user sees for each routing failure. Details stay in the server log. */
const ROUTING_ERRORS: Record<RoutingErrorKind, { status: number; error: string }> = {
  no_route: { status: 422, error: "No route found between these stops." },
  bad_request: { status: 422, error: "The routing service couldn't use these stops." },
  timeout: { status: 504, error: "The routing service took too long. Try again." },
  quota: { status: 503, error: "Routing is busy right now. Try again in a minute." },
  auth: { status: 503, error: "Routing isn't available right now." },
  upstream: { status: 502, error: "The routing service isn't responding. Try again in a moment." },
};

function limiter(opts: RateLimitOptions | undefined): RequestHandler {
  if (!opts) return (_req, _res, next) => next();
  return rateLimit({
    windowMs: opts.windowMs,
    limit: opts.limit,
    standardHeaders: "draft-8",
    legacyHeaders: false,
    handler: (_req, res) => {
      res.status(429).json({ error: "Too many requests. Wait a minute, then try again." });
    },
  });
}

export function createApp({
  db,
  chat,
  chatRateLimit,
  geocode,
  placesRateLimit,
  route,
  routeRateLimit,
  trustProxy = false,
}: AppDeps = {}): Express {
  const app = express();
  app.set("trust proxy", trustProxy);

  const parseChatBody = express.json({ limit: CHAT_LIMITS.bodyMaxBytes });
  app.post("/api/chat", limiter(chatRateLimit), parseChatBody, async (req, res) => {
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

  const parsePlacesBody = express.json({ limit: PLACE_SEARCH_LIMITS.bodyMaxBytes });
  app.post("/api/places/search", limiter(placesRateLimit), parsePlacesBody, async (req, res) => {
    const input = PlaceSearchRequest.safeParse(req.body);
    if (!input.success) {
      res.status(400).json({
        error: `Type ${PLACE_SEARCH_LIMITS.queryMinChars} to ${PLACE_SEARCH_LIMITS.queryMaxChars} characters to search.`,
      });
      return;
    }
    if (!geocode) {
      res.status(503).json({ error: "Place search is not configured." });
      return;
    }
    let places: PlaceSearchResponse["places"];
    try {
      places = await geocode(input.data.query, input.data.near);
    } catch (err) {
      // The message can carry upstream detail; log only the error's type.
      console.warn(`place search failed (${(err as Error).name})`);
      res.status(502).json({ error: "Place search isn't responding. Try again in a moment." });
      return;
    }
    res.json({ places } satisfies PlaceSearchResponse);
  });

  const parseRouteBody = express.json({ limit: ROUTE_LIMITS.bodyMaxBytes });
  app.post("/api/route", limiter(routeRateLimit), parseRouteBody, async (req, res) => {
    const input = RouteRequest.safeParse(req.body);
    if (!input.success) {
      res.status(400).json({
        error: `Send 2 to ${ROUTE_LIMITS.stopsMax} stops as {lat, lng}, and a mode of drive, walk or bicycle.`,
      });
      return;
    }
    if (!route) {
      res.status(503).json({ error: "Routing is not configured." });
      return;
    }
    try {
      res.json(await route(input.data));
    } catch (err) {
      if (!(err instanceof RoutingError)) throw err;
      const { status, error } = ROUTING_ERRORS[err.kind];
      res.status(status).json({ error });
    }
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
