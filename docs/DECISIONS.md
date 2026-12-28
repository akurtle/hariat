# Decisions

Why the app is built with these tools, what we chose them over, and what each one costs us.
The technology choices come first, then how the system is designed, then product choices.

| Need                | We chose                 | Instead of                       | Main benefit                                              |
| ------------------- | ------------------------ | -------------------------------- | --------------------------------------------------------- |
| Language            | TypeScript everywhere    | Python API + JavaScript web      | One language, and one set of types for both sides         |
| UI                  | React                    | Vue, Svelte, plain JavaScript    | Many live parts of the screen stay in step                |
| Build tool          | Vite                     | Next.js, Webpack                 | Fast reloads, and no server rendering we don't need       |
| API                 | Express 5                | Fastify, NestJS, Next.js routes  | Small, well known, and easy to stream from                |
| Validation          | Zod                      | Joi, Yup, hand-written checks    | One schema gives both the runtime check and the type      |
| Database            | PostgreSQL               | MongoDB, SQLite                  | Transactions, constraints and separate database roles     |
| Database access     | Drizzle                  | Prisma, raw SQL                  | Typed queries that still read like SQL                    |
| Map                 | MapLibre                 | Google Maps JS, Leaflet, Mapbox  | Smooth vector maps, open source, no key in the browser    |
| AI loop             | Anthropic SDK + our loop | LangChain, an agent framework    | We control every check, retry and time limit              |
| Live progress       | Streamed HTTP (NDJSON)   | WebSockets, Server-Sent Events   | Works on a normal POST request                            |
| Login               | Server-side sessions     | JWTs                             | Signing out takes effect at once                          |
| Code layout         | pnpm workspace           | Separate repositories, npm       | The API and web app share code and change together        |
| Tests               | Vitest                   | Jest                             | Runs TypeScript with almost no setup                      |

# Technology choices

## Why TypeScript on both sides

**Benefit.** The web app and API share the same types from `packages/shared`. If a field in a trip
changes, both sides fail to compile until they're fixed, so that bug never reaches a user.
**Instead of.** Python is popular for AI work, but we call a hosted model over HTTP and train
nothing, so its AI libraries wouldn't help. We'd have to write every type twice.
**Downside.** Types disappear when the code runs, so they can't check outside data. Zod does that.

## Why React

**Benefit.** The chat, map, trip card and directions form all show the same trip. With React we
describe the screen for the current state, and it updates what changed. Its hooks also let us keep
logic such as location or directions in one reusable place.
**Instead of.** Vue and Svelte could do this too, and Svelte ships less code. React has the larger
ecosystem and more developers who can pick the code up. With plain JavaScript we'd update each part
of the page by hand, which is where they fall out of step.
**Downside.** A larger download, and the map isn't a React component, so we connect it ourselves.

## Why no state library

**Benefit.** React's own state, reducers and context are enough for a one-screen app. There's
nothing extra to learn or update.
**Instead of.** Redux or Zustand, which help when many distant screens share complex state.
**Downside.** If the app grows many screens, we'd probably add one.

## Why Vite, not Next.js

**Benefit.** The dev server starts in under a second and shows edits almost at once. The build is
plain static files that any host can serve.
**Instead of.** Next.js is best for pages that need server rendering or search ranking. This is an
interactive map that needs the browser anyway. Webpack needs more setup and is slower.
**Downside.** The first page load waits for JavaScript, and the API is a separate process.

## Why Express

**Benefit.** It's small and widely understood, and version 5 passes errors from async code to the
error handler. Security headers (Helmet) and rate limits are ready-made add-ons.
**Instead of.** Fastify is faster, but our time goes on waiting for the AI and Google, not on
Express. NestJS adds structure that suits a bigger team and a bigger API.
**Downside.** It has no built-in validation or structure. We add Zod and organise folders ourselves.

## Why Zod

**Benefit.** TypeScript can't check data at runtime, and most of ours comes from outside: the
browser, environment settings and, above all, the AI. One Zod schema checks the data and also
produces the TypeScript type, so the two can't drift apart. When the AI sends a bad tool call, Zod
says exactly what's wrong and we send that back so it can correct itself.
**Instead of.** Joi and Yup were built for JavaScript first, so types are weaker. JSON Schema with
Ajv is faster, but needs the types written or generated separately. Hand-written checks get missed.
**Downside.** A little work on each request, and the tools' JSON schemas for the AI are written
separately, so tests have to keep the two in line.

## Why PostgreSQL

**Benefit.** The data is relational: a user has trips, and a trip has stops and revisions. A trip
and its stops are saved in one transaction, so half a trip is never stored. The database itself
rejects bad values, and the running app uses a role that can't change tables.
**Instead of.** MongoDB suits documents with no fixed shape, and ours has one. SQLite is simpler to
run, but has no user roles and allows one writer at a time.
**Downside.** It needs a server. Docker Compose starts it with one command.

## Why Drizzle

**Benefit.** Queries are type-checked and look like the SQL they run, so there are few surprises.
Values are sent as parameters, which prevents SQL injection. Migrations are plain SQL files that we
can read before running.
**Instead of.** Prisma is more mature, but has its own schema language and a code-generation step.
Raw SQL gives full control but no type checking.
**Downside.** A younger project with fewer guides, and you still need to know SQL.

## Why MapLibre

**Benefit.** It draws vector maps on the graphics card, so zooming and route lines stay smooth. It's
open source, and with OpenFreeMap's tiles it needs no key or payment.
**Instead of.** Google Maps JS bills by map load and needs a key in the browser. Mapbox GL needs an
account and has a commercial licence. Leaflet is lighter, but is built around image tiles.
**Downside.** A large library, it needs WebGL, and the free tiles come with no uptime promise.

## Why our own AI loop, not LangChain

**Benefit.** The loop is the riskiest part of the app, so we want to see all of it: which tools can
run, what gets checked, when to retry and when to stop. The model sits behind one small interface,
so tests use a scripted model and Claude can be swapped for a local one.
**Instead of.** LangChain and similar frameworks give a faster start and many integrations. We need
nine tools and one loop, and a framework would hide the steps we most need to control.
**Downside.** We maintain retries, time limits and history ourselves.

## Why streamed HTTP, not WebSockets

**Benefit.** Planning takes seconds, so the server sends each step as a line of JSON while it works.
It's an ordinary POST, so the same login, rate limits and error handling apply.
**Instead of.** WebSockets are for two-way traffic, and ours goes one way. The browser's
Server-Sent Events API can only make GET requests, but we send a message body.
**Downside.** We parse the stream ourselves, and a dropped connection means asking again.

## Why server-side sessions, not JWTs

**Benefit.** The session is in our database, so signing out ends it immediately. The browser only
holds a cookie that page scripts can't read. Passwords are hashed with scrypt, which is built into
Node and deliberately slow to guess.
**Instead of.** A JWT avoids a database lookup, but stays valid until it expires unless you keep a
block list, which brings the lookup back. A login service would mean another outside dependency.
**Downside.** One lookup per signed-in request, and account security is ours to get right.

## Why one repository with pnpm

**Benefit.** The API, web app and shared types change together in one commit. pnpm also stores each
package once, and blocks install scripts unless we allow them, which limits supply-chain attacks.
**Instead of.** Separate repositories would mean publishing the shared types as a package. npm has
workspaces too, but lets code import packages it never declared.
**Downside.** Contributors need pnpm installed.

## Why Vitest

**Benefit.** It runs TypeScript directly and uses the same setup as Vite, so there's little to
configure.
**Instead of.** Jest is older and has more add-ons, but needs extra setup for TypeScript and modern
JavaScript modules.
**Downside.** A smaller community than Jest.

# System design

## 1. The AI proposes, our code decides

**Choice.** Claude reads the request and asks for tools. Our server runs a loop we wrote: it checks
each tool call, runs it, and sends back the result.
**Why.** AI output can be wrong, so nothing it says is trusted until code has checked it.
**Downside.** More code of our own than using a ready-made agent framework.

## 2. The AI never handles coordinates

**Choice.** Claude sees places as short refs (`p1`, `p2`) with a name and address, marked as
untrusted text. The server keeps the real coordinates.
**Why.** It can't invent a place, because an unknown ref is an error. Anyone can edit a map listing,
so names are treated as data, never as instructions.
**Downside.** Claude can't judge distance itself. Code does that.

## 3. A typed plan comes first

**Choice.** Claude's first call must be `draft_plan`: start, stops, destination, travel mode and
rules. Every later call must match it. It's the only strict tool, because the API refuses all nine
as strict together. Zod checks every tool's arguments.
**Why.** A stop can't be silently dropped or added.
**Downside.** One more AI call per trip.

## 4. Code picks the stops, not the AI

**Choice.** A solver tries the possible places and orders. A "must" can't be broken; a "prefer" only
adds a cost. It covers deadlines, opening hours, budget, tolls, wheelchair parking, fuel and EV plugs.
**Why.** The answer is exact, repeatable and testable, and the app can explain it.
**Downside.** It only knows what Google's place data says. Anything missing shows as "couldn't check".

## 5. Numbers come from tools

**Choice.** Times and distances come from Google. Stop lengths come from the traveller or a fixed
table. Before a reply is shown, code checks its times, distances and prices against the tools and
the traveller's words. Numbers inside place names don't count.
**Why.** A made-up travel time is the easiest mistake for an AI to make and the hardest to spot.
**Downside.** It catches invented numbers, not a real number used in the wrong place.

## 6. Only the Confirm button saves a trip

**Choice.** The AI can only propose. Confirm is a separate request, sent with a one-time key and
saved in one database transaction.
**Why.** No prompt can make the AI save something, and a double tap or a retry can't save it twice.
**Downside.** One extra tap. Proposals expire after 15 minutes.

## 7. Ten seconds per request, with live progress

**Choice.** A whole planning turn gets 10 seconds, tools included. Steps are streamed to the screen.
A failed tool is retried once. The prompt is cached and warmed at start-up, and tool fields are
required because optional ones slowed every call.
**Why.** The brief asks for 10 seconds. In our tests a cold first call took 11.7 s and a warm one 3.6 s.
**Downside.** A complicated trip can run out of time and fall back to the Directions form.

## 8. The app works without AI

**Choice.** A normal Directions form: pick places, get a route. A failed or slow planner turn opens
it with the request filled in.
**Why.** An AI outage must not leave the user stuck.
**Downside.** Two ways to plan a trip to maintain.

## 9. Google for routes, OpenStreetMap for the map and search

**Choice.** Google Routes gives times, live traffic and up to three routes to compare. MapLibre,
OpenFreeMap and Photon handle the map and place search. Google Places can replace Photon in the
planner. "On the way" stops are searched along the route.
**Why.** We needed live traffic. The rest is free and needs no key.
**Downside.** Photon has no opening hours, and its free server isn't meant for heavy use.

## 10. Claude by default for AI, with a local model as an option

**Choice.** The planner talks to the model through one interface, so a setting switches it from
Claude to a local Ollama model. All the server's checks stay the same.
**Why.** It can run with no account and no bill.
**Downside.** Small local models are slow and make more mistakes: on our laptop, turns took minutes.

## 11. Conversations live in memory

**Choice.** Open conversations and unconfirmed trips stay in server memory for up to an hour idle.
**Why.** They're short-lived, and it's simple and fast.
**Downside.** A restart loses them, and the API can only run as one process.

## 12. Trip mode runs in the browser

**Choice.** The browser follows the position, ticks off stops and notices when you leave the route
(three GPS fixes in a row). Between the once-a-minute route refreshes it counts the distance and
time down along the route line itself. "Start trip" in Directions runs a trip without saving it, so
it needs no account. Voice is push-to-talk and goes through the same planner. Trips can also
open in Google Maps.
**Why.** Sending every GPS fix to the server would be slower and less private, and asking Google at
every fix would cost far more.
**Downside.** Between refreshes the time left assumes an even speed along the leg. An unsaved trip
is lost if the page reloads, and the planner can't change it. No turn-by-turn directions of our own, and voice doesn't work in every browser.

## 14. Arrival times are a range

**Choice.** The app shows a likely range around Google's time, and whether a deadline holds.
**Why.** One exact time hides how unsure it is.
**Downside.** The range is built from simulated trips, not real ones, and the app says so.

## 15. Keep as little personal data as possible

**Choice.** Location is used only with permission. Saved starting points are rounded to about 110 m,
GPS tracks are never stored, and logs hold no message text. A timer deletes old rows: trips after 90
days, logs after 14.
**Why.** Data we don't have can't leak.
**Downside.** Less detail when debugging, and the clean-up only runs while the API is on.

## 18. Several layers of security

**Choice.** The API's database user can't change the schema ([proof](evidence/db-least-privilege.txt)).
The API refuses writes from other sites, sends security headers and listens only on this machine. CI
scans every commit for leaked keys.
**Why.** One bug shouldn't expose everything.
**Downside.** More setup: two database users, and the web address must match the settings exactly.

## 19. AI use has limits

**Choice.** Requests are limited per minute, and each person has a daily token budget. Past the
budget, the app opens the Directions form.
**Why.** AI is the main running cost, and one person could run up the bill.
**Downside.** Guests on the same network share one budget.

## 20. Test the real planner

**Choice.** 60 test cases run the real planner on made-up places, including attacks and cases kept
apart from tuning. Browser tests run the whole app. A development page shows each step the planner took.
**Why.** We can test our checks without paying for AI, then run the same cases on the real model.
**Downside.** Scripted runs test our code, not how well the AI plans. Only live runs show that.

# Product choices

## 13. Changes on the road need a tap

**Choice.** Code, not AI, finds closures and traffic build-up and checks a way round. Changing a
trip goes through the planner. Either way, the traveller accepts it and it's saved as a new revision.
**Why.** Sending a driver down another road has to be right and repeatable.
**Downside.** Closures are simulated for now. Only the traffic data is live.

## 16. An account is optional

**Choice.** Planning needs no sign-in. To save or start a trip, people sign in with an email and
password, or tap **Continue as guest**. A guest gets a private temporary account, deleted after about
a day. Creating an account keeps what the guest saved.
**Why.** Nobody has to give an email to use the app. Guests use the same code and the same
per-user checks as everyone else.
**Downside.** A guest who closes the browser can't get their trips back. There's no email
verification or password reset yet.

## 17. Preferences and notes are saved only on purpose

**Choice.** The AI can offer to save "always avoid tolls", but only the user's tap saves it. Users
can also write their own notes on places, and the planner cites them.
**Why.** The app never guesses things about a person, and they can see and delete what's kept.
**Downside.** The AI may miss a preference, so the answer lists which ones it used.
