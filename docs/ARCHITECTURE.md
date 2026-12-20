# Architecture

This describes the code as it is now. The full target design is in
[DEVELOPMENT_PLAN.md §4](DEVELOPMENT_PLAN.md#4-architecture); what is still missing is listed
at the end under [Not built yet](#not-built-yet).

## Components

```mermaid
flowchart LR
  subgraph Browser["Browser (untrusted)"]
    UI["React 19 app<br/>chat panel · map · pins"]
    LOC["Geolocation API<br/>only on tap"]
    ML["MapLibre GL 6"]
  end

  subgraph API["Express 5 API (trusted)"]
    RL["Rate limit<br/>per client IP"]
    VAL["Zod validation<br/>size + shape limits"]
    CHAT["Chat handler"]
    AIP["AI parser<br/>Claude, 10 s budget"]
    BP["Basic parser<br/>rules, no AI"]
    GC["Geocoder client<br/>local first, then global"]
    TR["Trace sink<br/>counts only"]
    RT["Router<br/>Google Routes client"]
    HEALTH["/api/health<br/>/api/health/ready"]
  end

  DB[("PostgreSQL 16<br/>role hariat_app: DML only")]
  ANT[("Anthropic API<br/>untrusted output")]
  PH[("Photon geocoder<br/>OpenStreetMap data")]
  OFM[("OpenFreeMap<br/>map tiles")]
  GR[("Google Routes API<br/>computeRoutes")]

  UI -- "POST /api/chat<br/>(Vite proxy in dev)" --> RL --> VAL --> CHAT
  LOC --> UI
  ML -- "vector tiles, style" --> OFM
  CHAT --> AIP
  AIP -. "timeout, error, refusal" .-> BP
  CHAT --> BP
  AIP -- "message + recent messages" --> ANT
  CHAT --> GC -- "query + rounded centre" --> PH
  CHAT --> TR --> DB
  UI -. "POST /api/route<br/>(no UI yet)" .-> RL
  VAL --> RT -- "stops + mode<br/>key in header" --> GR
  HEALTH --> DB
```

| Part        | Where                                                               | What it does                                                                                                                                                              |
| ----------- | ------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Web app     | [apps/web](../apps/web/README.md)                                   | Full-bleed map with a floating chat panel (bottom sheet on phones). Shows answers as lettered pins linked to result rows.                                                 |
| API         | [apps/api/src](../apps/api/src)                                     | `app.ts` (routes, limits, errors), `server.ts` (wiring from config), `chat/` (parsers, geocoder, handler, traces), `db/` (pool, schema).                                  |
| Shared      | [packages/shared](../packages/shared/src)                           | Zod schemas and types used by both sides: `ChatRequest`, `ChatResponse`, `LatLng`, `roundLatLng`.                                                                         |
| Database    | [apps/api/drizzle](../apps/api/drizzle), [db/init](../db/init)      | 13 tables from the plan. Two roles: `hariat_migrator` runs migrations; the API runs as `hariat_app` and cannot change the schema (proved by `pnpm db:verify` and DB tests). |
| AI parser   | [chat/parse.ts](../apps/api/src/chat/parse.ts)                      | Claude turns a message into at most 3 search strings and one sentence. Structured output (Zod) and server-side refusal fallback.                                          |
| Geocoder    | [chat/geocode.ts](../apps/api/src/chat/geocode.ts)                  | Searches a box around the map centre first, then everywhere; merges same-named places within 200 m.                                                                       |
| Router      | [routing/google.ts](../apps/api/src/routing/google.ts)              | `POST /api/route`: 2–10 stops and a mode (drive, walk, bicycle) to Google `computeRoutes`. Returns distance, duration (with traffic when driving), per-leg figures, the path and any warnings. Off unless `ROUTING_PROVIDER=google`. |

## One chat request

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
| Request body from the browser          | Untrusted                                   | Body capped at 16 KB; strict Zod schema (unknown keys rejected); message ≤ 500 chars; history ≤ 6 items. Rate limit before parsing.        |
| Claude output                          | Untrusted                                   | Parsed against a Zod schema; searches trimmed and capped at `MAX_SEARCHES`. Anything else (refusal, bad output, timeout) uses the basic parser. |
| Geocoder results                       | Untrusted data, but the only source of places | Mapped to `Place` fields (id, name, address, lat, lng) and rendered with `textContent`, never as HTML.                                     |
| Map tiles and style                    | Third-party content                         | Rendered by MapLibre; no API key involved.                                                                                                |
| Configuration (`.env`)                 | Trusted                                     | Validated at start-up; errors name the variable but never print its value. Only `VITE_*` variables reach the browser.                      |

## Data: what goes where

| Data                    | Browser                    | API                          | Sent to                                   | Stored                                 |
| ----------------------- | -------------------------- | ---------------------------- | ----------------------------------------- | -------------------------------------- |
| Device location         | In memory, after a tap     | Never received               | Nobody                                    | Never                                  |
| Map centre              | Rounded to 3 dp (≈110 m)   | Used for the search box      | Photon (as a bounding box)                | Never                                  |
| Message + last 6        | In memory (page lifetime)  | Passed through               | Anthropic (only when AI is on); Photon gets the search strings | Never                                  |
| Per-request trace       | —                          | Built from counts and enums  | —                                         | `agent_traces`: outcome, latency, parser source, fallback reason, counts, model, tokens |

Third parties a visitor's browser talks to directly: OpenFreeMap (tiles) and Google Fonts
(the Schibsted Grotesk typeface). Both see the visitor's IP address. Self-hosting the font
would remove the second.

## Failure behaviour

| Failure                          | What the user sees                                                                    |
| -------------------------------- | ------------------------------------------------------------------------------------- |
| Claude slow (> `AI_TIMEOUT_MS`)  | A basic-search answer, labelled "The AI took too long, so this used basic search."   |
| Claude error or refusal          | A basic-search answer, labelled with the reason.                                      |
| Geocoder down for one search     | That stop says "Search isn't responding. Try again in a moment."; others still show. |
| Too many requests                | 429 with "Too many requests. Wait a minute, then try again."                          |
| Database down                    | Chat still works (trace write is fire-and-forget); `/api/health/ready` returns 503.   |
| Location denied or unavailable   | A notice explaining what happened and how to allow it; the map stays usable.          |

## Not built yet

These are in the plan but not in the code. Nothing in the app claims them.

- **Trip planning orchestrator (capability A):** state machine, tool registry, step budget,
  session place registry, plan diff and confirmation before any change.
- **Routes in the UI:** `POST /api/route` works (Google Routes, live traffic when driving),
  but the map doesn't draw routes or show ETAs yet, and chat doesn't call it.
- **Constraint solver (capability B)**, preferences, trip history with delete, accounts and
  auth. The tables exist (`trips`, `trip_stops`, `preferences`, `users`, ...) but no route
  writes to them yet.
- **Evaluation harness (capability I)** beyond unit and DB tests, and prompt-injection tests
  (capability J).
- **Trace retention:** `agent_traces` has no purge job yet. Rows hold no personal data, but a
  retention window should still be set.
