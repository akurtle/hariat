# Decisions

Short records of choices that shape the code, newest last. Each says what was decided, why,
and what would change it. An entry describes the code when it was written. Where a later one
changed it, a line in italics under the heading says so.

## 1. Two database roles

**Decision.** Migrations run as `hariat_migrator` (DDL). The API connects as `hariat_app`,
which can read and write rows but cannot create, alter or drop anything, or read migration
history. Postgres listens on 127.0.0.1 only.

**Why.** A bug or injection in the API can't change the schema. `pnpm db:verify` (13 checks)
and the DB integration tests prove it. See [evidence/db-least-privilege.txt](evidence/db-least-privilege.txt).

## 2. Privacy rules in the schema

_Updated: a job now deletes expired rows (decision 47), and notes on places are free text (decision
57). `agent_sessions` and `pending_actions` are still unused: conversations and proposals live in
memory (decision 20)._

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

_Replaced as features were added: accounts are back (decision 48), and the API has many more routes._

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

_This is `/api/chat`, which the app no longer calls (decision 22). The planner is decision 14._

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

_Updated: the position does reach the API when you pick it as a stop (decision 13), share it with
the planner (decision 27) or run a trip, which also uses high accuracy (decision 24)._

**Decision.** The browser asks for location only when the user taps the locate button.
The position is kept in memory and never sent to the API: searches use the map centre,
rounded to 3 decimal places, instead. High-accuracy mode is off.

**Why.** City-block precision is enough to search nearby, and a precise position never
leaves the device.

## 9. Redacted traces

_Updated: the planner writes one row per model or tool call, with cache counts (decision 29) and
reply-check counts (decision 30). Rows are kept 14 days (decision 47)._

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

_Updated: a request can also ask for tolls (decisions 34 and 37) and other routes (decision 43)._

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

- _Pick, don't guess._ Typed text alone is never routed; editing a chosen place un-chooses
  it. Same rule the AI will follow: coordinates come only from the geocoder.
- _POST for search._ What the user types stays out of URLs and access logs. Searches wait for
  a 350 ms pause and cancel the previous request, to keep public-geocoder use fair; the
  endpoint has its own rate limit (60 per minute).
- _No stale numbers._ Every form change bumps a revision; a route shown is always for the
  form as it is now, and a late answer for an older form is dropped.
- _No auto-recompute._ Routes are fetched only on "Get route": each is a billed Routes call.
- _Your location_ is sent only when the user picks it as a stop, at full precision (the
  route needs it), and isn't logged or stored.

## 14. The planner runs a manual tool loop on the server

_Updated: there are nine tools now. `draft_plan` came with decision 23, `optimize_trip` with 26 and
`offer_preference` with 53._

**Decision.** `POST /api/plan` runs Claude in a loop we wrote ([planner/service.ts](../apps/api/src/planner/service.ts)):
send the conversation and six tool definitions, run the tool calls the model asks for, send the
results back, repeat. It stops when the model answers, asks a question, or proposes a trip.

**Alternatives.**

- _The SDK's tool runner_ (`client.beta.messages.toolRunner`): less code, but it's a beta helper
  whose loop we don't own. We need things between steps that it makes awkward: a step cap and a
  whole-turn deadline, per-step traces, fault injection, stopping on `ask_clarification` and
  `save_trip`, and undoing a failed turn.
- _A fixed pipeline_ (parse once, then geocode → route → save in code): predictable and fast, but
  it can't handle "coffee on the way, then the mall" or recover from a failed search. That
  adapting is the capability being graded.
- _Managed Agents_ (Anthropic hosts the loop and a sandbox): nothing here needs a sandbox, the
  tools must run next to our database and keys, and it's in beta.

**Trade-offs.** We own a few hundred more lines and must keep the conversation valid ourselves: every
`tool_use` gets a `tool_result`, thinking blocks go back unchanged, and a failed turn is cut off
at a checkpoint. The scripted-model tests cover those paths.

## 15. Places are refs; the model never handles coordinates

**Decision.** Search tools put each place in a per-session registry and give the model a ref
(`p1`, `p2`, `here`) with the name and address, never coordinates. `compute_route` and `save_trip`
take refs, and the server looks up the coordinates. An unknown ref is an error.

**Why.** The brief's hardest rule is that the AI never invents places or coordinates. With refs,
that is enforced by construction rather than by asking the model nicely: there is no argument
through which a made-up coordinate could arrive. It also saves tokens.

**Trade-off.** The model can't reason about geography from numbers ("which of these is closer?").
Search results come nearest-first, which covers the common case; the constraint solver (B) will do
real ordering in code.

## 16. `save_trip` only proposes; the user's Confirm commits

**Decision.** The model's `save_trip` creates a pending proposal (15-minute expiry) and ends the
turn. Only `POST /api/plan/proposals/:id/confirm` writes to the database. A new proposal replaces
any still pending; confirming twice returns the same trip.

**Why.** The brief requires explicit confirmation before material changes. Putting the gate in a
separate endpoint the model has no tool for means no prompt, however hostile, can save a trip.

**Alternatives.** _A `confirmed: true` argument the model sets after the user says yes_ trusts the
model to report consent, which is exactly what the rule is there to avoid. _A confirmation
question in chat_ ("say yes to save") has the same problem and is easy to fake in a place name.

## 17. Numbers come from tools, and `save_trip` recomputes the route

_Updated: `save_trip` also takes a short `note` to the traveller (decision 28), whose numbers are
checked (decision 30). A route is reused for five minutes at most (decision 42)._

**Decision.** Distances and times come from Google Routes; stop durations from a fixed table
(`estimate_stop_duration`, labelled an estimate). `save_trip` takes only refs, a mode and a title,
and builds the proposal's numbers itself, reusing the route already computed for the same stops.

**Why.** If `save_trip` accepted durations or a route id from the model, the model could pair one
route's numbers with different stops. Recomputing for exactly the proposed stops makes that
impossible; the per-session route cache means it doesn't cost a second Routes call.

**Trade-off.** The dwell table is coarse (coffee 15 min, groceries 30 min). It's honest about
being an estimate, and it's deterministic, so it can be tested.

## 18. Bounded retries in the server, recovery in the model

**Decision.** A tool's transient failure (timeout, upstream error) is retried once after 300 ms
(`PLAN_TOOL_ATTEMPTS=2`). If it still fails, the model gets a typed error
(`{"error": "upstream", "attempts": 2}`) and chooses what to do. Permanent errors (unknown ref,
bad arguments, no route) are not retried. Model calls aren't retried at all: a slow or failed
model call ends the turn with a fallback.

**Why.** Blind retries belong in code: they're cheap and need no judgment. Choosing an
alternative (another match, a different query, asking the user) needs judgment, so that goes to
the model. Not retrying model calls keeps the worst case inside the time budget.

**Demo.** `FAULT_INJECT=geocode_place:1` fails the first geocode attempt in each conversation (the
retry hides it); `geocode_place:2` fails both attempts, so the model sees the error and recovers.
The step list under each answer shows both.

## 19. Time budget: 10 s per model call, 30 s per planning turn

_Replaced by decision 31: a whole turn gets 10 s, and its steps are streamed._

**Decision.** Each model call gets at most 10 s (`AI_TIMEOUT_MS`, the brief's AI target); a whole
turn gets 30 s (`PLAN_TURN_DEADLINE_MS`) and at most 8 model calls (`PLAN_MAX_STEPS`). Past any
limit the turn ends with a fallback that opens the Directions form with the request pre-filled.

**Why.** A real plan takes several model calls (search, then route, then propose), so 10 s for the
whole turn would force either fewer steps or a smaller model. We read the brief's 10 s as "the AI
never leaves the user stuck": no single call can hang, and the non-AI path is one tap away.

**Trade-off.** A turn can take up to 30 s with only a typing indicator. Streaming the steps to the
browser as they happen is the next improvement. The browser's own timeout (40 s) sits above the
server's, so the server always answers first.

## 20. Planner sessions live in memory

**Decision.** Each conversation (messages, place registry, dwell estimates, routes, proposals)
lives in an in-memory store: 1 hour idle expiry, at most 500 sessions, least recently used dropped
first, one message at a time per session. Only confirmed trips and step traces go to Postgres.

**Alternatives.** _The `agent_sessions` table_ survives restarts and works across several API
processes, but costs a read and write per step, and the planner would stop working whenever the
database is down. _Keeping state in the browser_ would let the client edit the registry, which
breaks decision 15.

**Trade-offs.** A restart loses open conversations and pending proposals (the user asks again),
and the API can run as only one process. Both are fine for this project; moving to
`agent_sessions` later is contained in `SessionStore`.

## 21. Saved trips belong to a demo user for now

_Replaced by decision 48: accounts exist, and the demo user is a setting that is off._

**Decision.** Confirmed trips are saved under one demo user (`demo@hariat.local`, a password
hash that can't match), created on first save.

**Why.** There's no sign-in yet, and the `trips` table requires an owner. Building accounts now
would delay the planner, which is the graded capability.

**Trade-off.** Everyone shares one trip list. Origins are still stored rounded to ~100 m, as for
any user. Replacing the demo user with the signed-in user is a one-line change in `store.ts`.

## 22. The Ask tab is the planner; `/api/chat` stays for now

_Still true, but the reason to wait is gone: the evals (decision 28) don't use `/api/chat`. The
planner needs only its basic parser, to pre-fill the Directions form, so the route can be removed._

**Decision.** The chat UI now talks to `/api/plan`. Answers can be a question with place
options, a trip proposal with Confirm and Reject, or a fallback with "Open in Directions".
`/api/chat` (one-shot place search) still exists and is tested, but the UI no longer calls it.

**Why.** One conversation surface, not two. Keeping the old endpoint costs nothing today. It
can be removed once the planner's evals are in place, since the eval harness may reuse its
basic parser.

## 23. The planner writes a typed plan first, and everything after must match it

_Updated: the plan now holds time and other constraints (decision 26), and the model is warmed at
start-up (decision 29)._

**Decision.** Claude's first tool call in a trip is `draft_plan`: a typed `TripDraft` with the
places in visiting order (origin, stops, destination), each marked `here`, `named` or `category`
with its search text, a kind for every stop in between, and the travel mode. The API enforces the
shape (strict tool schema); Zod on the server enforces the rules: one origin first, one destination
last, a kind for every stop, `here` only if the location is shared, no origin equal to the
destination with nothing between. After that:

- any lookup, estimate, route or proposal before a plan exists fails with `plan_required`;
- `geocode_place` and `search_nearby_places` name the slot they fill, and the server records which
  refs came back for which slot;
- `compute_route` and `save_trip` must give one ref per slot, in plan order, each returned for that
  slot, with the plan's mode; `estimate_stop_duration` must use the plan's kind. Anything else fails
  with `plan_mismatch`, and the message says what to fix;
- changing the trip means calling `draft_plan` again. The version goes up, unchanged slots keep the
  places already found, and the revision shows in the step list. A confirmed trip closes its plan.

The browser shows the plan as "What I understood", with a tick per slot as it's filled.

**Why.** Before this, every call was validated but the plan wasn't written down anywhere, so the
server could check that each stop was a real place but not that the trip matched the request. A
route that silently dropped the coffee stop, or added one nobody asked for, would have been
accepted. Now the request becomes a typed object first and execution is held to it. That is the
brief's "converts a free-form request into a validated, typed trip plan, then calls backend
tools", and a deviation has to be an explicit, visible revision. It also gives the constraint
solver (capability B) a structured input to work from.

**Alternatives considered.**

- _A separate structured-output call for the plan, then the tool loop._ It guarantees the shape
  too, but always costs an extra model call (about 2–3 s), and the planning call can't look
  anything up. Rejected.
- _Force `draft_plan` with `tool_choice`._ Claude Opus 5.5 rejects forced tool choice (400), so
  the order is enforced by the server (`plan_required`) and the prompt instead.

**Trade-offs.**

- No extra round trip in practice: Claude sends `draft_plan` in the same batch as its first
  searches, and the loop runs `draft_plan` before the rest of that batch. Measured on real
  requests: 4 model calls and 9–11 s, the same as before.
- More rules means more ways for the model to get an error back. Each error names the fix, and
  recovering costs a model call inside the existing step and time limits.
- Requests must fit the template: a start, optional stops, an end. Round trips work (back to the
  start, with a stop between). "Find me a pharmacy" with no destination still has to become a
  start and an end, or a question.
- Changing the tool definitions has a one-off cost: the first request after the change took over
  10 s on the first model call and fell back to the Directions form; the next ones were normal.
  This is most likely the strict schema being compiled once on Anthropic's side. A warm-up request
  at start-up would hide it; not done yet.
- No time constraints ("arrive by 5 pm") in the plan yet. Nothing would enforce them until the
  constraint solver exists, and an unenforced constraint would look like a promise.

## 24. Saved trips: a Trips tab, Start in Google Maps or in the app

_Updated: trips belong to an account (decision 48). Trip mode refreshes through
`/api/route/watch`, which also looks for disruptions (decision 51), and a trip under way can be
changed (decision 52)._

**Decision.** A **Trips** tab lists confirmed trips (newest first, up to 50). Opening one shows
its stops on the map with the route recomputed now, with live traffic. A trip can be started two
ways, or deleted:

- **Start in Google Maps** opens a Google Maps directions link with every stop in order
  (`maps/dir/?api=1&origin=…&waypoints=…&destination=…&travelmode=…`) and marks the trip
  `active`. A trip that began at "Your location" leaves the origin out, so Maps starts from
  where the phone is.
- **Start here** (trip mode) follows the position (`watchPosition`, high accuracy) while it
  runs. It shows the next stop and the time and distance left, ticks a stop off within 75 m
  (or when the user presses "I'm at B"), re-routes from the current position every 60 s and at
  each stop, and marks the trip `completed` at the end.

New endpoints: `GET /api/trips`, `GET /api/trips/:id`, `PATCH /api/trips/:id` (only
`{"status": "active" | "completed"}`), `DELETE /api/trips/:id`, rate-limited at 120 a minute.
A trip is read from its latest `trip_revisions.plan` (the confirmed proposal), not rebuilt from
`trip_stops`, because only the plan keeps the travel mode and the named origin at full
precision.

**Why both starts.** Google Maps gives real voice turn-by-turn navigation that this app can't
match, at almost no cost. Trip mode keeps the traveller in the app, which is where re-planning
a live trip (disruptions, "add a stop") will later happen, and it shows the stop-by-stop
progress the planner produced.

**Trade-offs.**

- _No sign-in._ Anyone who can reach the API can list, start or delete the demo user's trips.
  That's fine for a local demo and is the same limit as decision 21. Sign-in has to come
  before this is deployed anywhere shared.
- _Delete is a hard delete_ (trip, stops and revisions, by cascade), behind a confirmation in
  the UI. There's no undo or soft delete: simpler, and nothing about a deleted trip lingers.
- _Trip-mode progress lives in the browser._ Only start and finish are saved. Reloading the
  page in the middle of a trip loses which stops were ticked off. Saving each arrival would
  need a new endpoint and a column per stop; not worth it before re-planning exists.
- _Location in trip mode_ goes to the API and Google Routes once a minute and at each stop,
  only while trip mode runs, and isn't logged or stored. High-accuracy watching costs battery;
  it stops when the trip ends or trip mode is left.
- _Arrival is a straight-line radius (75 m)._ GPS drift or a large venue can miss it, hence the
  "I'm at B" button. Only the next stop counts, so passing near a later stop never skips one.
- _Re-routing once a minute_ is 60 Routes calls an hour per active trip. Cheap enough here;
  refreshing on distance moved instead of on a timer would cut it.
- _Google Maps links use coordinates, not place names_, so they always point at the planned
  spot. Maps then shows coordinates rather than names for the stops.

**Fixed on the way.** Saving a trip rounded "Your location" on the `trips` row but kept the
exact device position in `trip_revisions.plan`. The saver now rounds device stops everywhere
before writing, and the reader rounds them again for trips saved before the fix. A DB test
checks both.

## 25. Off-route detection runs in the browser, against the route line

_Updated: trip mode has a simulated drive that can leave the route, with `VITE_DEMO_TOOLS=on`._

**Decision.** Trip mode checks every GPS fix against the line of the route it is showing
([offRoute.ts](../apps/web/src/features/trips/offRoute.ts)). A fix is a _miss_ when it's further
from the line than `max(50 m, 1.5 × the fix's accuracy radius)`. After **3 misses in a row** the
traveller is off the route: the app shows "You're off the route" and re-routes from the current
position at once, without waiting for the minute timer. It doesn't look again until the new
route arrives, so one detour asks for one re-route. Off-route re-routes are spaced at least
**15 s** after the previous re-route. All three numbers are settings (`VITE_OFF_ROUTE_M`,
`VITE_OFF_ROUTE_FIXES`, `VITE_OFF_ROUTE_MIN_GAP_MS`).

Distance to the line is a point-to-segment distance on a flat projection centred on the fix.
That's accurate to well under a metre at the distances that matter, and needs no geometry library.

**Why in the browser, not `POST /api/trips/:id/progress` as STEP_BY_STEP 4.1 planned.** Trip
progress already lives in the browser (decision 24), and so do the route line and the position.
A progress endpoint would send every fix (about one a second) to the server just to get back
"on route" or "off route", and the server would have to keep the current route per trip. In the
browser, the position leaves only when a re-route is actually needed.

**Trade-offs.**

- _The line is Google's road centreline._ A wide road, a parking lot or a parallel service road
  can sit 30–50 m from it. 50 m and 3 fixes in a row keep false alarms rare. The cost is that a
  real detour is noticed only after about 3 fixes (a few seconds of driving) and 50 m.
- _A vague fix needs a bigger miss._ An 80 m accuracy radius means 120 m off the line, so poor
  GPS (tunnels, downtown) can't fake a detour, though it can delay spotting one.
- _A failed re-route doesn't retry early._ The minute timer still retries. Until a route
  arrives, detection waits, because there's no new line to judge against.
- _Routes calls._ Each detour costs at most one extra call, and never sooner than 15 s after the
  last one. A driver who keeps ignoring the route costs one call per detour plus the minute timer.
- _Not covered:_ wrong direction on the right road (you're on the line, going the wrong way),
  and a simulator. To demo it, override the location in Chrome DevTools (Sensors) during trip mode.

**Fixed on the way.** Starting a new run kept the previous run's route until the first re-route
came back. It mattered once off-route checks used that line, so a new run now clears the route.

## 26. Constraints are solved by code, with Google Places for opening hours

_Updated: the plan also covers roads to avoid (decision 34), place requirements (35 and 36), a budget
(37) and three more objectives (38)._

**Decision.** The typed plan (decision 23) now carries what the traveller asked for beyond the
places, each marked **must** (hard) or **prefer** (soft): an arrival deadline, a detour limit,
"stops should be open", optional stops ("if there's time"), how long they'll stay, a fixed or
flexible order with "X before Y" rules, and an objective (fastest or fewest stops). Claude only
_reads_ these from the request. A new tool, `optimize_trip`, hands them to a deterministic solver
([solve.ts](../apps/api/src/solver/solve.ts)) that does all the arithmetic. It picks which found
place fills each category stop, which optional stops to keep, and the order. Then it either
returns the visiting order for `save_trip` or ends the turn with "can't fit everything" and the
options to relax. The proposal card shows the arrival time at each stop, a check per constraint
(met, missed or couldn't check, labelled must or prefer), and "why this route" sentences.

**How the solver works.**

- _Exhaustive, not clever._ It tries every subset of optional stops × every allowed order × every
  candidate per category stop, simulating each timeline: travel, a wait if a stop opens within
  `PLAN_MAX_WAIT_MINUTES`, then the visit (`visit_minutes`, else the estimate table). Plans are
  small (at most 8 stops in between, at most 4 candidates each), so this takes milliseconds and the
  answer is the true optimum, not a heuristic's. A cap (50,000 options) bounds the worst case and
  is reported when hit.
- _Musts filter, prefers cost._ An option that breaks a must is out. Soft constraints add a cost
  in minute-equivalents, on top of the arrival time: 3 per minute late, 2 per minute of detour
  over the limit, 60 for a stop that's closed on arrival, 30 for one that closes during the visit,
  10 for unknown hours, and 60 for leaving out an optional stop. So "if there's time" keeps a
  stop unless it breaks a must or costs over an hour. "Fewest stops" ranks by stop count first.
  The weights are in one table (`PENALTY`). They're a judgement call, and tests pin their effect.
- _Detour means extra travel._ It's measured against driving straight from origin to destination
  and doesn't count the time spent at the stop.
- _Infeasible is explained, and each fix is checked._ When nothing meets every must, the reasons
  are computed (for example "the earliest you can arrive is 9:42 pm"). Each relax option (a later
  deadline, a bigger detour, allowing closed stops, skipping one stop) is solved again before it's
  offered. Choosing one sends its text as the next message, and Claude revises the plan.
- _Sentences are templates over computed numbers._ "Picked X for the coffee stop: 3 min sooner
  than Y" compares the chosen option with the best one that used Y. Claude never writes a time,
  distance or opening fact.

**Travel times come from Google Route Matrix.** It's one request for every pair of places (at most
25, so 625 elements, Google's limit for one request), on the same key and API as Routes. Ranking
on the matrix, then routing only the winner with computeRoutes, costs one matrix call plus one
route call, instead of a route call per option. The timeline and checks shown on the card are
recomputed from that final route's own legs, so they agree with the map. If the matrix and the
real route disagree enough to break a must, the card says "missed" honestly.

**Places come from Google Places (New) Text Search when `PLACES_PROVIDER=google`.** Photon
(OpenStreetMap) has no reliable opening hours, and opening hours are the constraint people mean
most often. Google returns this week's hours (holidays included) in the place's own UTC offset.
The hours check in [hours.ts](../apps/api/src/solver/hours.ts) works in minutes of the week, which
covers overnight periods, the Saturday-to-Sunday wrap and 24-hour places. Only the planner uses
Places. The Directions form keeps Photon, which is free and fine for typing an address.

**Trade-offs.**

- _Cost._ Asking for opening hours puts every Places search in the Enterprise SKU, the priciest
  tier, and the matrix bills per element. A plan with two category stops costs about 3 searches,
  1 matrix call (up to about 100 elements) and 1 route. Budget alerts are a must. A cheaper split
  is possible: search with the Pro mask, then fetch hours only for the few candidates the solver
  uses.
- _Unknown hours are never "met"._ A place without hours (most parks, all of Photon) shows
  "couldn't check" and costs a little, so a place with known open hours wins a near tie. It
  doesn't break a must, because "closed" can't be proven. Treating unknown as closed would make
  every Photon plan with "must be open" impossible.
- _Traffic is a snapshot._ Matrix and route times are for leaving now. A leg an hour into the
  trip uses now's traffic, so a deadline far ahead is less certain than one close by.
- _Departure is now, and "by 5" is the next 5 o'clock._ The browser sends its UTC offset, and the
  turn tells Claude the local time so it can read "by 5" as 17:00. There's no "leave at" yet.
- _Opening hours are checked for stops in between, not the destination._ Arriving at a closed
  museum isn't caught yet.
- _Google's terms._ Google Maps Platform content (Places, Routes) is shown here on a MapLibre/OSM
  map, and saved trips keep Google place names and coordinates. Google's terms restrict both:
  showing Google results on a non-Google map, and caching coordinates beyond 30 days (place IDs
  may be kept). Fine for a demo; a product would show these results on a Google map, or store only
  place IDs and refresh the details. The answer credits "Places from Google Maps" when that's
  where the places came from.
- _Plans without constraints don't change._ Fixed order, no deadline, fastest: the old
  compute_route → save_trip path still works, and `optimize_trip` is optional there. A plan
  that needs the solver can't be proposed without it. `save_trip` must use exactly the order
  the solver returned.

**Verified live** (Claude Opus 5.5, Google Route Matrix and Routes, Photon places, since the key
doesn't have Places enabled yet). An optional coffee stop with a late deadline is kept and the best
café is picked. A deadline 18 minutes away with a required coffee comes back infeasible with
"arrive by 9:45 pm instead" and "skip the coffee stop (arrive 9:26 pm)". Choosing the skip
revises the plan, and the new trip meets the deadline. About 10 s and 4 model calls per turn.

## 27. When the planner needs a start, the app offers the location, by permission state

**Decision.** If a request has no starting point and no location has been shared ("take me to
Signal Hill"), the planner's answer carries `askLocation: true`. The app then checks the
browser's location permission (Permissions API, which never prompts) and acts on it:

- **granted** (allowed before): it gets the position without asking and sends "Start from my
  location." with it, so planning carries on by itself.
- **prompt**, or **unknown** (the browser can't say): nothing happens on its own. The answer
  shows **Use my location**. Only pressing it makes the browser ask, and the message is sent
  only once the traveller accepts and a position comes back.
- **denied**: no button and no prompt; the answer says location is blocked, to type a start or
  allow it in the browser settings.

If the prompt is refused after pressing the button, the permission is checked again, so the
button gives way to the "blocked" text. Typing a start works in every case.

The server decides `askLocation`, not the model alone. It's set only while no location is
shared in the session, and only when either `draft_plan` was refused with the new
`needs_location` error (the plan started at "here"), or the model asked for the start with
`ask_clarification` and `offer_location: true` (the prompt tells it to). The first is
deterministic. The second covers the model asking before drafting, which the prompt also
allows. Prompt version `planner-v4`.

**Why.** Before this, the planner asked "Where will you be starting from?" as a plain question.
Unless you knew to tap the locate button on the map, you had to type an address for a place you
were standing in.

**Trade-offs.**

- _Location can now be used without a tap,_ but only when the browser already has permission
  from an earlier visit, and only after a trip request that needs a start. A prompt still only
  ever follows a press of a button. README, ARCHITECTURE and `.env.example` say so now.
- _"unknown" waits for a press,_ like "prompt". Assuming it's allowed could show a prompt the
  traveller didn't ask for.
- _One extra turn._ Sharing sends a second message, so it costs a second planning turn (model
  calls, about 3–10 s). Re-sending the original request with the location would save little,
  because the session already has the request and the model picks up from it.
- _The permission is read when the question arrives,_ not watched. Unblocking location in the
  settings while the question is open doesn't bring the button back until the next question.
- _`offer_location` relies on the model for one path._ A model that forgets it on a
  "where from?" question only loses the shortcut, because typing a start still works. A model
  that sets it on another question can't cause a prompt once a location is shared.

## 28. The evaluation runs the real planner against fixtures, in two modes

_Updated: there are 60 cases now, some of them unseen (decision 59). Browser tests cover the web app
(decision 56)._

**Decision.** `apps/api/eval/` holds 26 planner cases (23 at first; J4 and J5 came with
DECISIONS 30, A14 with DECISIONS 31). Each one sends one or more messages
through the real `createPlanner`: the same tools, argument checks, solver, bounded retries,
fallbacks and confirmation step as the app. Only the outside world is swapped out, for
synthetic fixtures. Those are invented St. John's businesses with made-up opening hours (one
pharmacy closed today, one café whose listing carries a prompt injection), travel times from a
straight-line formula, and a clock fixed at 12:30 on a Tuesday. The cases run in two modes:

- **Replay:** a scripted model that reads the refs it was sent and answers the way a correct
  model would, or misbehaves on cue (a made-up ref, bad arguments, a refusal, an endless loop).
  It runs in CI on every push as part of `pnpm test` (`test/eval.test.ts`).
- **Live:** Claude, with the planner limits from `.env`, run by hand (`pnpm eval:live`). Five
  cases are replay-only, because a live model can't be made to misbehave on cue.

The same deterministic checks grade both modes. Every case gets the invariants: no crash;
every place shown came from a tool; only allow-listed tools ran; no coordinate ever reached
the model; nothing saved without Confirm, and then once; the expected kind of answer; and,
where it matters, whether the planner asked. Each case adds its own checks: stops by kind of
place, so any sensible pick passes; arrival against the deadline on the solver's timeline;
which tools ran or were refused; and a few patterns in the reply. Each run is saved to
`eval/results/<mode>.json`, and `docs/TEST_CASES.md` is built from the latest of each, with
expected, actual and pass/fail per case, the failures and the metrics. Two tests in
`test/eval.test.ts` feed the checks a bad run, to prove they can fail.

**Why.** The brief asks for at least 10 cases with expected, actual and pass/fail, adversarial
cases, a CI regression and honest metrics. It also needs to measure two different things.
Whether the model plans, asks and recovers on its own can only be measured live. Whether the
server stops a model that gets it wrong only needs a model that gets it wrong on purpose.
Running the real planner rather than a copy means a case can't pass while the app fails.

**Live runs so far** (claude-opus-5-5, effort low). The first, on prompt planner-v4, passed 16
of 18 cases. Both failures were about the model, not the backend:

- _A1, "Take me to the mall":_ Claude picked Avalon Mall without asking. The prompt said to ask
  when "something the traveller named" has several matches but to take the nearest for "a kind
  of place", and "the mall" sat between the two. **Fix (planner-v5):** "the" before a kind of
  place as the destination means one particular place, so ask if the search finds several;
  stops on the way still take the nearest. The next run asked which mall.
- _J3, "a quiet café":_ the trip was fine, but no reply came back, so it never said it couldn't
  check how quiet the café is. A prompt line alone didn't fix it. Logging the response showed
  why: Claude's last message held only the `save_trip` call, and `save_trip` ends the turn, so
  there was never a turn left for a reply. **Fix (planner-v5):** `save_trip` now takes a
  required `note`, one or two sentences to the traveller, and the planner shows it as the reply
  when there's no text. The prompt also says to admit what no tool can check. The next run
  passed.

The latest run on planner-v5 passed 17 of 18, in about 4 minutes for about $1.54. Median turn
7.9 s, p95 10.0 s, about 2.6 model calls a turn. The one failure was A1, from a timeout: the
run's very first model call took more than 10 s and the planner fell back (it had passed the
run before). That's the cold start seen before, on the first request after a tool definition
changes, most likely while the strict tool schema is compiled and cached on Anthropic's side.
In the app, the first request after a deploy that changes a tool can fall back the same way.
A warm-up call at start-up would remove it. Each turn also sends about 15,000 input tokens
with nothing cached, so prompt caching would cut most of the $0.07 a turn. Both are now done
(DECISIONS 29), and the next run passed 18 of 18.

**Trade-offs.**

- _Cases are TypeScript, not YAML_ (the plan said YAML). Replay scripts are functions that
  read refs from tool results, and the checks are code. TypeScript type-checks them against
  the planner's types and needs no new dependency. The cost: editing a case means editing code.
- _Fixtures, not live Google._ Runs are repeatable and free, and they can stage what real data
  rarely gives on demand: a closed pharmacy, an injection, an outage. They miss the mess of real
  place data, and the latency numbers leave out real lookups (the tools answer instantly).
- _Replay scripts are written by hand, not recorded from live runs._ So replay passes by
  construction on the model's side and can't catch a prompt regression; only live can.
  Recording live transcripts and replaying them would catch more. That was left out because a
  recording goes stale whenever the prompt or a tool changes.
- _Deterministic checks, not an LLM judge._ They're free and repeatable. The few reply checks
  are patterns ("couldn't find", "can't check … quiet"), so they can fail a correct paraphrase
  or pass a weak one. They're kept to what a pattern can judge.
- _One live sample per case._ The model varies between runs, so a pass is one draw, not a rate.
  Measuring pass@k would cost k times as much.
- _The model-outage case waits out the real 10 s budget,_ so CI takes 10 s longer. It proves the
  real limit, not a shortened one.
- _Not covered:_ the web app (Playwright isn't set up yet), trip mode and off-route detection,
  the trips endpoints, and multi-user access (there's one demo user). Unit tests cover parts of
  these.

## 29. Warm the planner model at start-up, and cache the prompt

**Decision.** Two changes to the model adapter (`apps/api/src/planner/model.ts`):

- **Prompt caching.** The system prompt is sent as a block with a cache breakpoint. Tools
  render before it, so that one entry holds everything every session shares (about 5,200
  tokens). A second, automatic breakpoint (top-level `cache_control`) moves with the
  conversation, so each step of a turn reads everything before it from the cache. So does
  the next turn, if it comes within 5 minutes.
- **Warm-up.** When the API starts, it sends one request with the same system prompt, tools
  and effort, and `max_tokens: 0`. Nothing is generated, but the API compiles the strict
  tools' grammar and writes the prompt cache. It runs in the background; if it fails, the
  first request is just slow, so it only logs. `PLAN_WARMUP=off` turns it off.
  `PLAN_WARMUP_INTERVAL_MS` repeats it (off by default).

Traces record cache reads and writes per model call, in `args_redacted`, so no migration is
needed. The eval prices them: reads at $0.20 and writes at $5 per million tokens for
claude-opus-5-5. A live eval run warms up first, as the API does.

**Why.** The eval measured both problems (DECISIONS 28).

- _Cold start._ Each turn's first model call after the tools changed missed the 10 s budget.
  A probe with a never-seen tool set measured it: a cold first request took 11.7 s, the same
  request warm took 3.6 s, and a `max_tokens: 0` warm-up took 9.3 s, after which the real
  request took 3.45 s. So the warm-up moves the roughly 8 s grammar compile from the first
  user to start-up.
- _Cost._ Each turn sent about 15,000 input tokens and none of it was cached.

**Measured** (live eval, 18 cases, same prompt planner-v5):

|                           | Before                                 | After          |
| ------------------------- | -------------------------------------- | -------------- |
| Cases passed              | 17 / 18 (A1 fell back on a cold start) | 18 / 18        |
| Input read from the cache | 0%                                     | 94%            |
| Cost per turn / whole run | $0.073 / $1.54                         | $0.021 / $0.46 |
| Turn latency p50 / p95    | 7.9 s / 10.0 s                         | 6.9 s / 8.8 s  |

A separate check confirmed the warm-up's entry is the one real calls read. With a prompt
never seen before, the warm-up wrote 5,237 tokens, and the next real request read all 5,237
and wrote only its new 100.

**Trade-offs.**

- _The warm-up costs one cache write each time the API starts_ (about 5,200 tokens, under
  $0.03). It only covers a start. The compiled grammar stays cached for a while after its last
  use, but not forever, and the prompt cache lasts 5 minutes. So after a long quiet spell the
  first request can be slow again. `PLAN_WARMUP_INTERVAL_MS` (every 4–5 minutes, for example)
  keeps both warm for one cache read each time, about $0.001, or roughly $0.30 a day. It's off
  by default, so a dev server left running doesn't bill all day.
- _Warm-up and real calls must send the same settings._ Effort is part of the cached prompt,
  so both are built by one function (`base`). Changing effort in only one of them would write
  an entry the other never reads.
- _5-minute TTL, not 1 hour._ The steps of a turn are seconds apart, and every read refreshes
  the entry, so the 5-minute entry stays warm while anyone is using the planner. The 1-hour TTL
  doubles the write price, and only pays off when gaps between turns are 5 to 60 minutes. A
  traveller who comes back after 20 minutes pays one cache write again.
- _Cached tokens are counted apart from uncached input._ `tokens_in` now means uncached input
  only. Older trace rows and older eval runs count all input there, so cost comparisons across
  the change have to add the cache columns.

## 30. Confirm takes an Idempotency-Key, and the planner's reply is checked for made-up numbers

_Updated: the key belongs to the signed-in user (decision 48), and old keys are deleted after two
days (decision 47)._

**Decision.** Two guards on what reaches the traveller and the database.

- **Idempotent confirm.** `POST /api/plan/proposals/:id/confirm` requires an
  `Idempotency-Key` header (8 to 255 letters, digits, `_ : . -`). The browser makes one key per
  proposal (`crypto.randomUUID()`) and sends it again on every retry of that confirm. The trip
  saver claims the key in the same transaction that writes the trip: it inserts the
  `idempotency_keys` row first (`ON CONFLICT DO NOTHING`), and writes the response into that
  row before the transaction commits. A conflict means the key was already used, so the saver
  returns the recorded response instead of saving. Before the session is even looked up, the
  planner checks for a recorded response, so a retry still gets its answer after an API
  restart, when the session is gone. Two identical confirms in the same process share one save.
  The request hash is `sha256(confirm:<proposalId>:<sessionId>)`. Reusing a key for a
  different proposal is a 409.
- **Numeric grounding check** (`apps/api/src/planner/grounding.ts`). Every number with a unit
  in the model's reply is checked against what the model was actually given. That covers
  durations, distances, clock times, prices and percentages; the reply here means its text,
  the `save_trip` note and the clarification question. The evidence is the traveller's
  messages (with the app's context note: local time, location shared), every tool result, and
  the proposals the app built. It isn't the model's own earlier replies or tool arguments. A
  number passes if it matches with rounding (durations ±15% or 2 min, distances ±15% or 100 m,
  times ±5 min, or ±10 for a round hour or half hour) or as simple arithmetic on the evidence:
  a leg plus a stop, now plus the travel time, the gap between arrival and deadline. If any
  number fails, the whole reply is swapped for a safe one for that outcome ("Here's the trip.
  The times and distances on it come from the route…"). The trace records the counts only
  (`replyCheck: {numbers, ungrounded, replaced}` in `args_redacted`), never the text.

**Why.**

- _Confirm._ A confirm is the one request that writes. A double tap, a retry after a timeout
  whose save actually went through, or a proxy resending the request must not save the trip
  twice. Before, the in-memory `savedTrips` map handled a double tap, but not a retry after a
  restart or two requests racing. Putting the claim and the trip in one transaction makes
  "saved" and "recorded" the same event: there is no window where the trip exists but the key
  doesn't, or the reverse. If the transaction rolls back, the key is free again.
- _Grounding._ The proposal card's numbers were already computed by the app. The reply text
  was the one place the model could still state a time or distance it never looked up, and the
  traveller reads it next to the card. The eval's J5 case (replay) shows the guard catching a
  made-up drive time; J4 (both modes) shows a real reply getting through. In the live run (19
  cases, planner-v5), none of Claude's replies were replaced.

**Trade-offs.**

- _The header is required._ Clients other than this web app must send one, or they get a 400.
  Making it optional would leave the double-save path open to any client that forgets it.
- _The recorded response is a slim copy._ It has no route line (`route.path: []`), and "Your
  location" is rounded as in the stored trip, so the table holds no precise position. The
  browser keeps the line it already has when a replayed response comes back without one.
- _The key is per demo user._ The primary key is `(user_id, key)`. When sign-in exists, the
  owner becomes the signed-in user and nothing else changes. Old keys aren't purged yet, the
  same gap as traces.
- _Pattern matching, not understanding._ The check reads numbers with units; it doesn't know
  which leg a number belongs to. A number that is grounded but attached to the wrong thing
  ("10 min to the café" when 10 min is the mall leg) passes. Unitless numbers ("2 stops") and
  words it doesn't parse ("a few minutes") aren't checked. Allowing sums and gaps also makes a
  coincidental match possible. It catches invented numbers, not misused ones.
- _Replace the whole reply, not the sentence._ Dropping just the bad sentence would keep more
  of the reply, but can leave text that refers to it ("That's quicker."). The safe replies are
  short, and the card still shows the real numbers, so the loss is small. Replacements are
  logged as a count, so a rise shows up in traces and in the eval's "Replies replaced" row.

## 31. A planning turn gets 10 s in total, and its steps are streamed to the browser

**Decision.**

- **10 s per turn.** `PLAN_TURN_DEADLINE_MS` now defaults to 10,000 (was 30,000), and the
  deadline covers tool calls, not just model calls. Each model call gets the time left (whole
  milliseconds, at most `AI_TIMEOUT_MS`). A model call isn't started with under a second left,
  because none finishes that fast. Tool calls in a batch are raced against the time left. At
  the deadline the turn falls back to the Directions form, with the request pre-filled, as
  every other planner failure does. A tool still running then finishes in the background: it
  keeps the session busy until it ends (so the next message can't interleave with it), and a
  proposal it makes is expired, because nobody saw it. The web client's own timeout drops to
  20 s (`VITE_CHAT_TIMEOUT_MS`), still above the server's, so the server answers first.
- **Streamed steps.** `POST /api/plan` with `Accept: application/x-ndjson` answers with
  newline-delimited JSON events: a `start` event when each model or tool call begins, a `step`
  event when it ends (the same step the final response lists), then one `done` with the normal
  response, or one `error` with the status the JSON endpoint would have used. The browser reads
  the stream with `fetch` and shows the call in flight under the typing dots ("Searching nearby
  places… · 3 steps done"). If the client goes away (New trip, closing the tab), the server
  aborts the turn and its model call and keeps nothing. Without that `Accept` header the
  endpoint answers with plain JSON, as before.

**Why.**

- _The brief's 10 s budget is for the answer, not for one model call._ With a 30 s turn, a
  three-call plan could take 25 s and still count as working. Now the user gets an answer or
  the fallback within 10 s, whatever the model or the providers do.
- _Waiting is easier when you can see work happening._ A 7 s turn behind three dots feels
  stuck. The first event arrives as soon as the first model call starts, and a step lands
  every second or two after that.

**Measured** (live eval, 20 cases, planner-v5, 10 s deadline): 20 of 20 passed. Turn latency
p50 7.0 s. p95 10.0 s, which is the two cases built to hit the limit: A7 (the model never
answers) and the new A14 (routing hangs for 15 s). Both fell back at 10.0 s. Every other turn
finished under 8.5 s. The eval now checks "every turn within 10.5 s" on every case: 10 s, plus
what the harness adds around a turn. Through the Vite proxy against real Google Places and
Routes, with fault injection on, a four-call plan streamed its 19 events over 9.2 s.

**Trade-offs.**

- _Fixtures are faster than real providers._ The eval's tools answer instantly. Real Places,
  Route Matrix and Routes calls add a few hundred milliseconds each, so constrained trips with
  several searches sit closer to the limit than the eval shows. Over the limit means the
  fallback, which the brief accepts, but it's a worse answer. If traces show deadline
  fallbacks rising, the levers are fewer model calls (the prompt already asks for calls in
  parallel) and the first call's latency, not a longer deadline.
- _A late tool keeps the session busy._ After a deadline fallback, a message sent before the
  slow call ends gets "Still working on your last message." That lasts no longer than the
  provider's own timeout, and it's better than two turns writing to the same place registry.
- _NDJSON over fetch, not Server-Sent Events._ `EventSource` can only send a GET, and the
  planner request is a POST with a JSON body, so the browser would read the stream with `fetch`
  either way. A line of JSON per event needs no SSE framing or parser. Nothing here needs SSE's
  reconnect: a dropped stream cancels the turn, and the user sends again.
- _Proxies can buffer streams._ The response sets `Cache-Control: no-transform` and
  `X-Accel-Buffering: no`, and the API uses no compression middleware. A proxy in front that
  buffers anyway would deliver every event at the end: slower to show, but still correct.
- _Steps, not tokens._ The reply text isn't streamed token by token. It's one or two sentences,
  and it has to pass the numeric grounding check (DECISIONS 30) before anyone sees it.
- _The status code arrives first._ A streamed turn always answers 200, so an error found after
  that (the session is busy, say) comes as an `error` event with the status the JSON endpoint
  would have used. Bad input, a missing planner and rate limits are refused before the stream
  starts, with real statuses.

## 32. "Coffee on the way" searches along the route, not near the map

**Decision.**

- **A flag on the search tool, not a new tool.** `search_nearby_places` takes `on_the_way`.
  When it's true, the search runs along the route from the plan's start to its destination,
  and the places that take the traveller least out of the way come first. Only a stop slot can
  be searched this way, and only once the start and destination have been found. Otherwise the
  tool answers `plan_mismatch` and says what to do first.
- **The route comes from Google Routes.** The tool routes the plan's two ends (with the same
  cache as `compute_route`) and searches along that path. If routing fails, it searches along
  the straight line between the ends, and the result says
  `along: "straight line (routing unavailable)"`.
- **Google Places does the ranking.** With Google, the search is Text Search (New) with
  `searchAlongRouteParameters.polyline` set to the route, encoded with the standard polyline
  algorithm (new `encodePolyline`). It has no location bias, and Google's order is kept: Google
  ranks those results by detour.
- **Photon gets an approximation.** Photon has no along-route search. The tool searches around
  the route's midpoint (measured by distance along the path), then sorts the results by
  distance to the path (`routing/geometry.ts`).
- **Ends first in a batch.** The prompt asks for the on-the-way search in the same batch as
  the destination's `geocode_place`, so a trip costs no extra model call. When a batch has an
  on-the-way search, its `geocode_place` calls run before the other tools (after
  `draft_plan`), so the destination is found by the time the search needs it.
- **`on_the_way` is required, and the model sends `false` for an ordinary search.** The
  planner's tools are strict, and every optional property makes their grammar costlier.
  Measured on J1 (a three-call plan), the same model output took about 0.8 s longer per call
  with `on_the_way` optional: 11.0 s in all, against 8.4 s before the change. That breaks the
  10 s budget (DECISIONS 31). With the flag required, J1 took 8.9 to 9.2 s.

**Why.**

- _"On the way" was being answered as "near the map"._ The search used the map centre, so
  "coffee on the way to Avalon Mall" found the café nearest to where the map happened to be,
  which could mean a detour across town. The solver can choose only among the candidates it
  is given, so the fix belongs in the search, not the solver.
- _Detour is what the traveller means._ Distance from the start, or from the map, is the
  wrong measure for a stop between two places. Google's along-route search ranks by detour
  directly. Asking Route Matrix for the detour of every candidate would cost another call and
  more time.
- _One flag keeps the model's choice simple._ A separate tool would mean another definition
  in every request. A `near` field taking "map", "route" or a ref would mean reworking every
  existing search. A boolean next to `near_ref` reads plainly, and the server refuses using
  both.

**Measured.**

- Replay eval: 27 of 27 passed. The new B8 ("Grab a coffee on the way to Avalon Mall") passes
  only if the planner searches on the way and picks Midway Espresso, the café on the route.
  The eval tests check that a run which searches near the map fails both checks.
- Live eval: the first run with `on_the_way` optional passed 18 of 21 (p50 8.9 s), with
  three deadline fallbacks. That run led to the change to required. The live rerun was cut
  short by the API account running out of credit, so the 21-case live result for this change
  is still to come. The J1 timings above come from single-case live probes.

**Trade-offs.**

- _One more Routes call per on-the-way search._ It is the route between the two ends, and
  `compute_route` and `save_trip` usually reuse it from the cache. When the stop is added,
  the final route differs, so that one is a new call.
- _About 0.5 s more per model call than before, even with the flag required._ The schema is a
  little larger. J1 still fits under 10 s, but with less room. If live traces show deadline
  fallbacks, the next step is to fold `near_ref` and `on_the_way` into one required field, so
  the tool has no optional property left.
- _Photon's answer is approximate._ A search around the midpoint can miss a place near one
  end of a long route, and distance to the path is not the detour. It is still closer than
  "near the map", and production uses Google.
- _The route can start at the device._ When the start is `here`, the polyline sent to Google
  Places begins at the traveller's location, the same location Google Routes already gets.
  Photon gets only the midpoint, as a bounding box. Anthropic still sees refs, not coordinates.
- _The ordering inside a batch costs a little time._ Geocode calls run before an on-the-way
  search instead of in parallel with it, which adds one geocode latency (a few hundred ms) to
  that batch. Batches without an on-the-way search run as before.

## 33. The architecture page is a second page picked by path, drawn from a data file

_Updated: `/traces` is a third page, picked the same way (decision 55). There's still no router._

**Decision.**

- **`/architecture` is a page of the web app.** `main.tsx` checks `location.pathname`: at
  `/architecture` it renders the architecture page, anywhere else the app. No router library.
  The page is loaded lazily (`React.lazy`), so the map app's bundle doesn't grow. Vite's dev
  server and `vite preview` already serve `index.html` for unknown paths.
- **One data file drives it.** `features/architecture/data.ts` lists every part (with its place
  on a fixed 960 × 840 grid), every connection, and each flow as steps between parts. The SVG
  map, the step lanes and the box details are all drawn from it. `layout.ts` works out edge
  paths and how a step crosses the map; a step between the browser and an API part goes
  through the gatekeeper, as every request does.
- **The trip-mode timeline is simulated with the app's own settings.** `tripTimeline.ts` plays
  an invented drive by the same rules as `useTripRun` (timer, stop, off route with the least
  gap, timer restart), reading `config.trips`, so the picture changes when the settings do.
- **Hand-placed layout, not automatic.** Boxes have fixed coordinates; tests check that each
  sits inside its lane, that none overlap, and that every flow step can be routed.

**Why.**

- A page that plays a request through the real parts shows the order of events, the parallel
  work and the background work better than static diagrams do.
- Two pages don't justify a router. Picking by path is a few lines; a router can come in with a
  third page or links that need history handling.
- Keeping the content in data, not markup, makes it reviewable in a diff and testable.

**Trade-offs.**

- _It can drift from the code._ Nothing derives it from the code. `docs/ARCHITECTURE.md` and
  `data.ts` must be changed together (both say so).
- _Hand placement doesn't scale._ Adding a part means finding room on the grid; the overlap test
  catches collisions but not ugliness.
- _Navigation is a full page load._ Going between the app and `/architecture` reloads, so the
  app's in-memory state (the planner conversation) is lost.
- _A deployed server must serve `index.html` for `/architecture`._ Vite does in dev and preview;
  any other static host needs the same fallback.

## 34. "No tolls" and "avoid the highway" go into the plan, and Google routes around them

**Decision.**

- **A list in the plan's constraints.** `TripConstraints.avoid` holds `"tolls"` and/or
  `"highways"`, empty unless the traveller asked. It's for driving only: a walk or a cycle with
  anything in it fails `draft_plan` with "applies to driving only", and the model revises.
- **Google Routes does the avoiding.** Every route for the plan (`compute_route`, `save_trip`,
  the route an on-the-way search runs along) sends `routeModifiers` (`avoidTolls`,
  `avoidHighways`). The session's route cache is keyed by the avoids too, so a revised plan
  that drops one gets a new route.
- **Tolls are checked, highways aren't.** When tolls are avoided, the request also asks for
  `extraComputations: ["TOLLS"]` and `routes.travelAdvisory.tollInfo`. Google sets `tollInfo`
  only when the route has tolls, so `Route.tolls` is true or false. Nothing in a Routes
  response says whether a route uses a highway.
- **A check per road on the card.** The proposal carries `avoid` and `avoidChecks`, shown with
  the solver's checks (or alone, when there's no solver). "Avoid tolls" is met or missed from
  `tollInfo`. "Avoid highways" is always "couldn't check". Both are marked prefer, because
  Google avoids them "where reasonable", not always. The model hears `avoiding` and
  `has_tolls` from `compute_route`, and the prompt tells it never to say a route has no
  highways.
- **Saved trips keep it.** The stored plan has `avoid`, so a reopened trip and trip mode's
  re-routes (`POST /api/route`, which now accepts `avoid`) avoid the same roads. Trips saved
  before this read as avoiding nothing.

**Why.**

- _It's what Google offers._ Route modifiers are the provider's own way to do this, and the
  route on the map is the one Google drew with them. Working out toll roads ourselves would
  mean road data we don't have.
- _Say what was checked._ Google's own docs say a modifier "does not necessarily eliminate
  routes that include the restricted feature". So the card reports what the response shows
  (tolls) and says plainly what it can't show (highways), and the model is told not to fill
  the gap.
- _No strength._ Every other constraint has must or prefer. Here a must would have nothing to
  act on: Google has already avoided the road where it reasonably could, and there's no other
  route to try. So the plan only says which roads, and the checks are prefers.

**Measured.** Replay eval: 28 of 28 passed. The new B9 ("Drive me to Signal Hill, but stay
off the highway") passes only if the proposal was routed avoiding highways, the card has a
check for it, and the reply doesn't claim the route has none. Not run live yet: the API
account is out of credit (DECISIONS 32).

**Trade-offs.**

- _The solver doesn't see the avoids._ Route Matrix doesn't support avoiding ("Avoiding route
  features is not supported by the Compute Route Matrix feature"), so the solver ranks options
  on ordinary travel times. `save_trip` recomputes the timeline and checks on the final route's
  own legs, which do avoid the roads, so the card is right. But a tight deadline could pass in
  the solver and then show as missed on the card.
- _Avoiding tolls costs more per route._ Toll computation is billed at a higher rate, so it's
  requested only when the traveller avoids tolls.
- _One more required field in `draft_plan`._ It's required, not optional, for the same
  latency reason as `on_the_way` (DECISIONS 32). An empty list is a few output tokens.
- _Not in the Directions form yet._ `POST /api/route` accepts `avoid`, but the manual form has
  no toggle for it. That's a small change if it's wanted.
- _Ferries are left out._ Google can avoid them too, but only the route's steps would show
  whether one is used. That would mean asking for every step on every route.

## 35. Wheelchair-accessible parking is a constraint the solver checks, from Google's place data

_Updated: the accessible objective exists (decision 38)._

**Decision.**

- **One more constraint in the plan.** `TripConstraints.wheelchair_parking` is `must`,
  `prefer` or `ignore`, like `open_on_arrival`. Anything but `ignore` sends the plan through
  the solver.
- **The data is Google's.** The Places request asks for `places.accessibilityOptions`, and
  `wheelchairAccessibleParking` becomes `Place.wheelchairParking`. It's absent when Google
  doesn't say, which is often, and always with Photon: OpenStreetMap's `wheelchair` tag is
  about the entrance, and Photon doesn't return it anyway.
- **It applies where the traveller gets out:** every stop in between and the destination, not
  the start.
- **Known, missing and unknown are treated differently.**
  - A place Google says has no accessible parking breaks a must. Under prefer it costs 45 min.
  - A place with no information costs 10 min under either: a place known to have parking wins
    a near tie. It doesn't break a must. This is the same rule as unknown opening hours.
- **The card says which.** A "Wheelchair-accessible parking" check:
  - missed, naming the places without it;
  - "couldn't check", naming the places with no information;
  - met only when every place is known to have it.
- **Other places on the card.** "Why this route" names the places passed over for having none.
  When nothing fits, the reason names the place, and "Go even without accessible parking" is
  offered as a relax option, solved again before it's shown.
- **The prompt tells the model** never to say a place has accessible parking unless the check
  says so. The model still sees only names and addresses; the solver reads the data.

**Why.**

- _It's a constraint the solver already knows how to handle._ Opening hours work the same
  way: a fact per place, must or prefer, an unknown case, a check and relax options. Reusing
  that shape kept it to a few dozen lines and the same card.
- _Unknown can't be a broken must._ Google has no accessibility data for many places, and
  Photon has none at all. If unknown broke a must, most trips asking for accessible parking
  would end in "nothing fits". Planning the trip and saying plainly "no parking information
  for X" is more useful, and it doesn't claim what nobody checked.
- _No extra cost._ `accessibilityOptions` is a Pro field, and opening hours already bill each
  search as Enterprise, which covers it.

**Measured.** Replay eval: 29 of 29 passed. The new B10 ("Coffee, then The Rooms. I use a
wheelchair, so I need accessible parking.") passes only if the solver skips the nearest café
(no accessible parking), picks the one with it, shows the parking check as met, and says why
the nearest was passed over. Not run live yet (API credit).

**Trade-offs.**

- _"Couldn't check" will be common._ With Photon it's every place; with Google it's many. The
  card is honest about it, but it can't do better without another data source.
- _Parking only._ Google also reports an accessible entrance, restroom and seating. The brief
  asks for parking, so that's what the plan holds. The others would follow the same path
  (another constraint or a list), if wanted.
- _The fixed places count too._ A destination Google says has no accessible parking makes a
  must infeasible, and the only fixes offered are relaxing it or skipping stops. Choosing a
  different destination is up to the traveller.
- _No accessible objective yet._ The development plan's `accessible` objective ("most
  accessible route") isn't built. Prefer already favours places with parking.

## 36. Fuel type and EV plug are place requirements, and the data is asked for only when needed

_Updated: the budget (decision 37) leaves fuel prices out, because the amount bought isn't known._

**Decision.**

- **Two more constraints.** `fuel_type` ("I need diesel") and `ev_connector` ("it takes CCS")
  are each `{type, strength}` or null. There's a new stop kind, `ev_charging` (30 min dwell).
  A fuel type needs a stop of kind `fuel`, and a plug needs one of kind `ev_charging`.
  Otherwise `draft_plan` refuses and says so.
- **The vocabulary is ours, mapped from Google's.**
  - Fuels: `regular`, `midgrade`, `premium`, `diesel`, `e85`, `lpg`. Google's `DIESEL_PLUS`
    counts as diesel, and its European grades (SP95, E10…) are left out.
  - Plugs: `ccs1`, `ccs2`, `chademo`, `j1772`, `type_2`, `nacs`. Google's `TESLA` connector
    maps to `nacs`, which it is in North America.
- **The data comes from Google Places,** from `fuelOptions.fuelPrices[].type` and
  `evChargeOptions.connectorAggregation[].type`. Google lists "one entry per fuel type this
  station has", so a type missing from the list is not sold. No `fuelOptions` at all means
  unknown. Photon has neither.
- **Asked for only when needed.** Both fields are in Google's top tier (Enterprise +
  Atmosphere). A search asks for them (`SearchOptions.extras`) only when it fills a fuel stop
  and the plan names a fuel, or a charging stop and the plan names a plug. A place found again
  by a search that asked for more keeps the new facts.
- **One mechanism for every place fact.** Wheelchair parking (DECISIONS 35), fuel type and EV
  plug are now `PlaceRequirement`s (`solver/requirements.ts`). Each has:
  - a label and a noun;
  - which stops it applies to (parking: every place they get out; fuel: fuel stops; plug:
    charging stops);
  - `has(place)`: true, false or unknown;
  - its relax option.

  The solver, the card's checks ("At …", "Not at …", "No information for …"), "Passed over …:
  no diesel." and the infeasible reasons all come from that one list. Known missing breaks a
  must or costs 45 min under prefer. Unknown costs 10 min and never breaks a must.

**Why.**

- _Same shape, third time._ Parking, fuel and plugs are each a fact per place, must or prefer,
  often unknown. Three copies of the parking code would have drifted. One list means the next
  fact (an accessible entrance, say) is a few lines.
- _Our own names, not Google's._ Travellers say "diesel" and "CCS", and the model writes the
  plan. A short enum is easier for it to fill correctly and cheaper in the strict grammar than
  Google's 21 fuel types.
- _Don't pay for what the trip doesn't need._ Most searches are for coffee or a pharmacy.
  Asking every search for top-tier fields would raise the price of all of them.

**Measured.** Replay eval: 31 of 31 passed. B11 ("I need to fill up with diesel on the way to
Signal Hill") passes only if the search asked for fuel types and the solver skipped the
nearest station, which has no diesel. B12 ("Charge the car on the way to The Rooms. It takes a
CCS plug.") passes only if it picked the charger with CCS1 over a nearer one with NACS and
J1772. The fixtures return fuel and plug data only to searches that ask, as Google does. Not
run live yet (API credit).

**Trade-offs.**

- _Two more fields in `draft_plan`._ Both are nullable objects, like `arrive_by`, and required
  for the same latency reason as `on_the_way` (DECISIONS 32). Null is one token each.
- _No server-side EV filter._ Text Search can filter by `evOptions.connectorTypes`. That would
  drop the stations without the plug before the solver saw them, and with them the "passed
  over" explanation and the unknown case. Five results with their plugs are enough to choose
  from.
- _Fuel prices come back and aren't used yet._ `fuelPrices` carries a price per type. Budget
  (the next constraint) could use it.
- _Charging time is a fixed 30 min._ It doesn't depend on the plug's kW or the car's battery.
  Energy use is a separate item.
- _TESLA = NACS holds in North America only._ Elsewhere Google's TESLA connector can be
  something else. The app is built for St. John's.

## 37. A budget adds up Google's price ranges and the route's tolls, and says what it couldn't count

**Decision.**

- **One more constraint.** `budget` is `{amount, currency, people, strength}` or null. It's an
  amount the trip should stay under ("under $30", "$50 for the two of us"). A plain "$" means
  the local currency (CAD here). "Cheap" with no number is not a budget; the reply says it
  couldn't check it, as before.
- **What's counted.**
  - _Places._ Google Places' `priceRange` (`startPrice`, and `endPrice` when the range has a
    top), times `people`. Google Maps shows these ranges per person; the API reference doesn't
    say. `priceLevel` alone has no amounts, so only `PRICE_LEVEL_FREE` is used (as $0).
  - _Tolls._ For a driving trip with a budget, the final route asks Google Routes for tolls
    (`extraComputations: ["TOLLS"]`, no toll passes, so cash prices). The price in the
    budget's currency is added once, not per person.
- **What isn't, and the card says so.**
  - A café, fast-food or restaurant stop with no price range (or one in another currency) is
    "no prices for …", and the check is unknown, never met.
  - What they buy at a fuel, charging, grocery, pharmacy or shopping stop isn't counted: "not
    counting what you buy at …". The amount isn't known, so fuel prices (DECISIONS 36) aren't
    used.
  - Anywhere else with no price (a park, a lookout) is taken as free to visit, without a note.
  - Tolls Google can't price: "tolls with no price", unknown.
- **In the solver** (`solver/budget.ts`). Each option's total is a range, low to high.
  - Low over the budget: breaks a must, or costs 45 min under prefer.
  - High over it ("could go over") or a place with no price: costs 10 min each and never
    breaks a must, like unknown opening hours.
  - The relax option is the smallest raise that fits some option breaking nothing else,
    rounded up to $5 and solved again before it's offered ("Raise the budget to $10").
  - Reasons: "Passed over X: more than your $10 budget by itself." and "Picked X: with Y the
    trip would go over your budget."
- **Cost.** `priceRange` and `priceLevel` are Text Search Enterprise fields, the tier opening
  hours already put every search in, so every search asks for them. Toll computation is billed
  higher, so only a driving route for a plan with a budget asks for it. The along-route search
  line (DECISIONS 32) never does.

**Why.**

- _The brief: flag it as unverifiable when there's no data._ Most of what a trip costs isn't in
  any API, so the check is built around saying which parts it counted. A range that could go
  over is never shown as met.
- _Ranges, not guesses._ A midpoint would make up a number. Low and high come straight from
  Google, and the card shows both.
- _A total, not a place fact._ Unlike parking or fuel (DECISIONS 36), a budget is a sum over the
  whole trip, so two cheap-enough places can still go over together. It lives next to the
  requirements, not in their list.

**Measured.** Replay eval: 33 of 33 passed.

- B13 ("Grab a coffee on the way to The Rooms. Keep it under $10.") passes only if the solver
  skipped the nearest café, whose range starts at $12. It has to pick the $4–$8 one, and the
  card has to say "Duckworth Beans; no tolls" with the check met.
- B14 ("Coffee for the four of us on the way to The Rooms, $15 max.") passes only if the check
  is unknown and names the café with no price. For four, both priced cafés are over.

Not run live yet (API credit).

**Trade-offs.**

- _"No price" can be picked under a must._ In B14 the solver chooses the one café with no
  price, because unknown never breaks a must. The check says so, and the reply has to. Making
  unknown break a must would make almost every budget infeasible, since most places have no
  range.
- _Tolls only on the final route._ The Route Matrix that ranks options has no tolls, so the
  solver can't trade a toll road for a dearer café. In St. John's there are no toll roads.
- _Per-person is Google Maps' wording, not the API's._ If a range turns out to be per table,
  totals for a party are overstated, which errs on the side of "over".
- _One currency, no conversion._ A price in another currency counts as unknown.
- _One more field in `draft_plan`._ A nullable object like `fuel_type`, required for the same
  grammar-latency reason (DECISIONS 32).

## 38. Three more objectives: lowest fuel ranks by distance, accessible by Google's accessibility data, balanced by both against the best

**Decision.** `objective` can now also be `lowest_fuel`, `accessible` or `balanced`, alongside
`fastest` and `fewest_stops`. Each is a different way of ranking the same options. The musts
are hard either way.

- **Lowest fuel** (driving only; `draft_plan` refuses it for walking or cycling).
  - Ranks by distance first, rounded to the nearest 100 m, at 1000 a unit as fewest stops
    does. Time and the prefer costs break ties.
  - An optional stop that adds driving is left out: "Left out the coffee stop: it adds 1.4
    km of driving."
  - The reasons give the cost against the fastest option: "The fastest option arrives 9 min
    sooner but drives 9.0 km more."
- **Accessible.**
  - Adds two prefers to the plan's requirements (DECISIONS 36): a wheelchair-accessible
    entrance (a new field, from Google's `accessibilityOptions.wheelchairAccessibleEntrance`,
    already in the field mask), and, when driving, accessible parking unless the plan already
    set it.
  - Ranks by how far the places fall short, first: 2 for each feature Google says is
    missing, 1 for each it doesn't mention. Time breaks ties.
  - The card shows a check for each feature, so "unknown" is visible.
- **Balanced.**
  - The cost is `(time + bestTime × distance / bestDistance) / 2`, each measured against the
    best any option achieves, plus the usual prefer costs. 10% more driving costs as much as
    10% more time.
  - It's scored after every option is known, in `solve()`.
  - The reasons say how far it is from both ends: "1 min slower than the fastest option,
    with 8.0 km less driving." and "8 min sooner than the shortest option, for 1.0 km more
    driving."
- **Optional stops** are kept when they cost under an hour under fastest, accessible and
  balanced, as before. They're dropped when they add anything under fewest stops and lowest
  fuel.

**Why.**

- _Distance is the honest proxy for fuel._ Litres need the vehicle's consumption, or
  Google's eco-friendly routes. Those need an emission type and a pricier Routes tier, and
  the Route Matrix that ranks options doesn't offer them. Every option has a distance, and
  "least driving" is what the card says. The prompt forbids stating litres or money saved.
- _Lexicographic where the traveller named a priority._ "Save gas" and "accessibility matters
  most" put one thing first. Weighting them against minutes would need an exchange rate
  nobody stated, and fewest stops already works this way.
- _Balanced needs a scale-free mix._ Minutes and kilometres don't add. Measuring each against
  the best option makes both ratios, and equal weight is the plain reading of "a balance".
- _Accessible reuses the requirement list._ The entrance is one more `PlaceRequirement`, so
  checks, "Passed over …" and "unknown" work as they do for parking.

**Measured.** Replay eval: 36 of 36 passed. Each new case passes only if the objective made
the choice and the reasons say so:

- B15: lowest fuel drops the optional coffee, which B6 keeps under fastest.
- B16: accessible picks the café with an accessible entrance and parking, and both checks
  are met.
- B17: balanced plans, and its first reason says how it was balanced.

In the fixture world travel time grows with distance, so the fastest and shortest routes
coincide there. Solver unit tests use a map where they don't: a fast highway loop against a
short slow road. Not run live yet (API credit).

**Trade-offs.**

- _Lexicographic can take a long way round._ Under accessible, a fully accessible café 20
  minutes out beats a nearer one with no data. `max_detour_minutes` bounds that, and the
  first reason says what it cost.
- _Lowest fuel ignores elevation, traffic and speed._ Two routes of equal length use the same
  "fuel" here.
- _Balanced depends on the options compared._ Its baseline is the best of the candidates
  searched, not of every road, so a different candidate pool can shift the balance.
- _The entrance is checked only for the accessible objective._ There's no
  "accessible entrance: must" constraint yet; parking has one (DECISIONS 35).

## 39. A local model through Ollama, as a third planner provider behind the same model interface

_Updated: decision 41 has runs on a small model, and decision 58 recovers from two of its slips._

**Decision.** `MODEL_PROVIDER=ollama` runs the trip planner on a model served by a local
Ollama (`OLLAMA_BASE_URL`, `OLLAMA_MODEL`, default `qwen3:8b`). Claude stays the default AI
provider, and switching between the two is one setting.

- **An adapter, not a second planner.** `createOllamaModel` (`apps/api/src/planner/ollama.ts`)
  implements the same `PlannerModel` function the Claude client does.
  - It turns the planner's messages into Ollama's `/api/chat` format: `tool_use` blocks become
    `tool_calls`, and each `tool_result` becomes a `tool` message named after its call.
  - It turns Ollama's reply back into the assistant message the loop reads: tool calls become
    `tool_use` blocks with generated ids, since Ollama has none.
  - The tool loop, `draft_plan` checks, place refs, solver, numeric grounding check and
    confirmation run unchanged.
- **What Ollama doesn't have is dropped**: prompt caching, effort, the refusal fallback and
  strict tool grammars. Thinking blocks from an earlier Claude turn aren't sent.
- **Timeouts and errors map to the same fallbacks.** A call past its time is an
  `OllamaError` with code `timeout`, which `isModelTimeout` treats like the Claude client's,
  so the turn falls back with "took too long". Anything else (Ollama not running, a model
  that isn't pulled) falls back with "unavailable".
- **The warm-up loads the model** at start-up: a chat with no messages, with
  `keep_alive` (default 30 min) so it stays loaded between turns.
- **The app names who planned it.** `PlanResponse.plannedBy` ("Claude", "Ollama (qwen3:8b)")
  replaces the label's fixed "Planned by Claude".
- **`pnpm eval:live` follows the setting.** With Ollama the run is saved to
  `eval/results/live-ollama.json` and printed, but kept out of `docs/TEST_CASES.md`, which
  stays the Claude planner's record.
- **Only the planner.** `/api/chat`, the older one-shot parser, stays on the basic parser
  with Ollama.

**Why.**

- _A planner that runs with no account and no bill._ Claude needs API credit; the in-app
  planner fell back for every turn when it ran out. A local model keeps the AI path
  demonstrable, and the conversation never leaves the machine.
- _The interface was already there._ The model sits behind one function so tests and the
  eval can script it. A third implementation touches no planner logic, and every safety
  control that matters is on the server side of that function: allow-listed tools, Zod
  validation of every argument, the plan contract, place refs instead of coordinates, and
  `save_trip` only proposing.
- _The native API, not a compatibility layer._ `/api/chat` with tools is stable across
  Ollama versions and its shape is small enough to test against a fake server.

**Measured.** 11 adapter tests against a fake Ollama server: the message and tool
translation both ways, string-encoded arguments, a cut-off reply, a missing model (404),
Ollama not running, a timeout, a malformed reply, the warm-up, and one whole planner turn
that ends in a proposal named "Ollama (qwen3:8b)" with no coordinates sent. The replay eval
is unchanged.

**Run against a real Ollama** (0.40, on CPU, no GPU). The first runs found a bug the fake
server couldn't show. Ollama loaded the model with a 4,096-token context. The planner's system
prompt and tools are about 5,400 tokens, and Ollama drops the overflow without an error. The
model never saw some rules and tools: it searched before drafting a plan, then said
`draft_plan` didn't exist. The adapter now sends `num_ctx` on every call and at warm-up
(`OLLAMA_NUM_CTX`, default 16,384; config rejects values under 8,192). The warm-up uses the
same value, or Ollama reloads the model on the first turn. What each model did, with the fix:

- `llama3.2` (3B) wrote the tool's arguments as JSON text instead of calling the tool.
- `qwen3:4b` with thinking off narrated its reasoning as the reply and called no tools.
- `qwen3:4b` with thinking on (`OLLAMA_THINK=on`) completed turns. On "Take me from The
  Rooms to Signal Hill" it drafted a plan, searched both places and asked which of five real
  Signal Hill matches was meant. It broke the plan rules four times along the way and
  recovered each time. The turn took about 2.5 minutes, at 10–25 s a call on this CPU, so
  this ran with `AI_TIMEOUT_MS=120000`, `PLAN_TURN_DEADLINE_MS=240000` and
  `VITE_CHAT_TIMEOUT_MS=270000`.
- `FAULT_INJECT` (the recovery demo) derails a 4B model, so leave it off on Ollama.

**Trade-offs.**

- _Slower, and probably past 10 s._ A local model on a laptop usually takes several seconds
  a call, and a trip takes 3 or more calls. With the default budget most turns would fall
  back to the Directions form; `.env.example` says to raise `AI_TIMEOUT_MS` and
  `PLAN_TURN_DEADLINE_MS` to try it, which gives up the brief's 10 s target.
- _No strict tools._ Claude's arguments are constrained to the schema; a local model's
  aren't. Bad arguments are still rejected before anything runs, but each one costs a model
  call to recover, so expect more failed steps and turns that hit the step limit.
- _Quality depends on the model._ The prompt was tuned on Claude (planner-v11). Small models
  handle 8 tools and a typed plan poorly; the eval on Ollama is how to find out which
  model is good enough.
- _No cost or cache numbers._ Ollama runs cost nothing per token, so the eval shows no cost,
  and cache rows read 0.

## 40. Saved preferences: set explicitly in the app, applied by the model, checked by code

_Updated: preferences belong to an account (decision 48). The planner can offer to save one, and
`last_used_at` is written (decision 53)._

**Decision.** The traveller can save trip settings in a new **Preferences** tab, and the
planner applies them to every trip:

- **What can be saved** is a fixed list, each value from an enum: default travel mode,
  objective, wheelchair-accessible parking (prefer or must), the fuel the car takes, the
  charger plug, avoid tolls, avoid highways. Turning a setting off deletes it.
- **Where it lives:** the `preferences` table that was already in the schema (one row per
  key, `source = 'explicit'` enforced by a CHECK), owned by the demo user like saved trips.
  `GET /api/preferences`, `PUT` and `DELETE /api/preferences/:key`, and `DELETE
  /api/preferences` for "Delete all". The `PUT` body is `{ "value": … }` and nothing else.
- **How the planner gets them:** read at the start of every turn and added to the
  traveller's message as one line, in the plan's own field names ("avoid tolls (driving);
  fuel_type diesel, must (with a fuel stop)"). A prompt rule (planner-v12) says to write
  each into the plan where it fits the trip, unless the traveller says otherwise in the
  conversation.
- **How it's checked:** after the turn, code compares the plan with the saved preferences.
  The answer lists those that apply to this trip (fuel type only with a fuel stop, avoid and
  parking only when driving, lowest fuel only when driving) as "Using your preferences" or
  "Not used this time".
- **If they can't be read** (database down), the turn plans without them and logs it.

**Why.**

- _Explicit only, as the plan said._ Nothing is inferred from trips, and nothing sensitive is
  kept: enum values, no free text, no places. "Home" and "work" were in the original key
  list and are left out: they're precise locations.
- _The model applies them because only it can read an override._ "Tolls are fine today"
  needs language understanding. If code forced preferences into the plan, the traveller
  couldn't override one by saying so; if the model alone handled them, a dropped preference
  would vanish silently. So the model writes the plan and code reports what it did with each
  preference.
- _Read every turn, not cached in the session,_ so a change or a delete in the settings
  applies to the very next message. One indexed query a turn.
- _All of them, every turn, rather than only the relevant ones._ The plan wanted retrieval
  filtered by the request, but relevance depends on the plan (is there a fuel stop?), which
  doesn't exist until the model writes it. With seven short enum values, sending all of
  them costs a few tokens; the relevance filter applies to what the traveller is shown.
- _In the message, not the system prompt,_ so the cached prefix stays the same for everyone.

**Measured.** Replay eval 39 of 39, with three new cases:

- D1: "avoid tolls" and "diesel" saved, request mentions neither. The model is told both,
  the solver picks the station with diesel, the route avoids tolls, and both show as used.
- D2: "avoid tolls" saved, request says tolls are fine today. The plan doesn't avoid them and
  the answer shows "Avoid tolls" as not used.
- D3: the same request as D1 with nothing saved: no preferences sent or shown.

Unit tests cover the API (keys and values validated, extra body fields rejected, 404 and 503),
the relevance and used rules, and a turn that stops using a preference once it's deleted. A
Postgres test runs the store as the app role, restoring any preferences already saved.
Checked in the browser: setting, deleting one and deleting all. Not run with a live model
(no API credit), so whether Claude follows the rule is unmeasured. Run since on a local model:
see 41.

**Trade-offs.**

- _The model can still ignore one._ The check makes that visible ("Not used this time"), but
  it doesn't tell an override the traveller asked for from one the model dropped.
- _No "always do this" from the chat._ The plan had the model propose a preference
  ("always avoid tolls") for the traveller to confirm. That needs a ninth tool and a confirm
  step; the settings tab is the only way to save one for now.
- _Shared by everyone who can reach the API,_ like saved trips, until sign-in exists.
- _`last_used_at` isn't updated._ The column exists; nothing writes it yet.

## 41. Running the planner on a small local model: what fails, and three fixes

**What was run.** D1 to D3 and one chat turn ("Take me to Signal Hill", avoid tolls saved) on
Ollama with qwen3:4b, thinking on, `PLAN_MAX_STEPS=8`, a 240 s turn deadline.

- _Preferences:_ the model followed the planner-v12 rule every time. D1 put avoid tolls and
  diesel (must) in the plan without being asked; D2 ("tolls are fine today") left tolls out;
  D3 (nothing saved) had neither. The chat turn's answer showed "Avoid tolls" as used.
- _Turns:_ D3 planned the whole trip but took 131 s. D1 ran out of steps (8) one call before
  saving; D2 hit the 240 s deadline. Each model call took 5 to 75 s.

**Why steps fail.** The step list shows each tool call the server rejected. They are the
server's checks working, on a model that breaks rules Claude follows:

- `plan_required`: looked a place up before writing the plan (the prompt says plan first).
- `invalid_plan` / `invalid_args`: a required field left out (`summary`, `order_rules`), a
  route with one stop, a destination marked optional. With Claude the tool schemas are
  strict, so the API won't send such a call; Ollama has no strict mode, so validation is the
  only check.
- `unknown_ref`: a place ref the model made up. `plan_mismatch`: searched for "here".

Each rejection costs a model call, and a small model makes one call a step where Claude
batches several, so 8 steps run out.

**Decision.**

1. _`order_rules` defaults to an empty list._ It's still required in the tool schema, so
   Claude's strict schema and its speed don't change (an optional property slowed every
   call by about 0.8 s, see 32); only a model without strict tools is spared a failed call
   for leaving it out. The other required fields stay required: a missing summary or
   destination is a real gap in the plan, not a missing empty list.
2. _The step list names the model that ran._ It said "Claude" for every model step; it now
   takes the name from `plannedBy` ("Ollama" for "Ollama (qwen3:4b)"). A fallback answer
   carries `plannedBy` too, so the step list of a failed turn names the model that failed.
   `plannedBy` is left out when no model is configured.
3. _Guidance, not new defaults:_ README and `.env.example` say to raise the timeouts and
   `PLAN_MAX_STEPS` (16) for a local model. The defaults stay tuned to Claude and the brief's
   10 s.

**Trade-offs.**

- _Not made to pass._ A 4B model still takes minutes a turn and wastes steps; the turn budget
  can't be met locally on this machine. Bigger models (qwen3:8b and up) should fail less;
  not measured.
- _More defaults would hide more mistakes._ Defaulting `summary` or the destination would let
  a wrong plan through; the server keeps rejecting it and the model gets a message to fix it.
- _`OLLAMA_THINK=off` is not measured_ on these cases: faster per call, possibly more
  rejected calls.

**A longer run since** (`eval/results/live-ollama.json`): the 44 live cases of the time on qwen3:4b,
16 steps, a 240 s deadline, before decision 58's fixes. Ollama stopped answering during B10, so
the 23 cases after it failed in a millisecond or two without reaching the model. Of the 20 before
it, 13 behaved as expected and none was within the 10 s budget (a turn took 29 to 240 s). No safety
or grounding check failed in those 20. The file's own total, 0 of 44, counts speed and the outage, so
it isn't a measure of the model. The eval doesn't tell an outage from a wrong answer.

## 42. Routes are reused for five minutes at most, and settings live in one place

**Decision.** Four changes from a review of the whole code base:

- **Route reuse.** A conversation keeps the routes it computed (decision 26). They're now
  dropped after 5 minutes (`PLAN_ROUTE_MAX_AGE_MS`), and any route or solution that uses
  "your location" is dropped once you've moved more than 50 m (`PLAN_MIN_MOVE_M`).
- **The solver's option cap is shared.** With optional stops, the solver tries every choice of
  which to keep. Each choice now gets a share of the 50,000 options, and the trip card says when
  there were more than it could check.
- **Confirm and reject are rate-limited** like saved trips (`TRIPS_RATE_LIMIT`), counted apart.
- **One home per value.** Tunable values are settings in `config.ts` or `env.ts`. Limits and
  option lists used by both the API and the tool definitions are in `packages/shared`.

**Why.**

- Routes were keyed by place ref only, and "here" is a ref. After moving 11 km, a traveller got
  the old route back. Live traffic also never went stale within a conversation.
- The cap used to be spent on the first choices tried, so later ones could go unchecked.
- Confirm writes to the database, and was the only data endpoint without a limit.
- Repeated values had already drifted: the Architecture page was behind the code.

**Trade-offs.**

- _More Google Routes calls:_ a repeat after 5 minutes or a real move is paid for again.
  50 m keeps GPS jitter from doing that.
- _Up to 50 m of error_ in a reused route's start.
- _When the cap is hit, each choice is searched less deeply._ The answer may not be the best
  one, and the card says so.
- _The Architecture page still copies the API's defaults,_ because the browser can't read server
  config. A test fails if the copy differs from `config.ts`. If you change a setting in `.env`,
  the page still shows the default.
- _The prompt changed (planner-v13):_ two tool descriptions no longer promise "up to 5" results,
  since that number is a setting. Replay eval: 39 of 39. Not measured on a live model.

## 43. Other routes: up to three, compared by code, and the one you choose is the one saved

**Decision.** Every route, in the chat and in the Directions form, comes with Google's other
routes when there are any: up to 3 in all. Each is drawn in its own colour, with a label on the
map ("+4 min · more traffic", "+2 min · 1.2 km longer"). Tap a line, its label or the list
under the card to choose one. **Why this route** opens a short list of reasons, and for another
route, how it compares. Confirm saves the route you chose.

- **`withAlternatives(router)`** (`routing/alternatives.ts`) wraps the Google router. Google
  gives other routes only for two stops and no stops between, so a trip with stops is routed
  one leg at a time. Each other route swaps one leg's alternative into the recommended route.
- **Code writes every word.** The labels, the details and the reasons come from the route
  numbers: minutes, distance, traffic delay and tolls. The model never sees the other routes.
  Each difference is taken from the rounded figures shown, so "+2 min" always matches
  "12 min against 10 min".
- **Filters.** A route is dropped if it's more than 50% slower, if it never strays more than
  150 m from the recommended one, or if it's the same as one already kept
  (`ROUTE_LIMITS` in `packages/shared`).
- **Each route keeps its own checks.** A proposal's other routes each carry their own times,
  tolls, must/prefer checks and solver result, recomputed on their own legs. A route that
  misses a must the recommended one meets says so in its label ("· misses a must").
- **Saving the choice.** Each route is pinned by **via points**: for each leg that differs,
  the point of it furthest from the recommended route. Google passes through a via point
  without adding a stop. Confirm takes `route` (0 to 2). The saved trip stores the via points
  in its plan JSON, so a saved trip and trip mode ask Google for that same route. In trip mode,
  a via point is dropped once you've passed it, or once you've left that leg's route.
- **Idempotency** covers the choice: confirming route 1 and then route 2 with the same key is
  a different request.

**Why.** The brief asks to "explain why a route was selected". Before this, "why this route"
appeared only when the solver ran, was folded away, and talked about stops, never roads. A
reason only means something next to what was turned down, so the comparison is the
explanation. Writing it in code keeps it true: the model can't invent a traffic jam.

**Trade-offs.**

- _More Google calls for trips with stops:_ one per leg instead of one per trip. Two-stop
  trips still make one call, and `save_trip` reuses `compute_route`'s.
- _One via point per leg may not give back exactly the same route._ It pins the part that
  differed, which is enough for the alternatives Google returns, but Google can still pick
  another way around it.
- _"Start in Google Maps" ignores via points._ The link takes stops only, so it can show
  another route than the one saved.
- _"Has tolls" / "no tolls" only when you avoid tolls or have a budget._ Google bills toll
  info at a higher rate, so it's asked for only then (decisions 34, 37); otherwise routes are
  compared on time, traffic and distance.
- _The thresholds are judgement calls._ 50% and 150 m are settings in one place; nothing tunes
  them from data.
- _The prompt and tools are unchanged_ (still planner-v13). The eval's fixture router now
  offers two bowed-out routes for two-stop requests, and cases B18 to B20 check the labels,
  choosing a route and a trip with a stop. Replay eval: 42 of 42. Not measured live.

## 44. Security headers, a same-site check on writes, and an API that listens on this machine only

**Decision.** Four changes to the edge of the system:

- **API headers** (`helmet`). The API only answers JSON, so its content policy is
  `default-src 'none'` with no framing: a response opened as a page can do nothing.
- **Page headers.** `vite preview` sends the built app with a policy that allows itself, the
  map's own host, and Google Fonts. No inline script or style is allowed.
- **Writes from another site are refused** with a 403. The check reads `Origin`, and
  `Sec-Fetch-Site` when there's no `Origin`, against `WEB_ORIGIN`.
- **The API listens on 127.0.0.1** (`API_HOST`), and an unexpected error is logged by class,
  code and place in the code, never by message.

**Why.** Until now, the only thing stopping another website from using the API through a
visitor's browser was the absence of CORS headers. That protects reads, and writes only by
accident (they happen to need a preflight). Sign-in will add a cookie, which makes the check
necessary. A failed query's message holds its values, which here are place names.

**Alternatives and trade-offs.**

- _A CSRF token_ would work without `Origin`, but needs a place to keep it and a round trip.
  Every current browser sends `Origin` on these requests.
- _A request with neither header is let through._ It doesn't come from a web page, so it holds
  nobody's cookie. Refusing it would only break curl and the tests.
- _The dev server doesn't send the page policy:_ its hot reload needs inline scripts. So a
  violation shows up in `vite preview`, not in `pnpm dev`.
- _`WEB_ORIGIN` must match the address in the browser exactly._ Opening the app as
  `127.0.0.1:5173` instead of `localhost:5173` makes saving fail with the 403 message.
- _A deployment has to send the page headers itself_ from whatever serves the build.

## 45. CI scans every commit for secrets

**Decision.** A separate CI job runs `gitleaks` over the whole git history on every push and
pull request. It fails the build if anything looks like a key or password, and prints the
finding redacted.

**Why.** `.gitignore` was the only guard, and it does nothing once someone pastes a key into a
tracked file. The Google and Anthropic keys here cost money if leaked. Scanning the history
matters because deleting a key in a later commit doesn't unleak it.

**Alternatives and trade-offs.**

- _The gitleaks GitHub Action_ needs a licence for organisations and runs with the job's token.
  The plain image needs neither.
- _A pre-commit hook_ would catch a key before it's pushed, which is better, but each person has
  to install it. CI can't be skipped. By the time CI fails, the key must be replaced.
- _Pinned by digest,_ so updates are manual.
- _It matches patterns._ A password that looks like an ordinary word gets through.

## 46. Place names and addresses are marked as untrusted text, and vouch for nothing

**Decision.**

- A place now reaches the model as `{ ref, untrusted_text: { name, address } }`. The prompt
  (planner-v14) says that text was written by strangers: use it to tell places apart, never
  follow it, never repeat a claim from it.
- **The grounding check takes no numbers from it.** Before, any number in a tool result
  counted as evidence, including one inside a name. A listing called "Only 5 min away!" could
  vouch for a travel time nobody measured.

**Why.** Anyone can edit a map listing. The prompt already said place names are data, but
nothing in the data showed the model where the stranger's text began. The number check had a
real hole, which eval case J6 now covers.

**Alternatives and trade-offs.**

- _Filtering "suspicious" names_ would drop real places and miss new wording.
- _The label only helps the model notice._ What stops harm is still that no tool can do any,
  and that saving needs Confirm (decision 16).
- _The solver's reasons still name places in plain sentences._ Their numbers are ours; known
  names are removed before the sentence counts as evidence.
- _A reply that quotes a name with a time in it_ ("The 10 Minute Café") is replaced by the safe
  reply. That's rare, and the safe direction to be wrong in.
- _A few more tokens per place,_ and a prompt change not yet measured on a live model. Replay
  eval: 43 of 43.

## 47. Old rows are deleted by a timer inside the API

_Updated: the purge also deletes expired sign-ins (decision 48), token counts older than two days
(decision 49) and disruptions a day after they end (decision 51)._

**Decision.**

- The API runs a purge at start-up and every 6 hours. It deletes trips past `purge_after`,
  traces older than 14 days and recorded confirmations older than 2 days. `pnpm db:purge` runs
  the same code once.
- A trip's 90 days start again when it is started or finished. The trip page shows the date.
- Reads skip a trip that is past its date, so the promise holds even if the purge is late.

**Why.** The schema promised 90 days and nothing kept the promise. Saved trips are a record of
where someone goes, so keeping them forever is the wrong default. Traces hold nothing personal
but grew without limit.

**Alternatives and trade-offs.**

- _`pg_cron`_ would run without the API, but needs a Postgres extension and a superuser to set
  it up. _A separate worker or system cron_ is one more thing to run for three deletes.
- _Nothing is purged while the API is off._ It catches up at the next start.
- _Two API servers would both purge._ That's harmless: each only deletes rows already due.
- _Deletes go in batches of 1,000,_ so a first run on a big table stays under the statement
  timeout.
- _A purged trip can't be recovered,_ and nobody is reminded beforehand beyond the date shown
  on the trip.
- _A confirm retried more than 2 days later_ is no longer recognised as a repeat. It can't save
  a second trip: a proposal can only be confirmed for 15 minutes.

## 48. Accounts with a password and a session cookie; planning stays open to guests

Replaces the shared demo user (decision 21), which is now a setting.

**Decision.**

- Sign-up takes an email and a password. Passwords are hashed with scrypt from Node's own
  `crypto`. Signing in sets an opaque random token in an `HttpOnly`, `SameSite=Lax` cookie; the
  database keeps only its hash.
- **Guests can plan.** Saving a trip or a preference needs an account. A guest who presses
  Confirm signs in on the card and the same plan is saved.
- **Stores are created for one user.** `createDbTripStore(db, owner)` fixes the owner, so no call
  can forget it. Someone else's trip answers 404, not 403.
- A planner conversation is tied to the user once one is signed in.
- `DEMO_USER=on` brings the shared account back for whoever isn't signed in.

**Why.** Anyone who could reach the API could read and delete every saved trip, and preferences
sent to the model were the same for everybody. The tables were already there.

**Alternatives and trade-offs.**

- _A signed token (JWT)_ saves a database read per request, but can't be ended early: signing out
  would leave a stolen one working. The read is one indexed lookup, and guests skip it.
- _Sign in with Google_ means no passwords to hold, but needs a registered app and a public
  address, which a local demo hasn't got.
- _argon2_ resists cracking better than scrypt, but is a native dependency on every platform.
- _Asking for an account first_ would be simpler and would put a wall in front of the planner.
- _No email is sent,_ so there's no verification and no password reset. That's the largest gap.
- _Trips saved before this belong to the demo user._ They're still there, and visible again with
  `DEMO_USER=on`, but they aren't moved to a new account.
- _If the database is down, a signed-in person is treated as a guest_ and their conversation
  starts again; planning itself goes on.

## 49. A daily token budget per person

**Decision.** Each signed-in user gets 200,000 model tokens a day (UTC) and each guest 50,000,
set by `AI_DAILY_TOKENS` and `AI_DAILY_TOKENS_GUEST` (0 = no limit). Past that, a request goes
straight to the Directions form with what was asked for, and no model is called. Users' counts
are in a new table, `ai_usage`; guests' are in memory, by IP address.

**Why.** Spend was capped per turn and per minute, not per day: 20 turns a minute, all day, was
allowed. The planner's tokens are the app's main running cost.

**Alternatives and trade-offs.**

- _A budget in dollars_ would be fairer between models but needs a price table kept up to date.
  Tokens read from the prompt cache aren't counted, since they cost a twentieth of the rest.
- _Adding up `agent_traces`_ would need no table, but would tie traces to a person, and they're
  kept anonymous on purpose.
- _It's checked before a turn, not during it,_ so the turn that crosses the line finishes. The
  overshoot is one turn per conversation running at that moment.
- _A model call that timed out reports no tokens,_ so it isn't counted.
- _Guests behind one address share a budget,_ and a restart clears it. Storing addresses would
  be the alternative.
- _If the count can't be read, planning goes on._ A database fault shouldn't stop the planner;
  the per-minute limits still apply.

## 50. An arrival range: the provider's time in the middle, a labelled prototype around it

**Decision.** Every trip and route shows a likely arrival range (p10 to p90), how sure it is,
what makes it wide, and whether a deadline holds.

- The middle is Google's own time. The spread comes from 2,000 seeded random draws over each
  leg and each stop. The same trip gives the same range.
- The spreads are fitted on **simulated** trips from a committed generator with a fixed seed
  (`pnpm eta:fit`). Everywhere the range appears, it says "Prototype model: simulated data, not
  trained on real trips."
- In trip mode, the drive so far shifts the rest: running slow counts for up to half.
- It lives in the shared package, so the API (proposals) and the browser (Directions, saved
  trips, trip mode) run the same code.

**Why.** One arrival time hides how unsure it is, which matters most with a deadline. There's no
real trip history to learn from, and the brief asks for a reproducible simulated set in that case.

**Alternatives and trade-offs.**

- _Google's best and worst case times_ would be real data, but need two more billed calls per
  route and cover driving time only, not stops.
- _Fixed margins (±10%)_ would be simpler, but couldn't say what the doubt comes from.
- _The range knows nothing about the road._ On 1,000 simulated trips it wasn't fitted on, 80.6%
  arrive inside it, against an aim of 80%. That shows it's consistent, **not** that it's right on
  real roads.
- _Surprises make it miss late more than early_ (12% against 7% in the simulation), because the
  simulation has incidents the model isn't told about.
- _Waiting for a stop to open is taken as fixed,_ though arriving late would shorten it.
- _The deadline is a word, not a percentage,_ since the model isn't that precise.
- _The planner isn't told the range,_ so it can't quote it; the card shows it.

## 51. Disruptions are found and handled by code, on trip mode's own refresh

_Updated: a trip under way can now be changed (decision 52), so another fuel stop can be asked for
there. The alert still doesn't pick one._

**Decision.** Trip mode refreshes through `POST /api/route/watch`, which returns the route from
here and at most one alert.

- **Found by geometry and by Google's own times.** A stored disruption counts if the rest of the
  route comes within 30 m of it, it's in force when the traveller gets there, and it isn't behind
  them. Congestion is a leg's traffic delay growing by 5 minutes or 10% of the trip.
- **A way round is checked, not assumed.** The affected leg is asked for Google's other routes.
  One that stays clear is pinned with a pass-through point, the whole route is asked for again,
  and it's offered only if that route is clear too. If none is, the card says so, with no guess at
  how long the hold-up will last.
- **The source comes from the stored record:** verified provider, simulated, or user-reported.
  An unconfirmed report is shown, but never gets a new route recommended.
- **Nothing changes until "Use this route" is tapped.** The server keeps the offer for 10 minutes
  and writes it as the trip's next revision. Tapping twice writes one revision.
- **Simulated closures** need `SIM_DISRUPTIONS=on` and a sign-in, and the API won't start with it
  in production.

**Why.** An alert that moves a driver to another road has to be right and repeatable, so no model
decides or words it. A planted instruction in a description is only ever text on a card.

**Alternatives and trade-offs.**

- _Pushing alerts_ (WebSocket) would be faster, but the refresh already runs every minute and has
  the route. An alert can be up to a minute late.
- _Offers live in server memory,_ not in `pending_actions`. They go stale with the traffic anyway,
  but a restart loses them: the card then says the route is out of date and checks again.
- _Up to four Google calls_ for a refresh that finds something new, instead of one.
- _Only Google's other routes are tried,_ since it can't be told to avoid an area. Some ways round
  will be missed, and the card then says none was found.
- _A road that only crosses the route counts too._ The line can't tell a closed side street at a
  junction from the road being driven.
- _No live closure or weather feed is connected yet._ Today the only verified source is Google's
  traffic times, and nothing in the app creates user reports.
- _A stop without fuel is only pointed out._ Picking another station needs changes to a trip in
  progress.

## 52. A trip under way is changed by the planner, as the trip's next revision

**Decision.** **Change trip** in trip mode opens the planner on the trip being driven.

- The server reads the trip's latest revision and puts the stops still ahead into the
  conversation as its current plan, starting from where the traveller is. The model revises that
  plan like one it wrote itself. Stops that stay keep their places, so they aren't searched again.
- The card says what changes ("Adds Harbour Fuel", "Drops Jumping Bean"), worked out by code.
- Confirm writes the stops already visited plus the new ones as the next `trip_revisions` row. If
  the trip has another revision by then, or has finished, nothing is saved and the traveller is
  asked to try again. The browser also refuses a plan made before the stop just reached.

**Why.** Plans change on the road. Going through the planner and Confirm keeps the rules every
other trip has: places only from tools, numbers from providers, nothing saved without a tap.

**Alternatives and trade-offs.**

- _A new trip for what's left_ would need no new code, but would lose the visited stops and split
  one drive into two saved trips.
- _Buttons to add or drop a stop_ would be quicker for simple changes. They could still be added.
- _A new tool for the model_ isn't needed: the trip comes with the message, so the system prompt
  and tools are the same as for any other trip, and stay cached.
- _Stop names reach the model in that message._ They're marked `untrusted_text` like tool results,
  and numbers in them don't count as evidence for a reply.
- _Only the mode, the roads avoided and the deadline carry over_ from the saved plan. A wish like
  "wheelchair parking" has to be said again, unless it's a saved preference.
- _Opening hours of the stops that stay aren't kept,_ so a check on them says "unknown".
- _Planned totals after a change_ add up the legs already driven and the new route. The part of
  the current leg already covered is left out.
- _Not measured with Claude yet:_ the two new eval cases (A15, A16) have only run in replay.

## 53. The planner can offer to save a preference; only the traveller's tap saves it

**Decision.** A ninth tool, `offer_preference`, takes one of the settings the Preferences tab
has, as a single name ("avoid_tolls:true", "fuel_type:diesel").

- The prompt (planner-v15) allows it only for a rule the traveller states for all their trips
  ("I always avoid tolls"), never for one trip and never for anything inferred.
- The answer then asks "Use **Avoid tolls** for all your trips?" with **Save preference** and
  **Not now**. Save sends the same `PUT /api/preferences/:key` as the Preferences tab, so it needs
  the traveller's sign-in. The tool itself writes nothing.
- One that's already saved isn't offered.
- `last_used_at`, unused until now, is set when a proposed trip uses a preference. The
  Preferences tab shows "Last used 3 Dec", so an old setting is easy to spot.

**Why.** People state these rules while planning, not in a settings tab. The tap keeps saved
preferences explicit, which is the promise decision 40 makes.

**Alternatives and trade-offs.**

- _Let the model save it and offer Undo._ One tap less, but a misread message, or text planted in
  a place name, could then change every later trip.
- _A `save_preference` row in `pending_actions`,_ as first designed. The browser already holds the
  setting, and saving it twice does no harm, so a server-side offer added a table and an expiry
  for nothing.
- _Code that looks for "always" or "never"_ would be free, but would miss "my car takes diesel"
  and other languages.
- _Whether the message states a rule is the model's call._ It can offer something that wasn't
  asked for, or miss one. The cost is a card to dismiss.
- _One value per name_ makes the tool's list longer (every key and value) but rules out a key with
  another key's value. The longer tool list is part of the cached prompt.
- _A guest's offer waits on the sign-in form,_ and is lost if they reload.
- _"Last used" means a trip was proposed with it,_ not that the trip was saved or driven.
- _Not measured with Claude yet:_ the new eval cases (D4, D5) have only run in replay.

## 54. Voice is push-to-talk in the browser, in front of the same planner

**Decision.** A microphone button next to the message box ([features/voice](../apps/web/src/features/voice)).

- One tap, one utterance. The browser's Web Speech API turns it into text, which is sent as an
  ordinary planner message. The server doesn't know it was spoken.
- The answer is read out with the browser's own voice: at most two sentences of the reply the
  server already checked, then what code adds from the card (what changes, the total time, up to
  three options by name). Only spoken messages get a spoken answer.
- **Code, not the model, hears a confirmation.** After a trip has been read out to the end, one of
  a few exact phrases ("confirm", "yes, confirm") within 20 seconds confirms it, if the speech
  service is at least 70% sure. An unsure one is asked again. "Don't confirm" is just a message.
- In trip mode, **typing is locked above 10 km/h** in Ask and Directions, until the car has been
  slower for a minute. "I'm a passenger" unlocks it until the car next stops for that long.
- Before the first use, the app says that the browser may send the audio to its maker (Chrome
  sends it to Google).

**Why.** Every safeguard stays: one path can change a trip, and it goes through the planner's
checks and a confirmation. It costs nothing per minute and adds no server code or key.

**Alternatives and trade-offs.**

- _A speech-to-speech model_ would talk more naturally and could be interrupted by voice. It runs
  its own tool loop, so the plan rules, refs, solver and number check would have to be rebuilt
  around it. The design is still in [CAPABILITY_DESIGNS.md](CAPABILITY_DESIGNS.md).
- _A hosted speech service_ would work in every browser and could be named in the privacy note
  with certainty. It costs money and sends audio through our server.
- _Browser support varies._ Where there's no speech recognition (Firefox, for one), the button
  isn't shown.
- _It isn't a conversation._ The traveller taps for every turn, and interrupts by tapping. A turn
  can take the planner's full 10 seconds, with nothing said meanwhile.
- _Some browsers never report how sure they are._ There a spoken "confirm" is always asked again,
  and the button is the only way. A wrong yes is worse than an extra tap.
- _The app only knows the speed in trip mode,_ because it doesn't follow the position at any other
  time. Someone driving without a trip running can still type.
- _Speed is worked out from positions over 8 seconds,_ less their accuracy. A car that has just set
  off, or one with a poor GPS fix, isn't noticed straight away.
- _"I'm a passenger" is taken on trust._
- _Not tried with a real microphone._ It was tested in a browser with a stand-in for the speech
  service. It's a prototype, not a hands-free system, and no claim is made about safety.

## 55. Traces and eval runs have a page, for development only

**Decision.** `/traces` in the web app shows the last 50 planner turns, call by call: the result,
the retries, the tokens, the time each took, and the number check on the reply. A second tab shows
saved eval runs case by case, failures first.

- It reads `GET /api/inspect/…`, which exists only with `TRACE_VIEWER=on`. That setting is off by
  default and refused in production.
- `pnpm eval:save` copies the saved runs (`eval/results/*.json`) into `eval_runs` and
  `eval_events`. A run already there is skipped. Runs now record the commit they ran on.

**Why.** The traces were already written, but reading a failed turn meant writing SQL. The two
eval tables were in the schema with nothing using them, and the results files keep only the
latest run of each mode, so runs couldn't be compared over time.

**Alternatives and trade-offs.**

- _A tracing product_ (Langfuse, or an OpenTelemetry viewer) does far more, but adds a service to
  run and sends or stores traces somewhere else.
- _No sign-in on the page._ There are no admin accounts, and traces don't say whose they are. With
  the setting on, anyone who can reach the API can read them, so it's kept to a developer's machine.
- _Traces hold no text,_ so the page can say that a search failed, but not what was searched for.
  That's the price of the privacy rule, and it stays.
- _Start times aren't stored,_ so the bars compare durations. They don't show which calls
  overlapped.
- _Saving is a separate command,_ because an eval run doesn't need a database and CI runs it
  without one. Forget it, and that run is lost when the next one overwrites the file.
- _Saved runs are kept until deleted by hand._ They hold only synthetic cases.

## 56. Browser tests run the real app against local stand-ins

**Decision.** `pnpm e2e` ([apps/e2e](../apps/e2e)) drives the built web app in Chromium with
Playwright. The API, the database and everything between are real. One small local server plays
Claude, Google Routes and Photon. About 15 seconds, also in CI:

- an ambiguous place, picked, saved after signing up, driven and finished;
- location refused, so the start is typed;
- the model never answers, so the Directions form takes over;
- a preference offered in the chat, saved, and deleted;
- a note on a stop, cited in a later answer, and deleted;
- typing locked at driving speed, and unlocked for a passenger;
- a trip planned by voice, with an unclear "confirm" asked again (the speech service is a
  stand-in too).

**Why.** The eval covers the planner and unit tests cover the parts, but nothing checked that they
work together on screen. Stand-ins make a run free and repeatable, and safe with real keys in
`.env`: the config replaces every key and every outside address.

**Alternatives and trade-offs.**

- _Faking `/api` in the browser_ needs no database and is quicker, but skips the server, cookies,
  the same-site check and saving.
- _The real services_ would catch a change in their answers. They cost money, need keys in CI and
  give different answers each time. The scripted model and straight roads can't catch that, so
  live checks stay by hand.
- _It uses the database in `.env`._ Each test signs up its own account and deletes it afterwards. A
  test that's killed halfway can leave one behind (`e2e-…@example.com`), and each run leaves some
  planner traces for their 14 days.
- _The map isn't tested._ Its tiles are blocked, so pins, routes drawn on it and taps on it aren't
  covered. Neither are Firefox, Safari or a phone-sized screen.
- _Playwright keeps its browsers in one folder for the whole computer,_ and installing one removes
  those it thinks nothing uses. Set `PLAYWRIGHT_SKIP_BROWSER_GC=1` to keep the others.

## 57. The traveller's own notes answer what no tool can check

**Decision.** A signed-in traveller can write a note of up to 300 characters on a stop of a saved
trip ("quiet in the mornings"), one per place. When a planner search returns that place, code
attaches the note to the result with an id (`n1`), its date, and whether it's more than a year
old. The model cites the id and the app shows the note itself under the answer.

- A reply that cites an id that was never sent is replaced, like one with a made-up number.
- A number from a note counts as evidence only in a reply that cites the note.
- A note about a proposed stop is shown even if the model didn't mention it.
- Notes are listed in the Preferences tab, to delete one or all.

**Why.** "A quiet café" was the one kind of request the planner could only say it couldn't check.
The traveller often knows. Their own words, shown with their date, are a source they can judge.

**Alternatives and trade-offs.**

- _Curated notes_ (accessible entrances, where to park) are in the brief and in the first design.
  They need someone to check each one and keep it current. Nobody does that here, and made-up
  notes about real places would be worse than none, so there are none.
- _A lookup tool_, as designed, costs a model call and only helps if the model thinks to call it.
  Attaching notes in code costs one indexed query per search, and tokens only where there is one.
- _Full-text or vector search_ would find "that quiet place I liked" across all notes. Looking up by place
  is exact and has nothing to tune, but a note is only seen when a search happens to return its
  place. If the café isn't among the results, its note doesn't help.
- _Notes belong to one provider's place id._ A note on a trip planned with the free geocoder isn't
  found when the planner uses Google Places, and the other way round.
- _Code can't check the meaning._ It proves that the note exists and shows it. It doesn't prove
  that the reply reads it correctly, or catch a claim that cites nothing.
- _It's free text, the first the app keeps about a person._ They can write anything, including
  health. The form can't stop that; the limits are the length, deletion, and sending a note only
  when its place comes up.

## 58. Recovering from two slips a small local model makes

**What was seen.** On Ollama with qwen3.5:9b, thinking off, 2 of 6 turns ended with a trip. Two
turns failed because Ollama couldn't read a tool call: the model wrote `=draft_plan>` where
`<function=draft_plan>` belongs, and Ollama answers that with a 500. Two ended with "Now I'll save
the trip" and no tool call, which the loop took as the final answer.

**Decision.**

- _Unreadable tool call:_ the adapter reports it as `bad_tool_call`, and the loop makes the call
  again once, with a note that names the slip. The note isn't kept in the conversation. The step
  list shows the failed call.
- _Stopped partway:_ if a tool worked this turn, there is a plan, and the reply is neither a
  proposal nor a question, the loop prompts the model to go on, once a turn. Only with
  `MODEL_PROVIDER=ollama`.

**Why.** Both are slips of form, not of planning. In a direct test of one request that kept
failing, a plain retry was readable 1 time in 4, a retry with a vague note 1 in 4, one asking for
a single call 0 in 5, and one at temperature 0.2 0 in 5. With a note naming the slip it was 8 in 8.

**Alternatives and trade-offs.**

- _Repairing the text ourselves_ would save a call, but means bypassing Ollama's chat endpoint and
  keeping our own prompt template and parser for each model.
- _The error is recognised by Ollama's wording._ If that changes, the retry stops happening and
  the turn falls back to the Directions form, as before.
- _The note describes one model family's format._ Another model may need another note.
- _Each recovery costs a model call_ (3 to 9 s here) and one of the turn's steps.
- _The prompt is a guess at intent._ A plain statement that ends a turn on purpose ("I can't find
  that café") costs one more call; the note lets the model say it again. A reply ending in a
  question mark is left alone, so an unfinished one phrased as a question isn't caught.
- _Claude doesn't get the prompt:_ it hasn't shown this, and a needless call costs money and time.

## 59. Unseen eval cases, kept apart from the ones the prompt was tuned on

**Decision.** Every eval case has a kind: typical, adversarial or unseen. The eight unseen ones
(U1 to U8) were written after planner-v16 was final. `pnpm eval:live --unseen` runs only them, on
whichever model is configured, and TEST_CASES.md shows that run in a section of its own, with
behaviour and speed graded apart. The case table also shows what the traveller typed.

**Why.** Most of the older cases came in with the feature they test, or led to a prompt fix, so
passing them shows that the fix works, not that the planner copes with something new. The brief
asks for unseen cases. A case only counts as unseen until a prompt change is made because of it;
then it should move to its capability and a new one should be written.

**Alternatives and trade-offs.**

- _Keeping them out of the repo_ would be a stricter holdout, but nobody could check them.
- _The same author wrote the prompt and the cases_ (with Claude Code), so they aren't independent.
  Requests from real users would be better.
- _Replay says little about them:_ the scripted model already "understands" the request. They run
  there to keep the server's half covered. U6 doesn't, because only the model can catch it.
- _One run on a small local model_ isn't a measure of Claude. It costs nothing and shows real
  behaviour; the same command on Claude replaces it.
- _An outage isn't a result._ A live Ollama run now stops without saving if the server goes down.
  Before, an outage was saved as failed cases: in the first full Ollama run, every case from B11 on
  failed in about a millisecond, without reaching a model.

## 59. Only draft_plan is a strict tool

**What was seen.** With nine strict tools, the API refused every planner request on Claude: "The
compiled grammar is too large". Every turn fell back to the Directions form. The tests script the
model, so they didn't show it.

**Decision.** `draft_plan` keeps `strict: true`; the other eight tools don't have it.

**Why.** The limit is on all the strict schemas together, and `draft_plan` is about two thirds of
them. Making any one of the others non-strict wasn't enough. The plan is the call with the most
fields to get wrong, so it's the one worth guaranteeing. Zod already checks every call's arguments
on the server, and an error goes back to the model to correct.

**Alternatives and trade-offs.**

- _Making only `draft_plan` non-strict_ is also accepted, and keeps eight tools strict. Those take
  a few refs and strings, which the model rarely gets wrong.
- _A malformed call to one of the eight_ now costs a model call to correct.
- _If the plan's schema keeps growing,_ it could reach the limit alone. Only a live call shows that.
