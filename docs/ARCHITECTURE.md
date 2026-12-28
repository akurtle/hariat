# Architecture

This describes the code as it is now. The full target design is in
[DEVELOPMENT_PLAN.md §4](DEVELOPMENT_PLAN.md#4-architecture); what is still missing is listed
at the end under [Not built yet](#not-built-yet). How the model is used (settings, prompt,
latency, cost, weaknesses) is in [AI_DESIGN.md](AI_DESIGN.md).

The same system is drawn in the app at `/architecture` (the "How it works" link over the map):
a system map where each flow plays step by step, with a lane per process or company beside it,
and the background work (housekeeping, trip-mode timers). Its content lives in
[features/architecture/data.ts](../apps/web/src/features/architecture/data.ts); change the two
together.

## Components

```mermaid
flowchart LR
  subgraph Browser["Browser (untrusted)"]
    UI["React 19 app<br/>planner chat · directions form · map"]
    LOC["Geolocation API<br/>on tap; or already allowed and a trip needs a start"]
    ML["MapLibre GL 6"]
  end

  subgraph API["Express 5 API (trusted)"]
    SEC["Security headers<br/>same-site check on writes"]
    RL["Rate limit<br/>per client IP"]
    VAL["Zod validation<br/>size + shape limits"]
    PLAN["Trip planner<br/>tool loop · place registry<br/>proposals"]
    CHAT["Chat handler<br/>(not used by the UI)"]
    AIP["AI parser<br/>Claude, 10 s budget"]
    BP["Basic parser<br/>rules, no AI"]
    GC["Geocoder client<br/>local first, then global"]
    TR["Trace sink<br/>counts only"]
    RT["Router<br/>Google Routes client"]
    HEALTH["/api/health<br/>/api/health/ready"]
  end

  DB[("PostgreSQL 16<br/>role hariat_app: DML only")]
  ANT[("Anthropic API, or a local Ollama<br/>untrusted output")]
  PH[("Photon geocoder<br/>OpenStreetMap data")]
  OFM[("OpenFreeMap<br/>map tiles")]
  GR[("Google Routes API<br/>computeRoutes, Route Matrix")]
  GP[("Google Places API<br/>planner search, if turned on")]

  UI -- "POST /api/plan, /api/plan/proposals/:id/confirm<br/>(Vite proxy in dev)" --> SEC --> RL --> VAL --> PLAN
  PLAN -- "conversation + tool results<br/>(refs, never coordinates)" --> ANT
  PLAN --> GC
  PLAN --> RT
  PLAN -- "search text + a point<br/>key in header" --> GP
  PLAN -- "confirmed trips, step traces" --> DB
  VAL --> CHAT
  LOC --> UI
  ML -- "vector tiles, style" --> OFM
  CHAT --> AIP
  AIP -. "timeout, error, refusal" .-> BP
  CHAT --> BP
  AIP -- "message + recent messages" --> ANT
  CHAT --> GC -- "query + rounded centre" --> PH
  CHAT --> TR --> DB
  UI -- "POST /api/route, /api/places/search<br/>(Directions form)" --> SEC
  VAL --> RT -- "stops + mode<br/>key in header" --> GR
  HEALTH --> DB
```

| Part        | Where                                                               | What it does                                                                                                                                                              |
| ----------- | ------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Web app     | [apps/web](../apps/web/README.md)                                   | Full-bleed map with a floating chat panel (bottom sheet on phones). Shows answers as lettered pins linked to result rows.                                                 |
| API         | [apps/api/src](../apps/api/src)                                     | `app.ts` (routes, limits, errors), `server.ts` (wiring from config), `chat/` (parsers, geocoder, handler, traces), `db/` (pool, schema).                                  |
| Shared      | [packages/shared](../packages/shared/src)                           | Zod schemas and types used by both sides: `ChatRequest`, `ChatResponse`, `LatLng`, `roundLatLng`.                                                                         |
| Database    | [apps/api/drizzle](../apps/api/drizzle), [db/init](../db/init)      | 15 tables: 13 from the plan, `ai_usage` (daily token budget, DECISIONS 19) and `place_notes` (17). Two roles: `hariat_migrator` runs migrations; the API runs as `hariat_app` and cannot change the schema (proved by `pnpm db:verify` and DB tests). |
| Trips       | [trips/](../apps/api/src/trips), [features/trips](../apps/web/src/features/trips) | `GET/PATCH/DELETE /api/trips…`: saved trips read back from their confirmed plan. The Trips tab lists them, shows one with a live-traffic route, starts it in Google Maps or in trip mode (follows the position, ticks off stops, re-routes every minute and as soon as it detects you've left the route), and deletes it. See DECISIONS 12. |
| Planner     | [planner/](../apps/api/src/planner)                                 | `POST /api/plan`: Claude writes a typed plan (`draft_plan`, with must/prefer constraints), then fills it with eight more allow-listed tools in a server-side loop; the server validates every call, retries transient failures once, and returns a question, a proposal, or a fallback. `save_trip` only proposes: `POST /api/plan/proposals/:id/confirm` saves. The model is warmed at start-up and the shared prompt is cached (DECISIONS 7). See [One planning turn](#one-planning-turn). |
| Solver      | [solver/](../apps/api/src/solver), [routing/matrix.ts](../apps/api/src/routing/matrix.ts), [places/google.ts](../apps/api/src/places/google.ts) | `optimize_trip`: a deterministic solver picks the places, optional stops and order that meet the plan's musts at the least cost, on Google Route Matrix times and Google Places opening hours. It explains its choice, or says why nothing fits and what to relax. See DECISIONS 4. |
| Evaluation  | [apps/api/eval](../apps/api/eval), [docs/TEST_CASES.md](TEST_CASES.md) | 60 planner cases (typical, adversarial and unseen; 59 of them in replay) run through the real planner on synthetic fixtures (St. John's places, made-up hours, formula travel times, a fixed clock). Replay uses a scripted model and runs in CI; live (`pnpm eval:live`) uses Claude. Deterministic checks grade both and the results become `docs/TEST_CASES.md`. `pnpm eval:save` copies runs into `eval_runs` and `eval_events`. See DECISIONS 20. |
| Browser tests | [apps/e2e](../apps/e2e) | Playwright on the built app, the real API and database, and local stand-ins for Claude, Google Routes and Photon (DECISIONS 20). |
| Trace viewer | [inspect/](../apps/api/src/inspect), [features/inspect](../apps/web/src/features/inspect) | `/traces`: recent planner turns and saved eval runs, read from `GET /api/inspect/…`. Only with `TRACE_VIEWER=on`, never in production (DECISIONS 20). |
| AI parser   | [chat/parse.ts](../apps/api/src/chat/parse.ts)                      | Claude turns a message into at most 3 search strings and one sentence. Structured output (Zod) and server-side refusal fallback.                                          |
| Geocoder    | [chat/geocode.ts](../apps/api/src/chat/geocode.ts)                  | Searches a box around the map centre first, then everywhere; merges same-named places within 200 m.                                                                       |
| Router      | [routing/google.ts](../apps/api/src/routing/google.ts)              | `POST /api/route`: 2–10 stops and a mode (drive, walk, bicycle) to Google `computeRoutes`. Returns distance, duration (with traffic when driving), per-leg figures, the path and any warnings. Off unless `ROUTING_PROVIDER=google`. |

## One planning turn

```mermaid
sequenceDiagram
  autonumber
  participant B as Browser
  participant A as API (planner loop)
  participant C as Claude
  participant T as Tools (Photon or Google Places, Google Routes and Route Matrix, solver, dwell table)
  participant D as Postgres

  B->>A: POST /api/plan {message, sessionId?, center (3 dp), here? (only if shared), utcOffsetMinutes}, Accept: application/x-ndjson
  A->>A: rate limit, Zod, session (in memory), "here" into the place registry
  loop at most PLAN_MAX_STEPS model calls, PLAN_TURN_DEADLINE_MS (10 s) in total, tool calls included
    A->>C: system prompt + conversation + 9 tool definitions (the time left, at most 10 s)
    C-->>A: text and/or tool_use blocks
    A--)B: start / step events as each model and tool call begins and ends
    opt draft_plan in this batch
      A->>A: check the TripDraft (shape and rules), store it as the session's plan
    end
    opt an on_the_way search in this batch
      A->>T: geocode_place calls first, so the route's ends are found
    end
    par the other tool calls, in parallel
      A->>A: allow-list, Zod args, refs exist, a plan exists, stops match the plan
      A->>T: run (transient failure → one retry, injected faults when FAULT_INJECT is set)
      T-->>A: result → new places get refs, errors become typed is_error results
    end
    A->>A: ask_clarification, save_trip or an infeasible optimize_trip ends the turn
  end
  A-->>B: done event: {reply, steps[], plan?, clarification? | proposal (+ solution)? | infeasible? | fallback + prefill}
  A--)D: one agent_traces row per step (fire-and-forget)
  B->>A: POST /api/plan/proposals/:id/confirm {sessionId} + Idempotency-Key
  A->>D: claim the key, then trip + stops + revision + recorded response, in one transaction
  A-->>B: {tripId, proposal (confirmed)}
```

- **Plan first.** The first call is `draft_plan`: a typed `TripDraft` (origin, stops,
  destination, each `here`, `named` or `category`, plus the mode), checked by Zod. Searches
  name the slot they fill; `compute_route` and `save_trip` must give one ref per slot, in plan
  order, each found for that slot, with the plan's mode. Anything else is `plan_required` or
  `plan_mismatch`. Changing the trip means a new plan version. See DECISIONS 3.
- **"On the way" means along the route.** A stop searched with `on_the_way` is looked for
  along the route between the plan's start and destination, least out of the way first:
  Google Places' along-route search with the route's polyline, or with Photon, a search
  around the route's midpoint sorted by distance to the path. If routing is down, the straight
  line between the ends stands in. See DECISIONS 9.
- **Wheelchair parking is checked by the solver.** "I need accessible parking" sets the plan's
  `wheelchair_parking` (must or prefer). Google Places' `accessibilityOptions` says, per place,
  whether there is any. A place without it breaks a must; a place with no information only
  loses a near tie, and the card's check says "couldn't check" for it. See DECISIONS 4.
- **Fuel and plugs work the same way.** "I need diesel" or "it takes CCS" sets `fuel_type` or
  `ev_connector`, checked at fuel and charging stops from Google's `fuelOptions` and
  `evChargeOptions`. Those fields are in Google's top price tier, so only a search for such a
  stop asks for them. Parking, fuel and plugs share one list of place requirements in the
  solver (DECISIONS 4).
- **A budget adds up what the data can price.** "Under $30" sets `budget`. The solver totals
  Google Places' price ranges (per person, times the party) and, for a driving trip, the
  final route's tolls from Google Routes. A café with no price makes the check "couldn't
  check", never met. What's bought at fuel or shopping stops isn't counted, and the card says
  so. See DECISIONS 4.
- **Five objectives.** Fastest (the default), fewest stops, lowest fuel, accessible and
  balanced. Lowest fuel ranks by distance first, to the nearest 100 m, and is for driving
  only. Accessible ranks by Google's accessibility data first: an accessible entrance, plus
  parking when driving, with a check on the card for each. Balanced weighs time and distance
  equally, each against the best any option achieves. The first "why this route" sentence
  says what the objective cost against the fastest option. See DECISIONS 4.
- **Roads to avoid go to Google.** "No tolls" or "avoid the highway" goes into the plan's
  `avoid` (driving only), and every route for the plan asks Google Routes to avoid those
  roads. Google reports whether a route still has tolls, so the card checks that; it says
  nothing about highways, so that check reads "couldn't check". Saved trips keep the avoids
  for later routes. Route Matrix can't avoid, so the solver ranks on ordinary times and the
  final route's own legs set the card's timeline. See DECISIONS 4.
- **Constraints are solved by code.** The plan marks a deadline, a detour limit, opening
  hours, optional stops, order and objective as must or prefer. When it has any of them,
  `optimize_trip` runs the solver on Route Matrix times, and `save_trip` must propose exactly
  its answer. The card shows each stop's arrival time, a check per constraint and "why this
  route" sentences, all computed. If nothing fits, the turn ends with the reasons and the relax
  options, each solved again before it's offered. See DECISIONS 4.
- **The model proposes, the server disposes.** Tools return places as refs (`p1`, `here`)
  with a name and address, marked `untrusted_text` (DECISIONS 2). The model never sees or sends coordinates, so it can only build a
  trip from places a tool found. `compute_route` and `save_trip` take refs; the server looks
  up the coordinates.
- **Numbers come from tools.** Route distance and time come from Google Routes; stop
  durations from a fixed table (`estimate_stop_duration`). `save_trip` recomputes (or reuses)
  the route for exactly the proposed stops, so a proposal's numbers always match its stops.
  The reply text is checked too: a time, distance, price or percentage that matches nothing
  the traveller or a tool supplied gets the reply swapped for a safe one (DECISIONS 5).
- **A standing rule is only offered.** `offer_preference` puts a Save button in the answer; the
  tap sends the same `PUT /api/preferences/:key` as the Preferences tab (DECISIONS 17).
- **What no tool can check comes from the traveller's own notes.** Code attaches a note to the
  search result it belongs to; the model cites its id, code checks the id was sent, and the app
  shows the note under the answer (`/api/place-notes`, DECISIONS 17).
- **Nothing is saved by the model.** `save_trip` creates a pending proposal (15 minutes). Only
  the user's Confirm writes to the database. Confirm needs an `Idempotency-Key`: a repeat
  with the same key returns the recorded trip, even after a restart, and never saves twice
  (DECISIONS 6).
- **Recovery.** A tool's transient failure (timeout, upstream error) is retried once. If it
  still fails, the model gets a typed error (`{error: "upstream", attempts: 2}`) and decides:
  try again, use another match, or ask. A model timeout, error, refusal, the step limit or
  the turn deadline ends the turn with a fallback: the reply says why, and the Directions
  form opens pre-filled with what the user asked for. A failed turn is removed from the
  conversation, so it never leaves half a tool exchange behind.
- **10 s per turn, streamed.** The deadline covers tool calls as well as model calls: a slow
  provider can't hold a turn past 10 s, and a model call isn't started with under a second
  left. The browser asks for `application/x-ndjson` and gets a `start` and a `step` event for
  each call as it happens, then `done` (or `error`); closing the stream cancels the turn and
  its model call. Clients that ask for plain JSON get the same response as before. See
  DECISIONS 7.

## One chat request (older endpoint, not used by the UI)

```mermaid
sequenceDiagram
  autonumber
  participant B as Browser
  participant A as API
  participant C as Claude
  participant P as Photon
  participant D as Postgres

  B->>A: POST /api/chat {message, history[≤6], center (3 dp)}
  A->>A: rate limit, body ≤ 16 KB, Zod (message ≤ 500 chars)
  alt MODEL_PROVIDER=anthropic
    A->>C: system prompt + recent messages + new message
    C-->>A: {reply, searches[]} (schema-checked)
    Note over A,C: timeout (10 s), error or refusal → basic parser, with the reason
  else scripted
    A->>A: basic parser (fallbackReason "not_configured")
  end
  par each search, in parallel
    A->>P: query + bbox around centre
    P-->>A: places (or none → global search)
  end
  A-->>B: {reply, source, fallbackReason?, groups[{query, places[], failed?}]}
  A--)D: agent_traces row (fire-and-forget)
```

Every place on the map comes from the geocoder's response. Claude only produces search text
and a sentence; it never sees results, and its prompt forbids stating coordinates, distances,
travel times, traffic or opening hours. Under each answer the UI says who understood it
("Understood by Claude" or "basic search", with the reason when the AI was skipped) and that
the places come from OpenStreetMap.

## Trust boundaries

| Input                                  | Trust                                       | Handling                                                                                                                                  |
| -------------------------------------- | ------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| Any request                            | Untrusted                                   | Writes from another site's page are refused (`Origin` / `Sec-Fetch-Site` against `WEB_ORIGIN`); every answer carries security headers; the API listens on this machine only (`API_HOST`). DECISIONS 18. |
| Request body from the browser          | Untrusted                                   | Body capped at 16 KB; strict Zod schema (unknown keys rejected); message ≤ 500 chars; history ≤ 6 items. Rate limit before parsing.        |
| Planner tool calls                     | Untrusted                                   | Only the nine allow-listed tools run. Arguments are checked twice: by the API (`strict` schemas) and by Zod on the server (lengths, ref format, 2–10 stops, no repeats, plan rules). Routes and proposals must match the plan slot for slot. Unknown refs, unknown tools, bad arguments and plan mismatches return typed errors and touch no service. |
| Claude output                          | Untrusted                                   | Parsed against a Zod schema; searches trimmed and capped at `MAX_SEARCHES`. Anything else (refusal, bad output, timeout) uses the basic parser. |
| Geocoder results                       | Untrusted data, but the only source of places | Mapped to `Place` fields (id, name, address, lat, lng) and rendered with `textContent`, never as HTML.                                     |
| Map tiles and style                    | Third-party content                         | Rendered by MapLibre; no API key involved.                                                                                                |
| Configuration (`.env`)                 | Trusted                                     | Validated at start-up; errors name the variable but never print its value. Only `VITE_*` variables reach the browser.                      |

## Data: what goes where

| Data                    | Browser                    | API                          | Sent to                                   | Stored                                 |
| ----------------------- | -------------------------- | ---------------------------- | ----------------------------------------- | -------------------------------------- |
| Device location         | In memory, after a tap (or, if already allowed, a trip request with no start); watched continuously only during trip mode | Sent with planner messages once shared; kept in the session's place registry (memory, gone after 1 h idle) and used to start routes. In trip mode, sent with a re-route request once a minute, at each stop and on leaving the route | Google Routes, when a route starts there, and Google Places, as the start of the route polyline in a search on the way; never to Anthropic (the model sees only the ref `here`) | Only on Confirm, rounded to 3 dp, wherever it appears in the trip (row, stops, plan) |
| Speech                  | Turned into text by the browser; only the text is kept, in the thread | The text only, as a message | The browser's own speech service (Google, in Chrome) gets the audio | Never |
| Planner conversation    | Thread in memory           | Session in memory (≤ 1 h idle, ≤ 500 sessions) | Anthropic, or Ollama with `MODEL_PROVIDER=ollama` (messages, tool results with place names and addresses) | Never                                  |
| Confirmed trip          | Trips tab, while open      | Read from the latest revision's plan | Google Routes (to refresh the route when opened); Google Maps (stop coordinates, only on "Start in Google Maps") | `trips`, `trip_stops`, `trip_revisions`, owned by the signed-in user; deleted for good on Delete |
| Saved preferences       | Preferences tab, while open | Postgres `preferences`, read at the start of each planner turn | The model (Anthropic or Ollama), as one line of set values with each message | Until deleted in the Preferences tab |
| Notes on places | Saved trip and Preferences tab, while open | Postgres `place_notes`; a copy in the planner conversation that used it, in memory | The model, only when a search returns that place | Until deleted; the copy goes with the conversation |
| Map centre              | Rounded to 3 dp (≈110 m)   | Used for the search box      | Photon (as a bounding box)                | Never                                  |
| Message + last 6        | In memory (page lifetime)  | Passed through               | Anthropic (only when AI is on); Photon gets the search strings | Never                                  |
| Per-request trace       | —                          | Built from counts and enums  | —                                         | `agent_traces`: outcome, latency, parser source, fallback reason, counts, model, tokens |

Third parties a visitor's browser talks to directly: OpenFreeMap (tiles) and Google Fonts
(the Schibsted Grotesk typeface). Both see the visitor's IP address. Self-hosting the font
would remove the second.

## Failure behaviour

| Failure                          | What the user sees                                                                    |
| -------------------------------- | ------------------------------------------------------------------------------------- |
| Planner: tool fails once         | Nothing: the retry succeeds. The step list shows "after 2 attempts".                  |
| Planner: tool keeps failing      | The model recovers (retry, another match, a question); the step list marks the failure. |
| Planner: model slow, error, refusal, step limit, 10 s deadline (tool calls included) | A short reason and an "Open in Directions" button with the request pre-filled. |
| Planner: database down on Confirm | "Couldn't save the trip. Try again in a moment."; the proposal stays pending.        |
| Trips: database down             | "Saved trips aren't available right now. Try again in a moment."                       |
| Trips: routing fails when a trip is opened | The times from when it was saved, with a note saying so.                     |
| Trip mode: no GPS fix or location denied | What's wrong and "Try again", for as long as it lasts; "Mark B as reached" still works. |
| Claude slow (> `AI_TIMEOUT_MS`)  | A basic-search answer, labelled "The AI took too long, so this used basic search."   |
| Claude error or refusal          | A basic-search answer, labelled with the reason.                                      |
| Geocoder down for one search     | That stop says "Search isn't responding. Try again in a moment."; others still show. |
| Too many requests                | 429 with "Too many requests. Wait a minute, then try again."                          |
| Database down                    | Chat still works (trace write is fire-and-forget); `/api/health/ready` returns 503.   |
| Location denied or unavailable   | A notice explaining what happened and how to allow it; the map stays usable.          |

## Arrival range

[packages/shared/src/eta](../packages/shared/src/eta) (DECISIONS 14): `forecastEta` takes a route's
legs, the time at each stop and a seed, and returns p10, p50 and p90 for every stop, a confidence
word, the main sources of doubt and whether a deadline holds. **The spread is a prototype fitted on
simulated trips** by [eval/eta](../apps/api/eval/eta) (`pnpm eta:fit` rewrites `params.ts`; a test
checks that the committed file is what the generator and seed produce).

- `save_trip` attaches one to the proposal and to each alternative route.
- The browser works one out for Directions, a saved trip and trip mode, where each route refresh
  also compares the drive so far with what was predicted
  ([pace.ts](../apps/web/src/features/trips/pace.ts)).

## Disruptions

[disruptions/](../apps/api/src/disruptions) (DECISIONS 13). Trip mode refreshes through
`POST /api/route/watch`: the route from here, what's known to be ahead, and at most one new alert.

```mermaid
sequenceDiagram
  participant T as Trip mode
  participant W as disruptions/watch.ts
  participant D as disruptions table
  participant G as Google Routes
  T->>W: Position, stops left, alerts already shown, usual traffic delay
  par
    W->>G: Route from here
  and
    W->>D: What's in force
  end
  W->>W: On the route? Still in force by then? Traffic delay up?
  opt Something new, and not just a user's report
    W->>G: Other routes for that leg
    W->>G: The whole route by one that stays clear
  end
  W-->>T: Route, and a card if needed
  T->>W: "Use this route" (POST /api/trips/:id/reroute)
  W->>D: The trip's next revision
```

- The card's words come from templates ([disruptions.ts](../apps/web/src/features/trips/disruptions.ts)).
  Its arrival range and deadline use the same code as the rest of trip mode.
- If the table can't be read, the route still comes back and trip mode says it couldn't check.
- For a demo: `SIM_DISRUPTIONS=on` and `VITE_DEMO_TOOLS=on` add buttons to trip mode that pretend
  to drive the route, leave it, and close a road on it.

## Changing a trip under way

**Change trip** sends `change: {tripId, next}` with each planner message (DECISIONS 13).
[change.ts](../apps/api/src/planner/change.ts) turns the stops ahead into the session's plan, and
again if the trip gets a new revision or a stop is reached. The proposal carries what it changes.
Confirm goes through the usual endpoint and writes the next revision, checked against the one the
proposal was made for, in the same transaction as the `Idempotency-Key`.

## Voice

[features/voice](../apps/web/src/features/voice) is all in the browser (DECISIONS 12).

- [recognizer.ts](../apps/web/src/features/voice/recognizer.ts) wraps the browser's speech
  recognition; `useVoice` sends the text through the same `send` as typing.
- [spokenReply.ts](../apps/web/src/features/voice/spokenReply.ts) writes what's read out, from the
  checked reply and the card's numbers.
- [confirm.ts](../apps/web/src/features/voice/confirm.ts) decides whether the traveller said yes.
  It then calls the same confirm as the button, with its `Idempotency-Key`.
- [driving.ts](../apps/web/src/features/voice/driving.ts) works out the speed from trip mode's
  positions and locks typing.

## Accounts

[auth/](../apps/api/src/auth) and [features/auth](../apps/web/src/features/auth) (DECISIONS 16).
`/api/auth` has `me`, `guest`, `signup`, `signin`, `signout` and `account` (delete).

- The cookie holds a random token; `auth_sessions` holds its hash. Each request that needs a user
  looks it up once, and the user id goes from there into the stores and the planner.
- `createDbTripStore`, `createDbPreferenceStore` and `createDbPlaceNoteStore` are made for one user, so a query can't be
  written without an owner.
- Without a sign-in, people can plan, search and route. Saved trips, preferences and Confirm answer
  401, and the web app shows the sign-in form in that place, with **Continue as guest**. The planner
  session becomes the user's on Confirm.
- A guest is a `users` row with a made-up address and no usable password. Signing up turns that row
  into the account.
- `DEMO_USER=on` makes requests without a sign-in act as one shared account.

## Retention

The API deletes what is past its date when it starts and every 6 hours
([jobs/purge.ts](../apps/api/src/jobs/purge.ts), DECISIONS 15). `pnpm db:purge` does it by hand.

| Rows | Deleted after |
|---|---|
| `trips`, with their stops, revisions and recorded confirmation | `purge_after`: 90 days from saving, starting or finishing the trip. Reads skip it from that moment. |
| `agent_traces` | 14 days |
| `idempotency_keys` | 2 days |
| `ai_usage` | 2 days |
| `auth_sessions` | when the sign-in expires (7 days) |
| guests in `users`, with all they saved | a day |
| `disruptions` | a day after they end |

Preferences, notes and accounts stay until the user deletes them. The full list, with what is only
in memory, is in [SECURITY_PRIVACY.md](SECURITY_PRIVACY.md#retention).

## Not built yet

These are in the plan but not in the code. Nothing in the app claims them.
Capability G, the rest of C (a real-time voice), curated notes for H, and the feeds for F, have design notes in [CAPABILITY_DESIGNS.md](CAPABILITY_DESIGNS.md).

- **Planner gaps:** a saved trip can be changed only while it's under way. The reply's numeric check matches
  numbers, not meaning (DECISIONS 5). Steps are streamed, but the reply text isn't streamed
  token by token (DECISIONS 7).
- **The rest of capability B:** energy use (charging time is a fixed 30 min) and
  scenic routes; avoiding ferries, and an avoid toggle in the Directions form; an
  accessible-entrance constraint (the entrance counts only toward the "accessible" objective),
  restrooms and seating; fuel litres from Google's eco-friendly routes; the destination's own opening hours; a "leave at" time instead of now.
- **The rest of accounts** (DECISIONS 16): email verification, password reset, a second factor. Trip-mode
  progress isn't saved (a reload loses
  which stops were reached).
- **Evaluation gaps:** the eval covers the planner only. Browser tests
  (`pnpm e2e`, DECISIONS 20) cover seven journeys with stand-ins for the outside services, not the map itself; live runs are one sample per case; reply checks are
  patterns, not a judge. See DECISIONS 20.
- **Retention runs only while the API does** (DECISIONS 15): the purge job is a timer inside the API process, not a
  separate scheduler.
