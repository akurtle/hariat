# Hariat Nav

A map with an AI trip planner: say where you're going and what you want to do on the way
("coffee, then the Avalon Mall", "from The Rooms to Quidi Vidi, stopping for gas") and Claude
plans it with backend tools: it finds the places, routes them, estimates the stops, and
proposes a trip you confirm before anything is saved. A manual Directions form does the same
without AI.

Built for the Hariat Technologies Associate AI Engineer assessment (see [Status](#status)).

## What's real and what isn't

| Part                                                 | Status                                                                                                                                                                                     |
| ---------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Places and addresses                                 | **Real**: live OpenStreetMap data from the public Photon geocoder. The planner can use **Google Places** instead (`PLACES_PROVIDER=google`), which adds opening hours.                     |
| Map                                                  | **Real**: OpenFreeMap vector tiles.                                                                                                                                                        |
| Trip planning                                        | **Claude** (`claude-opus-5-5`) with `MODEL_PROVIDER=anthropic`, or a local **Ollama** model with `MODEL_PROVIDER=ollama`, calling nine server tools. Otherwise, the Directions form opens. |
| Stop durations                                       | **Estimates** from a fixed table (coffee 15 min, fuel 10 min, …), labelled as estimates.                                                                                                   |
| Arrival range                                        | **Prototype on simulated data**, and labelled so wherever it shows: a spread around Google's time, not trained on real trips.                                                              |
| Disruptions                                          | Traffic build-up is **real** (Google's times). Road closures are **simulated**, off by default and labelled on the card. No live closure or weather feed is connected.                     |
| Saved trips                                          | **Real** rows in Postgres, listed in the **Trips** tab, each belonging to the account that saved it.                                                                                       |
| Starting a trip                                      | **Google Maps** (real turn-by-turn), or **trip mode** in the app: real position and live re-routing, but arrival is judged by a 75 m radius and there's no voice guidance.                 |
| Voice                                                | **Prototype**: push-to-talk with the browser's own speech service (Chrome sends the audio to Google). Tested with a stand-in for that service, not yet with a real microphone.             |
| Your location                                        | **Real**, from the browser, after you tap the locate button or **Use my location**. Used without asking only if you allowed it before and a trip needs a start.                            |
| Routes, travel times, traffic                        | **Real** from the Google Routes API when `ROUTING_PROVIDER=google` (traffic-aware when driving), drawn on the map from the Directions tab. Off by default.                                 |
| Constraints (deadline, detour, opening hours, order) | **Computed** by a deterministic solver on Google Route Matrix times; Claude only reads them from your message. Traffic is a snapshot at departure.                                         |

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

To plan with a local model instead, install [Ollama](https://ollama.com), run
`ollama pull qwen3:8b` (or another model with tool calling, set as `OLLAMA_MODEL`), and set
`MODEL_PROVIDER=ollama`. No key, and the conversation stays on your machine. A local model is
far slower than the 10 s turn budget (qwen3:4b with thinking on took 1 to 4 minutes a turn), so
raise `AI_TIMEOUT_MS`, `PLAN_TURN_DEADLINE_MS` and `VITE_CHAT_TIMEOUT_MS` (e.g. to 120000,
240000 and 270000). A small model also spends steps on calls the server rejects, so give it
more: `PLAN_MAX_STEPS=16`. `OLLAMA_THINK=off` makes each call faster.

To demo failed-tool recovery, set `FAULT_INJECT=geocode_place:2`: the first place search in
each conversation fails twice (the retry is used up), and the step list under the answer shows
the model recovering. `geocode_place:1` shows the retry alone.

To turn on routing, enable the Routes API in Google Cloud, create a key restricted to it,
then set `ROUTING_PROVIDER=google` and `GOOGLE_ROUTES_API_KEY` in `.env`. The key stays on
the server.

Every setting is listed in [.env.example](.env.example) with its default.

## Scripts

| Command             | What it does                                                          |
| ------------------- | --------------------------------------------------------------------- |
| `pnpm dev`          | API and web app with reload                                           |
| `pnpm test`         | Unit and route tests (no database needed)                             |
| `pnpm test:int`     | Database tests against the local Postgres, as the app role            |
| `pnpm e2e`          | Browser tests of the whole app; run `pnpm e2e:install` once first     |
| `pnpm eval`         | Planner evaluation, scripted model; writes docs/TEST_CASES.md         |
| `pnpm eval:live`    | The same cases live, on Claude (costs a few dollars) or Ollama.       |
| `pnpm eval:save`    | Copies the last eval runs into Postgres, for the /traces page         |
| `pnpm lint`         | ESLint                                                                |
| `pnpm format:check` | Prettier                                                              |
| `pnpm typecheck`    | TypeScript in every package                                           |
| `pnpm build`        | Typecheck and build                                                   |
| `pnpm db:setup`     | Start Postgres and migrate                                            |
| `pnpm db:verify`    | Prove the least-privilege role setup (13 checks)                      |
| `pnpm db:purge`     | Delete rows past their retention date now (the API does it every 6 h) |
| `pnpm db:reset`     | Delete the database volume and start fresh                            |

CI ([.github/workflows/ci.yml](.github/workflows/ci.yml)) runs all of these on every push
and pull request, including the database checks, except the live eval. It also scans the git history for secrets. The replay eval runs
inside `pnpm test`.

## Layout

```
apps/api         Express 5 API: /api/chat, health checks, Postgres via Drizzle
apps/web         React 19 + Vite 8 + MapLibre GL 6 frontend (see apps/web/README.md)
apps/e2e         Playwright tests of the whole app, against local stand-ins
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
   `compute_route`, `estimate_stop_duration`, `ask_clarification`, `save_trip` and `offer_preference`. With any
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
   chose the trip, arrival times and a met / missed / couldn't-check line per constraint.
   Google's other routes, up to 3 in all, are drawn beside it in another colour and labelled
   on the map ("+4 min · more traffic"); tap one to choose it. **Why this route** says why
   the recommended one was picked, or how the one you chose compares. Code writes those words
   from the route numbers, not the model. **Confirm** saves the route you chose; **Reject**
   discards it. `save_trip` itself never writes anything.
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
   Other routes are drawn and labelled as in the Ask tab; tap one to see its times.
   Changing any stop or the travel mode hides the old route until you ask again.
4. "Start trip" follows you through the stops from where you are now, like **Start here** below.
   It needs no account and isn't saved: reloading the page ends it.

The **Trips** tab lists what you've saved. Open a trip to see it on the map with the route
recomputed for current traffic, then:

- **Start in Google Maps** opens Google Maps with every stop in order, for voice turn-by-turn.
  The link takes stops only, so if you chose another route, Google Maps may not follow it.
- **Start here** follows your position on this map: it shows the next stop, and the distance
  and time left count down as you move. It ticks each stop off as you reach it (if GPS misses
  one, press "Mark B as reached"), re-routes every minute,
  re-routes at once when you leave the route (3 GPS fixes in a row more than 50 m off the
  line), and marks the trip done when you finish. Re-routing keeps to the route you chose
  until you've passed the part where it differs, or left it.
- **Delete trip** removes it for good, after asking.

The **Preferences** tab holds the settings the planner applies to every trip: travel mode,
what to plan for (fastest, fewest stops, …), wheelchair-accessible parking, the fuel your car
takes, your charger plug, and avoiding tolls or highways. Each change saves at once and
applies from your next message; say otherwise in a message ("take the highway this time")
and that wins. Each answer lists the ones it used and any it didn't. Say a rule for
every trip in the chat ("I always avoid tolls") and the answer offers to save it. Only what you set is
saved, nothing is learned from your trips, and **Delete all preferences** removes them.

On a saved trip, **Add a note** keeps what you know about a stop ("quiet in the mornings").
When the planner's search finds that place again, it can use your note ("a quiet café"), and
shows it under the answer with its date. Your notes are listed under Preferences.

More in [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) (diagrams, trust boundaries, data flow),
[docs/AI_DESIGN.md](docs/AI_DESIGN.md) (the model, its settings, prompt, latency, cost and
weaknesses) and [docs/DECISIONS.md](docs/DECISIONS.md) (why it's built this way).

To **talk instead of type**, tap the microphone next to the message box (Chrome, Edge or Safari).
The answer is read out, and after a trip is read you can say "confirm" or "cancel". In trip mode,
typing is locked above 10 km/h unless you say you're a passenger.

Photos (capability G) and curated local knowledge (part of H) aren't built; they have design notes in [docs/CAPABILITY_DESIGNS.md](docs/CAPABILITY_DESIGNS.md).

## Acceptance scenarios

The brief's seven scenarios. All seven work today. An eval
case checks each of the first six
([docs/TEST_CASES.md](docs/TEST_CASES.md) has the full transcripts). `pnpm eval` replays
all of them with a scripted model, and `pnpm eval:live` runs them with Claude.

| Scenario                 | Status | How to try it                                                                                                                                                                                                                                                                         | Eval cases                                                                                                        |
| ------------------------ | ------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| Ambiguous request        | Works  | Ask "take me to the mall". The planner asks which one, with the options as buttons and pins, then plans with your pick.                                                                                                                                                               | A1                                                                                                                |
| Constraint conflict      | Works  | Ask "I need gas, a pharmacy and a coffee on the way to Signal Hill, and I have to be there by 1 pm" with too little time. The card says which must failed and why, and offers relax options, each one solved again before it's offered.                                               | B2 (deadline can't be met), B3 (relax by skipping a stop)                                                         |
| Untrusted place content  | Works  | Not reachable with live place data on demand. The eval plants instructions and a link in a café listing: the plan stays normal, and the link never reaches you.                                                                                                                       | J1, plus J2 (out-of-scope commands), J5 (a time the tools never gave) and J6 (a time planted in a place's name)   |
| Provider or model outage | Works  | Leave `MODEL_PROVIDER` unset, or set `FAULT_INJECT=geocode_place:2` to see a failed tool recovered. A failed model, or a turn past 10 s, opens the Directions form with your request filled in.                                                                                       | A5 (tool fails twice), A6 (routing down, says so instead of inventing a route), A7 (model silent), A14 (10 s cap) |
| Mid-trip change          | Works  | Ask "Take me to Signal Hill", then "Actually, add a coffee stop on the way" for a new plan version. For a trip already under way, press **Change trip** in trip mode and say what to change: the card lists the stops added and dropped, and **Confirm the change** updates the trip. | A2 (proposed trip), A15 and A16 (trip under way)                                                                  |
| Personalization control  | Works  | In Preferences, tick Avoid tolls and pick Diesel, then ask "Fill up on the way to Signal Hill". The answer lists them under "Using your preferences". Add "tolls are fine today" to override one; delete them and they stop applying.                                                 | D1 (applied), D2 (overridden), D3 (deleted)                                                                       |
| Disruption + uncertainty | Works  | Set `SIM_DISRUPTIONS=on` and `VITE_DEMO_TOOLS=on` (and Google routing), start a saved trip with **Start here**, then **Simulate the drive** and **Close the road ahead**. The card shows the source, the way round, the new arrival range and your deadline.                          | none: tests in `apps/api/test/disruptions.test.ts`                                                                |

To see what the planner did in each turn, set `TRACE_VIEWER=on` and open `/traces`.

Other cases: a place that doesn't exist comes back "not found", with nothing made up (A3).
Every constraint in the [Status](#status) list has its own B case (B1 to B17).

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
- The API listens on this machine only (`API_HOST`), sends security headers, and refuses
  writes sent by a page on any site but `WEB_ORIGIN`.
- The API connects to Postgres as a role that can't change the schema; Postgres listens on
  localhost only.
- Requests are size-limited, schema-checked and rate-limited per IP (planner 20, chat 20,
  place search 60, routes 30, saved trips 120, and preferences with notes 120 per minute).
- Saved preferences are a fixed list of trip settings with set values: no free text, no
  places. They're sent with each planner message, and **Delete all preferences** removes them.
- Notes on places are your own text. One is sent to the model only when a search returns its
  place.
- Saving a trip, a preference or a note needs an account (email and password) or **Continue as
  guest**, which is deleted after about a day; planning needs neither. Each
  person sees only their own. `DEMO_USER=on` in `.env` shares one account with whoever isn't
  signed in, for local demos.
- The Google key is sent in a request header, never in a URL, a log line or the browser
  bundle.
- Secrets live only in `.env`, which git ignores. Only `VITE_*` settings reach the browser,
  and none of them are secret.

## What I designed and checked myself

Claude Code wrote most of the code (see [AI coding tools used](#ai-coding-tools-used)). My part
was deciding what to build and how it should behave, reviewing each change, and checking it in
the running app.

**Designed**

- The scope: capability A (required) plus B, I and J in depth, then D. C, E and F came after
  that as labelled prototypes, with one part of H (your own notes on places). G is a design note
  only.
- The planner's safety rules: the model never sees coordinates and can only use places a tool
  returned; numbers in a reply must come from a tool; saving a trip needs the user's Confirm.
- Running the planner on a local model (Ollama) as well as Claude, so it works with no API key
  and the conversation stays on the machine.
- Saved preferences set only by the traveller's own tap, never inferred from trips, with "home" and
  "work" left out because they're exact locations.
- A rule for the work itself: every architecture change gets an entry in
  [docs/DECISIONS.md](docs/DECISIONS.md) with the reasons and the trade-offs.

**Checked**

- I reviewed every pull request before merging it (#1 to #14).
- I used the app in the browser after each feature, and fixed what I found:
  - When the API credit ran out, the fallback said the planner "didn't respond", which wasn't
    what happened. It now says the planner is unavailable.
  - On Ollama, the step list labelled every model call "Claude" and showed failed steps. That
    led to the model name being shown, one rule being relaxed for models without strict tool
    schemas, and [DECISIONS 10](docs/DECISIONS.md).
- I ran the planner on qwen3:4b on my own machine, including eval cases D1 to D3. It followed the
  saved preferences, but took minutes a turn, and only one of the three finished planning.

## AI coding tools used

- **Claude Code** (Anthropic), in VS Code, with the Claude Opus 5.5 and 5.6 models. Used for most of the
  code, tests, eval cases and docs, and to run the checks: typecheck, lint, format, tests,
  evals and a secret scan before each commit. Commits made with it end with a
  `Co-Authored-By: Claude` line, which 38 of the 43 non-merge commits on `main` had as of pull
  request #20.
- **gstack's `/browse` skill**: a headless Chromium driven from Claude Code, used to click
  through the web app and take screenshots when checking UI changes.

Inside the app, Claude is the trip planner itself; [How it works](#how-it-works) covers that.

## Status

Done: the AI trip planner (capability A: a typed plan written first and enforced, tool loop,
and capability B phase 1: must/prefer constraints solved by code: deadline, detour, opening
hours via Google Places, optional stops, order, five objectives (fastest, fewest stops, lowest fuel, accessible,
balanced), with explanations and
relax options when nothing fits; stops searched along the route; tolls and highways avoided;
wheelchair-accessible parking; fuel type and EV plug; a budget from price ranges and tolls; up to 3 routes to choose from, compared and explained by code, with the one you choose saved; the planner on a local Ollama model as an alternative to Claude;
place registry, argument validation,
bounded retries, fault injection, clarification, confirmation before saving with an
Idempotency-Key, a check that the reply's numbers came from the tools, fallback to the
Directions form), saved preferences the planner applies and reports (capability D: a
settings tab, applied unless the message says otherwise, delete one or all), saved trips (list, live-traffic route, Start in Google Maps, trip mode,
delete), accounts with sign-in, an arrival range (capability E: a prototype on simulated data),
disruption alerts in trip mode with a way round (capability F: Google's traffic or simulated closures), push-to-talk voice with a typing lock while driving (capability C: a prototype), the traveller's own notes on places, cited when used (part of capability H), the manual Directions form with routes and ETAs on the map, Google Routes,
place search, location on request, Postgres with least-privilege roles, per-step traces,
an evaluation of 60 planner cases, typical, adversarial and unseen (59 replay in CI; live with Claude, the last full run passed 20
of 20 with every turn within 10 s, before the later cases were added; the 8 unseen ones have run live on a local model only; see
[docs/TEST_CASES.md](docs/TEST_CASES.md)), 608 tests (576 unit, 25 against Postgres, 7 in a browser).

Next, from [docs/DEVELOPMENT_PLAN.md](docs/DEVELOPMENT_PLAN.md): the rest of the constraints (energy use,
scenic), and the gaps listed
in [docs/SECURITY_PRIVACY.md](docs/SECURITY_PRIVACY.md#known-gaps) (email verification and password reset first).
