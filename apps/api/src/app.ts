import {
  CHAT_LIMITS,
  PLACE_NOTE_LIMITS,
  PlaceId,
  PlaceNoteUpdate,
  PREFERENCE_LIMITS,
  TRIP_LIMITS,
  ChatRequest,
  DISRUPTION_LIMITS,
  PLACE_SEARCH_LIMITS,
  PLAN_LIMITS,
  PlaceSearchRequest,
  PlanRequest,
  PreferenceKey,
  PreferenceSetting,
  PreferenceUpdate,
  ProposalAction,
  ROUTE_LIMITS,
  RerouteRequest,
  RouteRequest,
  RouteWatchRequest,
  SimDisruptionRequest,
  TripStatusUpdate,
  type PlaceSearchResponse,
  type PlanStreamEvent,
  type PlaceNoteList,
  type PreferenceList,
  type SavedTripList,
} from "@hariat/shared";
import express, { type ErrorRequestHandler, type Express, type RequestHandler } from "express";
import { rateLimit } from "express-rate-limit";
import { authRoutes, sessionToken } from "./auth/routes";
import type { Auth, User } from "./auth/service";
import type { Geocoder } from "./chat/geocode";
import type { ChatHandler } from "./chat/service";
import type { DisruptionStore } from "./disruptions/store";
import type { RouteWatch } from "./disruptions/watch";
import type { InspectStore } from "./inspect/store";
import { apiHeaders, errorForLog, sameOriginWrites } from "./http/security";
import { PlannerError, type Planner, type PlannerErrorKind } from "./planner/service";
import { RoutingError, type RoutingErrorKind, type Router } from "./routing/types";
import type { PlaceNoteStore } from "./notes/store";
import type { PreferenceStore } from "./preferences/store";
import type { TripStore } from "./trips/store";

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
  /** The AI trip planner (tool loop, proposals, confirmation). */
  planner?: Planner;
  /** Caps /api/plan per client: each turn can spend several model and tool calls. */
  planRateLimit?: RateLimitOptions;
  route?: Router;
  /** Caps /api/route per client: each request is a billed Routes API call. */
  routeRateLimit?: RateLimitOptions;
  /** The route for a running trip, checked for disruptions. Same limit as /api/route. */
  watch?: RouteWatch;
  /** Simulated disruptions (SIM_DISRUPTIONS=on). Left out, the endpoints don't exist. */
  simulate?: Pick<DisruptionStore, "addSimulated" | "clearSimulated">;
  /** The /traces page (TRACE_VIEWER=on). Left out, the endpoints don't exist. */
  inspect?: InspectStore;
  /** Accounts and sign-in. */
  auth?: Auth;
  /** Caps sign-in, sign-up and account deletion per client: password guesses. */
  authRateLimit?: RateLimitOptions;
  /** How long the session cookie lasts. */
  sessionMs?: number;
  /** Who a request without a sign-in acts for (DEMO_USER=on). Without it, they're a guest. */
  demoUser?: () => Promise<User>;
  /** One user's saved trips (the Trips tab). */
  trips?: (userId: string) => TripStore;
  /** Caps /api/trips per client, and confirming or rejecting a proposal (counted apart). */
  tripsRateLimit?: RateLimitOptions;
  /** One user's saved preferences (the settings panel), read by the planner too. */
  preferences?: (userId: string) => PreferenceStore;
  /** Also covers the notes about places, which sit in the same panel. */
  preferencesRateLimit?: RateLimitOptions;
  /** One user's own notes about places, read by the planner too. */
  placeNotes?: (userId: string) => PlaceNoteStore;
  /** The web app's address: browsers may only send writes from there. */
  webOrigin?: string;
  /** Express "trust proxy" value; set only when a known proxy sets X-Forwarded-For. */
  trustProxy?: boolean | number;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** What the user sees for each routing failure. Details stay in the server log. */
const ROUTING_ERRORS: Record<RoutingErrorKind, { status: number; error: string }> = {
  no_route: { status: 422, error: "No route found between these stops." },
  bad_request: { status: 422, error: "The routing service couldn't use these stops." },
  timeout: { status: 504, error: "The routing service took too long. Try again." },
  quota: { status: 503, error: "Routing is busy right now. Try again in a minute." },
  auth: { status: 503, error: "Routing isn't available right now." },
  upstream: { status: 502, error: "The routing service isn't responding. Try again in a moment." },
};

const PLANNER_ERRORS: Record<PlannerErrorKind, number> = {
  not_found: 404,
  busy: 409,
  expired: 410,
  already_resolved: 409,
  save_failed: 503,
  trip_changed: 409,
  idempotency_conflict: 409,
  // Never seen: the client closed the connection. 499 is nginx's "client closed request".
  cancelled: 499,
};

/** A client that asks for this gets the planner's turn as a stream of events. */
const NDJSON = "application/x-ndjson";

/** Client-chosen, 8 to 255 characters (the table's limit), no spaces. */
const IDEMPOTENCY_KEY = /^[A-Za-z0-9_:.-]{8,255}$/;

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
  planner,
  planRateLimit,
  auth,
  authRateLimit,
  sessionMs = 7 * 24 * 60 * 60_000,
  demoUser,
  route,
  routeRateLimit,
  watch,
  simulate,
  inspect,
  trips,
  tripsRateLimit,
  preferences,
  preferencesRateLimit,
  placeNotes,
  webOrigin,
  trustProxy = false,
}: AppDeps = {}): Express {
  const app = express();
  app.set("trust proxy", trustProxy);
  app.use(apiHeaders());
  if (webOrigin) app.use(sameOriginWrites(webOrigin));

  /** Who the request acts for. Undefined for a guest. */
  async function userOf(req: express.Request): Promise<User | undefined> {
    const token = sessionToken(req);
    return (token && (await auth?.userOf(token))) || demoUser?.();
  }
  /** For the AI routes, which work for guests and without the database. */
  const plannerUser = (req: express.Request) =>
    userOf(req).then(
      (u) => ({ userId: u?.id, ...(u?.guest && { guest: true }), ip: req.ip }),
      (err: unknown) => {
        console.warn(`sign-in check failed (${(err as Error).name})`);
        return { userId: undefined, ip: req.ip };
      },
    );
  /** The user, or a 401 saying what signing in is for. */
  async function signedIn(req: express.Request, res: express.Response, toDo: string) {
    const user = await userOf(req);
    if (!user) res.status(401).json({ error: `Sign in to ${toDo}.` });
    return user;
  }
  app.use(
    "/api/auth",
    authRoutes({
      auth,
      userOf,
      passwordLimiter: limiter(authRateLimit),
      readLimiter: limiter(tripsRateLimit),
      cookie: { secure: webOrigin?.startsWith("https:") ?? false, maxAgeMs: sessionMs },
    }),
  );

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
    res.json(await chat(input.data, await plannerUser(req)));
  });

  const parsePlanBody = express.json({ limit: PLAN_LIMITS.bodyMaxBytes });
  const plannerError = (err: unknown, res: express.Response) => {
    if (!(err instanceof PlannerError)) throw err;
    res.status(PLANNER_ERRORS[err.kind]).json({ error: err.message });
  };

  app.post("/api/plan", limiter(planRateLimit), parsePlanBody, async (req, res) => {
    const input = PlanRequest.safeParse(req.body);
    if (!input.success) {
      res.status(400).json({
        error: `Send a message between 1 and ${PLAN_LIMITS.messageMaxChars} characters.`,
      });
      return;
    }
    if (!planner) {
      res.status(503).json({ error: "The planner is not configured." });
      return;
    }
    const who = await plannerUser(req);
    if (!req.get("Accept")?.includes(NDJSON)) {
      try {
        res.json(await planner.turn(input.data, who));
      } catch (err) {
        plannerError(err, res);
      }
      return;
    }

    // Streamed: one JSON event per line as the turn works, then done or error.
    res.status(200).set({
      "Content-Type": `${NDJSON}; charset=utf-8`,
      "Cache-Control": "no-cache, no-transform",
      "X-Accel-Buffering": "no", // no proxy buffering, or the events arrive all at once
    });
    res.flushHeaders();
    const write = (event: PlanStreamEvent) => {
      if (!res.writableEnded) res.write(`${JSON.stringify(event)}\n`);
    };
    // The traveller left (closed the tab, sent again): stop the turn and its model call.
    const gone = new AbortController();
    res.on("close", () => {
      if (!res.writableFinished) gone.abort();
    });
    try {
      const response = await planner.turn(input.data, {
        ...who,
        onEvent: write,
        signal: gone.signal,
      });
      write({ type: "done", response });
    } catch (err) {
      if (!(err instanceof PlannerError)) {
        console.warn(`planner turn failed (${(err as Error).name})`);
        write({ type: "error", status: 500, error: "Something went wrong. Try again." });
      } else if (err.kind !== "cancelled") {
        write({ type: "error", status: PLANNER_ERRORS[err.kind], error: err.message });
      }
    }
    res.end();
  });

  // Confirm and reject are the only ways a proposal changes state; the model can't do either.
  // They're database writes like the saved trips' and have the same limit, counted apart from
  // planner turns: someone who has used up their turns can still save the plan they have.
  const proposalLimiter = limiter(tripsRateLimit);
  for (const action of ["confirm", "reject"] as const) {
    app.post(
      `/api/plan/proposals/:id/${action}`,
      proposalLimiter,
      parsePlanBody,
      async (req, res) => {
        const input = ProposalAction.safeParse(req.body);
        const id = String(req.params.id);
        if (!input.success || !/^[0-9a-f-]{36}$/i.test(id)) {
          res.status(400).json({ error: "Send the session id with a valid proposal id." });
          return;
        }
        // Saving is the one material change: a retried confirm must not save twice.
        const key = req.get("Idempotency-Key");
        if (action === "confirm" && (!key || !IDEMPOTENCY_KEY.test(key))) {
          res.status(400).json({
            error: "Send an Idempotency-Key header (8 to 255 letters, digits, _ : . -).",
          });
          return;
        }
        if (!planner) {
          res.status(503).json({ error: "The planner is not configured." });
          return;
        }
        let user: User | undefined;
        try {
          user = action === "confirm" ? await signedIn(req, res, "save trips") : await userOf(req);
        } catch (err) {
          console.warn(`sign-in check failed (${(err as Error).name})`);
          res.status(503).json({ error: "Couldn't save the trip. Try again in a moment." });
          return;
        }
        if (res.headersSent) return;
        try {
          res.json(
            action === "confirm"
              ? await planner.confirm(id, input.data.sessionId, user!.id, key, input.data.route)
              : { proposal: await planner.reject(id, input.data.sessionId, user?.id) },
          );
        } catch (err) {
          plannerError(err, res);
        }
      },
    );
  }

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

  const routingError = (err: unknown, res: express.Response) => {
    if (!(err instanceof RoutingError)) throw err;
    const { status, error } = ROUTING_ERRORS[err.kind];
    res.status(status).json({ error });
  };
  const parseRouteBody = express.json({ limit: ROUTE_LIMITS.bodyMaxBytes });
  const routeLimiter = limiter(routeRateLimit);
  app.post("/api/route", routeLimiter, parseRouteBody, async (req, res) => {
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
      routingError(err, res);
    }
  });

  // Trip mode's refresh: the route from here, and one alert if something ahead needs it.
  const parseWatchBody = express.json({ limit: DISRUPTION_LIMITS.bodyMaxBytes });
  app.post("/api/route/watch", routeLimiter, parseWatchBody, async (req, res) => {
    const input = RouteWatchRequest.safeParse(req.body);
    if (!input.success) {
      res.status(400).json({ error: "Send the route to watch, and the alerts already shown." });
      return;
    }
    if (!watch) {
      res.status(503).json({ error: "Routing is not configured." });
      return;
    }
    try {
      res.json(await watch.check(input.data));
    } catch (err) {
      routingError(err, res);
    }
  });

  if (simulate) {
    const simLimiter = limiter(tripsRateLimit);
    const parseSimBody = express.json({ limit: DISRUPTION_LIMITS.bodyMaxBytes });
    app.post("/api/sim/disruptions", simLimiter, parseSimBody, async (req, res) => {
      if (!(await signedIn(req, res, "simulate a disruption"))) return;
      const input = SimDisruptionRequest.safeParse(req.body);
      if (!input.success) {
        res.status(400).json({ error: "Send a kind and a GeoJSON LineString or Polygon." });
        return;
      }
      res.status(201).json({ id: await simulate.addSimulated(input.data) });
    });
    app.delete("/api/sim/disruptions", simLimiter, async (req, res) => {
      if (!(await signedIn(req, res, "clear simulated disruptions"))) return;
      res.json({ deleted: await simulate.clearSimulated() });
    });
  }

  // Development only: what the planner did, and the eval runs (DECISIONS 20).
  if (inspect) {
    const inspectLimiter = limiter(tripsRateLimit);
    const read = (path: string, run: (store: InspectStore, id: string) => Promise<unknown>) =>
      app.get(path, inspectLimiter, async (req, res) => {
        const id = String(req.params.id ?? "");
        if (req.params.id !== undefined && !UUID.test(id)) {
          res.status(400).json({ error: "That isn't a valid id." });
          return;
        }
        try {
          const found = await run(inspect, id);
          if (found) res.json(found);
          else res.status(404).json({ error: "Nothing with that id." });
        } catch (err) {
          console.warn(`inspect store failed (${(err as Error).name})`);
          res.status(503).json({ error: "Traces can't be read right now." });
        }
      });
    read("/api/inspect/traces", (s) => s.traces());
    read("/api/inspect/traces/:id", (s, id) => s.trace(id));
    read("/api/inspect/evals", (s) => s.evalRuns());
    read("/api/inspect/evals/:id", (s, id) => s.evalRun(id));
  }

  // Saved trips, each user's own (DECISIONS 12, 16).
  const tripsLimiter = limiter(tripsRateLimit);
  const parseTripBody = express.json({ limit: TRIP_LIMITS.bodyMaxBytes });
  /** Runs a trip-store call; the database being down becomes a readable 503. */
  async function withTrips(
    req: express.Request,
    res: express.Response,
    run: (store: TripStore, id: string) => Promise<void>,
  ) {
    const id = String(req.params.id ?? "");
    if (req.params.id !== undefined && !UUID.test(id)) {
      res.status(400).json({ error: "That isn't a valid trip id." });
      return;
    }
    if (!trips) {
      res.status(503).json({ error: "Saved trips aren't available on this server." });
      return;
    }
    try {
      const user = await signedIn(req, res, "see your saved trips");
      if (user) await run(trips(user.id), id);
    } catch (err) {
      console.warn(`trip store failed (${(err as Error).name})`);
      res
        .status(503)
        .json({ error: "Saved trips aren't available right now. Try again in a moment." });
    }
  }
  const NOT_FOUND = { error: "That trip doesn't exist any more." };

  app.get("/api/trips", tripsLimiter, (req, res) =>
    withTrips(req, res, async (store) => {
      res.json({ trips: await store.list() } satisfies SavedTripList);
    }),
  );

  app.delete("/api/trips", tripsLimiter, (req, res) =>
    withTrips(req, res, async (store) => {
      res.json({ deleted: await store.clear() });
    }),
  );

  app.get("/api/trips/:id", tripsLimiter, (req, res) =>
    withTrips(req, res, async (store, id) => {
      const trip = await store.get(id);
      if (trip) res.json(trip);
      else res.status(404).json(NOT_FOUND);
    }),
  );

  app.patch("/api/trips/:id", tripsLimiter, parseTripBody, (req, res) =>
    withTrips(req, res, async (store, id) => {
      const input = TripStatusUpdate.safeParse(req.body);
      if (!input.success) {
        res.status(400).json({ error: 'Send {"status": "active"} or {"status": "completed"}.' });
        return;
      }
      const trip = await store.setStatus(id, input.data.status);
      if (trip) res.json(trip);
      else res.status(404).json(NOT_FOUND);
    }),
  );

  // "Use this route" on a disruption card: the one way a running trip's route is changed.
  app.post("/api/trips/:id/reroute", tripsLimiter, parseTripBody, (req, res) =>
    withTrips(req, res, async (store, id) => {
      const input = RerouteRequest.safeParse(req.body);
      if (!input.success) {
        res.status(400).json({ error: "Send the id of the route you were offered." });
        return;
      }
      const offer = watch?.offered(input.data.rerouteId);
      if (!offer) {
        res.status(410).json({ error: "That route is out of date. A new check is on its way." });
        return;
      }
      const trip = await store.reroute(id, offer);
      if (trip === "mismatch") {
        res.status(409).json({ error: "The trip has changed since that route was offered." });
      } else if (trip) res.json(trip);
      else res.status(404).json(NOT_FOUND);
    }),
  );

  app.delete("/api/trips/:id", tripsLimiter, (req, res) =>
    withTrips(req, res, async (store, id) => {
      if (await store.remove(id)) res.status(204).end();
      else res.status(404).json(NOT_FOUND);
    }),
  );

  // Saved preferences, each user's own (DECISIONS 16, 17).
  const prefsLimiter = limiter(preferencesRateLimit);
  const parsePrefBody = express.json({ limit: PREFERENCE_LIMITS.bodyMaxBytes });
  /** Runs a preference-store call; the database being down becomes a readable 503. */
  async function withPrefs(
    req: express.Request,
    res: express.Response,
    run: (store: PreferenceStore) => Promise<void>,
  ) {
    if (!preferences) {
      res.status(503).json({ error: "Saved preferences aren't available on this server." });
      return;
    }
    try {
      const user = await signedIn(req, res, "save preferences");
      if (user) await run(preferences(user.id));
    } catch (err) {
      console.warn(`preference store failed (${(err as Error).name})`);
      res
        .status(503)
        .json({ error: "Saved preferences aren't available right now. Try again in a moment." });
    }
  }
  /** The key in the path, or a 400 naming the keys there are. */
  function prefKey(req: express.Request, res: express.Response): PreferenceKey | undefined {
    const key = PreferenceKey.safeParse(req.params.key);
    if (key.success) return key.data;
    res
      .status(400)
      .json({ error: `Unknown preference. Use one of: ${PreferenceKey.options.join(", ")}.` });
    return undefined;
  }

  app.get("/api/preferences", prefsLimiter, (req, res) =>
    withPrefs(req, res, async (store) => {
      res.json({ preferences: await store.list() } satisfies PreferenceList);
    }),
  );

  app.put("/api/preferences/:key", prefsLimiter, parsePrefBody, (req, res) =>
    withPrefs(req, res, async (store) => {
      const key = prefKey(req, res);
      if (!key) return;
      const body = PreferenceUpdate.safeParse(req.body);
      const setting = body.success
        ? PreferenceSetting.safeParse({ key, value: body.data.value })
        : undefined;
      if (!setting?.success) {
        res.status(400).json({ error: `That isn't a valid value for ${key}.` });
        return;
      }
      res.json(await store.set(setting.data));
    }),
  );

  app.delete("/api/preferences/:key", prefsLimiter, (req, res) =>
    withPrefs(req, res, async (store) => {
      const key = prefKey(req, res);
      if (!key) return;
      if (await store.remove(key)) res.status(204).end();
      else res.status(404).json({ error: "That preference isn't set." });
    }),
  );

  app.delete("/api/preferences", prefsLimiter, (req, res) =>
    withPrefs(req, res, async (store) => {
      res.json({ deleted: await store.clear() });
    }),
  );

  // The traveller's own notes about places, each user's own (DECISIONS 17).
  const parseNoteBody = express.json({ limit: PLACE_NOTE_LIMITS.bodyMaxBytes });
  /** Runs a note-store call; the database being down becomes a readable 503. */
  async function withNotes(
    req: express.Request,
    res: express.Response,
    run: (store: PlaceNoteStore) => Promise<void>,
  ) {
    if (!placeNotes) {
      res.status(503).json({ error: "Notes aren't available on this server." });
      return;
    }
    try {
      const user = await signedIn(req, res, "keep notes");
      if (user) await run(placeNotes(user.id));
    } catch (err) {
      console.warn(`note store failed (${(err as Error).name})`);
      res.status(503).json({ error: "Notes aren't available right now. Try again in a moment." });
    }
  }

  app.get("/api/place-notes", prefsLimiter, (req, res) =>
    withNotes(req, res, async (store) => {
      res.json({ notes: await store.list() } satisfies PlaceNoteList);
    }),
  );

  app.put("/api/place-notes/:placeId", prefsLimiter, parseNoteBody, (req, res) =>
    withNotes(req, res, async (store) => {
      const id = PlaceId.safeParse(req.params.placeId);
      const note = PlaceNoteUpdate.safeParse(req.body);
      if (!id.success || !note.success) {
        res.status(400).json({
          error: `A note needs a place and 1 to ${PLACE_NOTE_LIMITS.textMaxChars} characters.`,
        });
        return;
      }
      const saved = await store.set(id.data, note.data);
      if (saved === "full") {
        res.status(409).json({
          error: `You have ${PLACE_NOTE_LIMITS.perUserMax} notes, the most there's room for. Delete one first.`,
        });
        return;
      }
      res.json(saved);
    }),
  );

  app.delete("/api/place-notes/:placeId", prefsLimiter, (req, res) =>
    withNotes(req, res, async (store) => {
      if (await store.remove(String(req.params.placeId))) res.status(204).end();
      else res.status(404).json({ error: "There's no note on that place." });
    }),
  );

  app.delete("/api/place-notes", prefsLimiter, (req, res) =>
    withNotes(req, res, async (store) => {
      res.json({ deleted: await store.clear() });
    }),
  );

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
    if (status >= 500) console.error(`request failed: ${errorForLog(err)}`);
    res.status(status).json({ error: status >= 500 ? "Internal error" : err.message });
  };
  app.use(onError);

  return app;
}
