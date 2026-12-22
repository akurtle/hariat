# Decisions

Short records of choices that shape the code, newest last. Each says what was decided, why,
and what would change it.

## 1. Two database roles

**Decision.** Migrations run as `hariat_migrator` (DDL). The API connects as `hariat_app`,
which can read and write rows but cannot create, alter or drop anything, or read migration
history. Postgres listens on 127.0.0.1 only.

**Why.** A bug or injection in the API can't change the schema. `pnpm db:verify` (13 checks)
and the DB integration tests prove it. See [evidence/db-least-privilege.txt](evidence/db-least-privilege.txt).

## 2. Privacy rules in the schema

**Decision.** Trip origins are `numeric(7,3)` (about 110 m). There is no table for GPS
breadcrumbs. `preferences.source` must be `'explicit'`: the app can't store inferred
preferences. Rows carry expiry dates (trips 90 days, agent sessions 24 hours, pending actions
15 minutes), and deleting a user cascades to all their rows. No job deletes expired rows yet.

**Why.** Data that is never stored can't leak, and the rules hold even if the code has a bug.

## 3. TypeScript pinned to 6.0.x

**Decision.** `typescript@^6.0.3`, not the newest 6.x.

**Why.** typescript-eslint supports TypeScript below 6.1. Revisit when it supports newer
versions.

## 4. A bare-bones API first

**Decision.** The API has three routes (`POST /api/chat`, `GET /api/health`,
`GET /api/health/ready`). Accounts, the seed user and the request logger were removed for
now.

**Why.** A small working slice that is easy to verify beats scaffolding for unbuilt features.
The schema keeps the planned tables, so later features don't need a redesign.

## 5. OpenStreetMap for the map and place search

**Decision.** Map rendering uses MapLibre GL with OpenFreeMap tiles. Place search uses Photon
(OpenStreetMap data). No API key or billing account is needed. The geocoder URL and map style
are settings, so either can be swapped.

**Why.** It works out of the box for reviewers, nothing secret ships to the browser, and the
data is real, not mocked. Photon's public instance is for fair use only: a deployment should
run its own instance or use a paid geocoder.

Routing is the exception: OpenStreetMap routers have no live traffic, so routes come from
Google (decision 12).

## 6. Claude reads requests; code finds places

**Decision.** Claude Opus 5.5 (`claude-opus-5-5`, effort `low`) turns a message into at most
three search strings and one sentence, using structured output checked against a Zod schema.
It never sees search results, and the prompt forbids stating coordinates, distances, travel
times, traffic or opening hours. Every place shown comes from the geocoder.

**Fallback.** One attempt within `AI_TIMEOUT_MS` (10 s, the brief's budget), with no retries.
On timeout, error, bad output or a refusal, the basic rule-based parser answers instead, and
the UI says so and why. Server-side refusal fallback (`fallbacks: "default"`) is on, so a
safety-classifier decline is retried on a recommended model first.

**Default off.** `MODEL_PROVIDER=scripted` runs only the basic parser, so the app works
without credentials and tests never call the API.

## 7. Rate limit on chat

**Decision.** `/api/chat` allows 20 requests per minute per client IP (configurable).
Health checks are not limited. `TRUST_PROXY_HOPS` must be set to the number of proxies when
deployed behind one, or every user shares one bucket.

**Why.** Each chat request can spend Claude tokens and geocoder quota.

## 8. Location only on request

**Decision.** The browser asks for location only when the user taps the locate button.
The position is kept in memory and never sent to the API: searches use the map centre,
rounded to 3 decimal places, instead. High-accuracy mode is off.

**Why.** City-block precision is enough to search nearby, and a precise position never
leaves the device.

## 9. Redacted traces

**Decision.** Each chat request writes one `agent_traces` row: outcome, latency, parser
source, fallback reason, search/result/failure counts, and for AI answers the model, tokens
and prompt version. The trace type has no field for message text, search strings,
coordinates or places. The write never delays or fails the reply.

**Why.** It gives real latency, fallback-rate and cost numbers for the write-up without
storing anything a user typed.

## 10. One `.env` at the repo root

**Decision.** The API, Docker and Vite all read the root `.env`. Only `VITE_*` variables
reach the browser bundle. `.env.example` lists every variable the code reads, with defaults.
In development, Vite proxies `/api` to the API, so no CORS is needed.

## 11. Install scripts allow-listed

**Decision.** `pnpm-workspace.yaml` lets only `esbuild` run install scripts.

**Why.** Dependency install scripts are a common supply-chain attack path. Add a package to
the list only when it needs a native build.

## 12. Google Routes for routing

**Decision.** Routes and travel times come from the Google Routes API (`computeRoutes`),
called from the server with the key in the `X-Goog-Api-Key` header. Driving uses
`TRAFFIC_AWARE`, so its durations include live traffic, and each route says whether it does
(`trafficAware`). Walking and cycling carry Google's beta warning. The field mask asks only
for distance, duration, legs, the overview polyline and warnings.

**Why.** It is the only option here with live traffic the app can honestly show. At this
project's volume it should stay within the monthly free Pro allowance (5,000 requests
when checked); a budget alert, per-API quota and a key restricted to the Routes API cap the
risk. Map tiles and place search stay on OpenStreetMap (decision 5).

**No recorded Google responses.** Google's terms restrict storing or caching its content,
so the repo doesn't keep copies of real responses. Tests use hand-written responses in
Google's format, labelled synthetic, and the app never serves them. Evals will inject a fake
router the same way.

**Errors.** The client classifies failures by HTTP status (400, 401/403, 429, other) and a
timeout (`ROUTES_TIMEOUT_MS`). The user sees a plain message; the log gets the status only,
never the key, the stops or Google's message text.

## 13. A manual Directions form, with no AI

**Decision.** A Directions tab lets the user build a route by hand: From, up to 8 stops, To,
and a travel mode. Each field searches places as you type through `POST /api/places/search`
(the same Photon geocoder the chat uses). A field counts only once the user picks a result;
"Get route" then calls `/api/route` and the map draws Google's path.

**Why.** The brief requires a conventional address-entry path, and the same path is the
fallback when the AI times out (keeping what the user typed). Building it first means the
demo can't be fully broken by the model, and the orchestrator's routing step can reuse it.

**Choices inside it.**
- *Pick, don't guess.* Typed text alone is never routed; editing a chosen place un-chooses
  it. Same rule the AI will follow: coordinates come only from the geocoder.
- *POST for search.* What the user types stays out of URLs and access logs. Searches wait for
  a 350 ms pause and cancel the previous request, to keep public-geocoder use fair; the
  endpoint has its own rate limit (60 per minute).
- *No stale numbers.* Every form change bumps a revision; a route shown is always for the
  form as it is now, and a late answer for an older form is dropped.
- *No auto-recompute.* Routes are fetched only on "Get route": each is a billed Routes call.
- *Your location* is sent only when the user picks it as a stop, at full precision (the
  route needs it), and isn't logged or stored.
