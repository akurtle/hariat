# Hariat Nav

A map with an AI trip planner: say where you're going and what you want to do on the way
("coffee, then the Avalon Mall", "from The Rooms to Quidi Vidi, stopping for gas") and Claude
plans it with backend tools: it finds the places, routes them, estimates the stops, and
proposes a trip you confirm before anything is saved. A manual Directions form does the same
without AI.

Built for the Hariat Technologies Associate AI Engineer assessment (see [Status](#status)).

## What's real and what isn't

| Part                                                 | Status                                                                                                                                                                                      |
| ---------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Places and addresses                                 | **Real**: live OpenStreetMap data from the public Photon geocoder. The planner can use **Google Places** instead (`PLACES_PROVIDER=google`), which adds opening hours.                      |
| Map                                                  | **Real**: OpenFreeMap vector tiles.                                                                                                                                                         |
| Trip planning                                        | **Claude** (`claude-opus-5-5`) when `MODEL_PROVIDER=anthropic`, calling eight server-side tools. Without it, the planner says so and opens the Directions form with your request filled in. |
| Stop durations                                       | **Estimates** from a fixed table (coffee 15 min, fuel 10 min, …), labelled as estimates.                                                                                                    |
| Saved trips                                          | **Real** rows in Postgres, listed in the **Trips** tab, but owned by a shared **demo user** until sign-in exists.                                                                           |
| Starting a trip                                      | **Google Maps** (real turn-by-turn), or **trip mode** in the app: real position and live re-routing, but arrival is judged by a 75 m radius and there's no voice guidance.                  |
| Your location                                        | **Real**, from the browser, after you tap the locate button or **Use my location**. Used without asking only if you allowed it before and a trip needs a start.                             |
| Routes, travel times, traffic                        | **Real** from the Google Routes API when `ROUTING_PROVIDER=google` (traffic-aware when driving), drawn on the map from the Directions tab. Off by default.                                  |
| Constraints (deadline, detour, opening hours, order) | **Computed** by a deterministic solver on Google Route Matrix times; Claude only reads them from your message. Traffic is a snapshot at departure.                                          |

The app makes no claims about live traffic, predictive accuracy, safety or production
readiness.

## Quick start

Needs Node 24, pnpm 12 (`corepack enable`) and Docker.

```bash
pnpm install
cp .env.example .env      # then replace the CHANGE_ME passwords (openssl rand -hex 24)
pnpm db:setup             # start Postgres, create roles, run migrations
pnpm dev                  # API on :3001, web on http://localhost:5173
```

To let Claude plan trips, set `MODEL_PROVIDER=anthropic` in `.env`, then run
`ant auth login` (or set `ANTHROPIC_API_KEY`). Without it, the planner falls back to the
Directions form. Planning also needs routing (below), and saving a confirmed trip needs Postgres.

To demo failed-tool recovery, set `FAULT_INJECT=geocode_place:2`: the first place search in
each conversation fails twice (the retry is used up), and the step list under the answer shows
the model recovering. `geocode_place:1` shows the retry alone.

To turn on routing, enable the Routes API in Google Cloud, create a key restricted to it,
then set `ROUTING_PROVIDER=google` and `GOOGLE_ROUTES_API_KEY` in `.env`. The key stays on
the server.

Every setting is listed in [.env.example](.env.example) with its default.

## Scripts

| Command             | What it does                                                    |
| ------------------- | --------------------------------------------------------------- |
| `pnpm dev`          | API and web app with reload                                     |
| `pnpm test`         | Unit and route tests (no database needed)                       |
| `pnpm test:int`     | Database tests against the local Postgres, as the app role      |
| `pnpm eval`         | Planner evaluation, scripted model; writes docs/TEST_CASES.md   |
| `pnpm eval:live`    | The same cases with Claude (needs the key; costs a few dollars) |
| `pnpm lint`         | ESLint                                                          |
| `pnpm format:check` | Prettier                                                        |
| `pnpm typecheck`    | TypeScript in every package                                     |
| `pnpm build`        | Typecheck and build                                             |
| `pnpm db:setup`     | Start Postgres and migrate                                      |
| `pnpm db:verify`    | Prove the least-privilege role setup (13 checks)                |
| `pnpm db:reset`     | Delete the database volume and start fresh                      |

CI ([.github/workflows/ci.yml](.github/workflows/ci.yml)) runs all of these on every push
and pull request, including the database checks, except the live eval. The replay eval runs
inside `pnpm test`.

## Layout

```
apps/api         Express 5 API: /api/chat, health checks, Postgres via Drizzle
apps/web         React 19 + Vite 8 + MapLibre GL 6 frontend (see apps/web/README.md)
packages/shared  Zod schemas and types shared by both
db/init          Creates the two database roles on first start
docs             Plan, architecture, decisions
scripts          verify-db-roles.sh
```

## How it works

The **Ask** tab is the planner. The model proposes; the server validates and executes:

1. The browser sends your message, the conversation id, the map centre rounded to about
   110 m, and your location only if you've shared it.
2. Claude first writes the trip down as a typed plan (`draft_plan`): start, stops, destination
   and travel mode, plus what you asked for beyond the places ("there by 5", "if there's time",
   "must be open", "any order"), each marked must or prefer. The server checks it, and every later step must match it: a route that
   drops, adds or reorders a planned stop is rejected. Changing the trip means a new plan
   version, shown under "What I understood".
3. Claude then fills the plan with `geocode_place`, `search_nearby_places`, `optimize_trip`,
   `compute_route`, `estimate_stop_duration`, `ask_clarification` and `save_trip`. With any
   constraint, `optimize_trip` hands the arithmetic to a solver: it picks the café, which
   optional stops fit and the order, checks the deadline and opening hours, and explains why. If
   the musts can't all be met, it says why and offers what to relax ("arrive by 9:45 pm instead",
   "skip the coffee stop"). A stop "on the way" is searched along the route, least out of the
   way first, not near the map. "No tolls" or "avoid the highway" routes around them where
   Google can, and the card says whether the route still has tolls. "I need accessible parking"
   skips places Google says have none, and says which places it couldn't check; "I need diesel"
   and "it takes CCS" do the same for fuel and charging stops. "Under $30" adds up Google's
   price ranges and the route's tolls, and says what it couldn't price. Each call is checked against
   an allow-list and its arguments validated before anything runs.
4. Tools return places as refs (`p1`, `here`), never coordinates, so every stop in a plan is a
   place a tool found. Distances and times come from Google Routes; stop durations from a fixed
   table.
5. A tool that fails is retried once; if it still fails, Claude gets the error and recovers
   (another try, another match, or a question). The whole turn gets 10 s, model and tool calls
   together; past that, the Directions form opens with your request filled in. While it works,
   the chat shows what it's doing ("Searching nearby places…"), streamed from the server.
6. The turn ends with a question (place options as buttons and pins), or a proposed trip:
   stops, route on the map, per-leg times, estimated stop times and totals, and, when the solver
   chose the trip, arrival times, a met / missed / couldn't-check line per constraint and "why
   this route". **Confirm** saves
   it; **Reject** discards it. `save_trip` itself never writes anything.
7. "How this was planned" under each answer lists every model and tool call, with retries and
   failures.

The **Directions** tab is the same journey with no AI at all, so it keeps working when the
planner is slow or down:

1. Each From / Stop / To field searches Photon as you type (after a short pause), through
   `POST /api/places/search`. A stop counts only once you pick a result, or "Your location";
   typed text is never routed.
2. "Get route" sends the chosen points to `POST /api/route`, which asks Google Routes.
3. The map draws Google's path with lettered stops; the panel shows the total and per-leg
   distance and time exactly as Google returned them, and whether live traffic is included.
   Changing any stop or the travel mode hides the old route until you ask again.

The **Trips** tab lists what you've saved. Open a trip to see it on the map with the route
recomputed for current traffic, then:

- **Start in Google Maps** opens Google Maps with every stop in order, for voice turn-by-turn.
- **Start here** follows your position on this map: it shows the next stop and the time left,
  ticks each stop off as you reach it (or when you press "I'm at B"), re-routes every minute,
  re-routes at once when you leave the route (3 GPS fixes in a row more than 50 m off the
  line), and marks the trip done when you finish.
- **Delete trip** removes it for good, after asking.

More in [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) (diagrams, trust boundaries, data flow),
[docs/AI_DESIGN.md](docs/AI_DESIGN.md) (the model, its settings, prompt, latency, cost and
weaknesses) and [docs/DECISIONS.md](docs/DECISIONS.md) (why it's built this way).

## Privacy and security

The full note, with retention, deletion controls, prompt-injection controls and known gaps,
is [docs/SECURITY_PRIVACY.md](docs/SECURITY_PRIVACY.md). In short:

- Location is asked for only when you tap the locate button or **Use my location** (offered
  when you ask for a trip without saying where from). If you allowed it on an earlier visit,
  that offer uses it without asking; if you blocked it, the app doesn't ask. It's held in
  memory. Once you've shared it, it goes to
  the server with planner messages (and with a Directions route that starts there), so routes
  can start from it. The model only ever sees the ref `here`, never the coordinates. It isn't
  logged; it's stored only as part of a trip you confirm, rounded to about 100 m. In trip mode
  your position is watched continuously and sent with a re-route request once a minute, at
  each stop and when you leave the route, only until the trip ends. Off-route checks run in
  the browser.
- Planner conversations live in server memory for up to an hour of inactivity and are never
  written to the database. Each planning step leaves one trace row (tool name, outcome,
  timing, tokens): no text, no coordinates, no places.
- The API connects to Postgres as a role that can't change the schema; Postgres listens on
  localhost only.
- Requests are size-limited, schema-checked and rate-limited per IP (planner 20, chat 20,
  place search 60, routes 30 and saved trips 120 per minute).
- Saved trips have no sign-in yet: anyone who can reach the API can see or delete them. Keep it
  local until accounts exist.
- The Google key is sent in a request header, never in a URL, a log line or the browser
  bundle.
- Secrets live only in `.env`, which git ignores. Only `VITE_*` settings reach the browser,
  and none of them are secret.

## Status

Done: the AI trip planner (capability A: a typed plan written first and enforced, tool loop,
and capability B phase 1: must/prefer constraints solved by code: deadline, detour, opening
hours via Google Places, optional stops, order, five objectives (fastest, fewest stops, lowest fuel, accessible,
balanced), with explanations and
relax options when nothing fits; stops searched along the route; tolls and highways avoided;
wheelchair-accessible parking; fuel type and EV plug; a budget from price ranges and tolls;
place registry, argument validation,
bounded retries, fault injection, clarification, confirmation before saving with an
Idempotency-Key, a check that the reply's numbers came from the tools, fallback to the
Directions form), saved trips (list, live-traffic route, Start in Google Maps, trip mode,
delete), the manual Directions form with routes and ETAs on the map, Google Routes,
place search, location on request, Postgres with least-privilege roles, per-step traces,
an evaluation of 36 planner cases (replay in CI; live with Claude, the last full run passed 20
of 20 with every turn within 10 s, before the on-the-way case was added; see
[docs/TEST_CASES.md](docs/TEST_CASES.md)), 352 tests (339 unit, 13 against Postgres).

Next, from [docs/DEVELOPMENT_PLAN.md](docs/DEVELOPMENT_PLAN.md): the rest of the constraints (energy use,
scenic), re-planning a trip in progress, Playwright tests of the web app, and the gaps listed
in [docs/SECURITY_PRIVACY.md](docs/SECURITY_PRIVACY.md#known-gaps) (sign-in first).
