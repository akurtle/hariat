# Hariat Nav

A map with a chat box: type where you want to go ("coffee near me", "The Rooms, then Quidi Vidi
Brewery") and it finds the places and pins them on the map, in the order you'll visit them.
Claude reads the request; a geocoder supplies every place.

Built for the Hariat Technologies Associate AI Engineer assessment. This is the foundation
stage: the trip planner, routing and ETAs come next (see [Status](#status)).

## What's real and what isn't

| Part                          | Status                                                                                                                                                     |
| ----------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Places and addresses          | **Real**: live OpenStreetMap data from the public Photon geocoder.                                                                                         |
| Map                           | **Real**: OpenFreeMap vector tiles.                                                                                                                        |
| Understanding requests        | **Claude** when `MODEL_PROVIDER=anthropic`; otherwise a **rule-based parser** (not AI). Every answer says which one answered.                              |
| Your location                 | **Real**, from the browser, only after you tap the locate button.                                                                                          |
| Routes, travel times, traffic | **Real** from the Google Routes API when `ROUTING_PROVIDER=google` (traffic-aware when driving), drawn on the map from the Directions tab. Off by default. |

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

To let Claude read requests, set `MODEL_PROVIDER=anthropic` in `.env` and either run
`ant auth login` or set `ANTHROPIC_API_KEY`. Without it, the rule-based parser answers.

To turn on routing, enable the Routes API in Google Cloud, create a key restricted to it,
then set `ROUTING_PROVIDER=google` and `GOOGLE_ROUTES_API_KEY` in `.env`. The key stays on
the server.

Every setting is listed in [.env.example](.env.example) with its default.

## Scripts

| Command             | What it does                                               |
| ------------------- | ---------------------------------------------------------- |
| `pnpm dev`          | API and web app with reload                                |
| `pnpm test`         | Unit and route tests (no database needed)                  |
| `pnpm test:int`     | Database tests against the local Postgres, as the app role |
| `pnpm lint`         | ESLint                                                     |
| `pnpm format:check` | Prettier                                                   |
| `pnpm typecheck`    | TypeScript in every package                                |
| `pnpm build`        | Typecheck and build                                        |
| `pnpm db:setup`     | Start Postgres and migrate                                 |
| `pnpm db:verify`    | Prove the least-privilege role setup (13 checks)           |
| `pnpm db:reset`     | Delete the database volume and start fresh                 |

CI ([.github/workflows/ci.yml](.github/workflows/ci.yml)) runs all of these on every push
and pull request, including the database checks.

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

1. The browser sends the message, up to 6 earlier messages, and the map centre rounded to
   about 110 m.
2. The API checks rate limits, size and shape, then asks Claude for at most three search
   strings and a one-line reply. If Claude takes more than 10 s, fails or declines, the
   rule-based parser answers instead, and the reply says so.
3. Each search runs against Photon near the map centre, falling back to a global search.
4. The browser shows the results as lettered pins and a list.

Claude never sees search results and is told never to state coordinates, distances, travel
times, traffic or opening hours, so it has nothing to invent them from.

The **Directions** tab is the same journey with no AI at all, so it keeps working when the
assistant is slow or down:

1. Each From / Stop / To field searches Photon as you type (after a short pause), through
   `POST /api/places/search`. A stop counts only once you pick a result, or "Your location";
   typed text is never routed.
2. "Get route" sends the chosen points to `POST /api/route`, which asks Google Routes.
3. The map draws Google's path with lettered stops; the panel shows the total and per-leg
   distance and time exactly as Google returned them, and whether live traffic is included.
   Changing any stop or the travel mode hides the old route until you ask again.

More in [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) (diagrams, trust boundaries, data flow)
and [docs/DECISIONS.md](docs/DECISIONS.md) (why it's built this way).

## Privacy and security

- Location is asked for only on tap and held in memory. It reaches the server only if you
  pick "Your location" as a Directions stop, and then only to compute that route: it isn't
  logged or stored.
- Nothing you type is stored. Each request leaves one trace row with counts, timings and
  the parser used: no text, no coordinates, no places.
- The API connects to Postgres as a role that can't change the schema; Postgres listens on
  localhost only.
- Requests are size-limited, schema-checked and rate-limited per IP (chat 20, place
  search 60 and routes 30 per minute).
- The Google key is sent in a request header, never in a URL, a log line or the browser
  bundle.
- Secrets live only in `.env`, which git ignores. Only `VITE_*` settings reach the browser,
  and none of them are secret.

## Status

Done: repository and CI, app shell, map, place search, location on request, Postgres schema
with least-privilege roles, request tracing, Google Routes behind `/api/route`, and a manual
Directions form (From, up to 8 stops, To) that draws the route with total and per-leg ETAs,
106 tests.

Next, from [docs/DEVELOPMENT_PLAN.md](docs/DEVELOPMENT_PLAN.md): the trip-planning
orchestrator with confirmation before changes (falling back to the Directions form), the
constraint solver, trip history with delete, and an evaluation harness.
