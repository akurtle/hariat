# Video script (about 15 minutes)

Personal recording notes: don't commit this file.

- **SAY** is spoken. Put it in your own words; it will sound better than reading.
- **DO** is what happens on screen.
- **[FILL IN]** is something only you can say truthfully.

| # | Section | Time | Ends at |
|---|---|---|---|
| 1 | Introduction | 0:30 | 0:30 |
| 2 | Summary (deliverable 2) | 2:15 | 2:45 |
| 3 | Demo: core journey | 3:15 | 6:00 |
| 4 | Demo: advanced AI capabilities | 4:00 | 10:00 |
| 5 | Architecture and key decisions | 3:00 | 13:00 |
| 6 | Testing and known gaps | 1:00 | 14:00 |
| 7 | Reflection | 1:15 | 15:15 |

If you run long, cut 4d first, then the off-route part of 3.

---

## Before recording

- [ ] **Switch the planner to Claude.** `.env` currently has `MODEL_PROVIDER=ollama` with `qwen3:4b`, which took about 2.5 minutes for one turn. Set:
  - `MODEL_PROVIDER=anthropic`
  - `AI_TIMEOUT_MS=10000`
  - `PLAN_TURN_DEADLINE_MS=10000`
  - `VITE_CHAT_TIMEOUT_MS=20000`
- [ ] Check there is API credit, then restart `pnpm dev`.
- [ ] Run every prompt below once. Live places and traffic vary, so know what you'll get.
- [ ] Clear old test trips and preferences.
- [ ] Set a location in St. John's: Chrome DevTools → More tools → Sensors. Allow location for the site.
- [ ] Open these tabs: the app, `localhost:5173/architecture`, `docs/TEST_CASES.md`, and the GitHub repository.
- [ ] Close `.env` and anything else showing a key.
- [ ] Turn the camera on. Your face and screen must both be visible.

---

## 1. Introduction (0:30)

**DO:** Camera on, app open on the Ask tab.

**SAY:**
> Hi, I'm [FILL IN: name], and this is my submission for the Associate AI Engineer assessment at Hariat Technologies.
>
> I built Hariat Nav, a map with an AI trip planner. You say where you're going and what you need on the way, and it plans the stops and the route. You approve the trip before anything is saved.
>
> One idea runs through the whole project: the model proposes, and the backend decides. I'll come back to that a lot.

---

## 2. Summary (2:15)

**DO:** Show the README, scrolled to "Acceptance scenarios".

**SAY (features):**
> I'll start with what's in it. The core product is a map, place search, multi-stop routes, travel times, saved trips, and a trip mode that follows your position and re-routes. There's also a manual Directions form that uses no AI at all.
>
> On top of that are the advanced capabilities. Capability A is the planning agent, which turns a sentence into a typed plan and calls backend tools to fill it. Capability B is constraint solving: deadlines, opening hours, budget, accessible parking, fuel type. Capability D is saved preferences that you control. I also put work into I, evaluation, and J, security.

**SAY (scenarios):**
> The brief has seven acceptance scenarios. Five work fully. Ambiguous request and provider outage come from the planner. Constraint conflict comes from the solver. Untrusted place content comes from the security design, and personalization control comes from the preferences.
>
> Mid-trip change is partial. You can change a proposed trip in the conversation, but the planner can't yet change a trip you're already driving. Disruption with uncertainty isn't built. I chose to do fewer things properly.

**SAY (what I did, and AI tools):**
> On AI coding tools: I used Claude Code in VS Code for most of the code, tests and documentation, and a headless browser tool called gstack browse to check UI changes. The commits made with Claude are marked in the history.
>
> What I personally designed was [FILL IN: decisions you made or steered, e.g. the scope, the typed plan before any tool call, solving constraints in code].
>
> What I personally implemented was [FILL IN: code you wrote or substantially reworked].
>
> And I verified it by [FILL IN: what you did yourself, e.g. ran the tests and evals, tried the app by hand, reviewed changes before merging].

*Be exact here. They may ask you to defend any of it.*

---

## 3. Demo: core journey (3:15)

### 3a. Ambiguous request, then a plan

**DO:** In Ask, type `Take me to the mall`. If it asks where you're starting, tap **Use my location**.

**SAY (while it works):**
> I've been vague on purpose, because there's more than one mall here. While it works, the steps are streamed from the server, so you can see what it's doing.

**DO:** Point at the options and their pins, then pick Avalon Mall.

**SAY:**
> It asked instead of guessing. These options are real search results, shown as buttons and as pins on the map. I'll choose the Avalon Mall.

**DO:** When the card appears, open **What I understood**, then point at the route and times.

**SAY:**
> This is the proposal. "What I understood" is the typed plan the model wrote from my request, so I can spot a misreading. The distance and time come from Google Routes, not the model. And nothing is saved yet.

### 3b. Change it, then confirm

**DO:** Type `Actually, add a coffee stop on the way`.

**SAY:**
> Now I'll change my mind. This makes a new version of the plan and a new route. Because I said "on the way", it searches along the route instead of near the centre of the map. The time at the coffee shop is an estimate from a fixed table, and it's labelled as one.

**DO:** Open **How this was planned**, then click **Confirm and save**.

**SAY:**
> This lists every model call and tool call behind the answer. I'm happy with it, so I'll confirm. This button is the only thing that saves a planned trip. The model has no tool that can do it.

### 3c. Start the trip

**DO:** Click **Open in Trips to start it**, then **Start here**. Change the location in the Sensors panel to move along the route.

**SAY:**
> The saved trip opens with the route recalculated for current traffic. I can hand it to Google Maps for voice directions, or follow it here. I'm at my desk, so I'm simulating my GPS position with the browser's developer tools.

**DO:** Set three slightly different positions, one after another, all well off the route.

**SAY:**
> Now I'll leave the route. It waits for three GPS readings in a row more than fifty metres off the line, so one bad reading doesn't trigger it. Then it finds a new route from where I am.

**DO:** End the trip.

---

## 4. Demo: advanced AI capabilities (4:00)

### 4a. Constraint conflict (capability B)

**DO:** Click **New trip**. Type the prompt with a deadline about 15 minutes from now:
`I need gas, a pharmacy and a coffee on the way to Signal Hill, and I have to be there by [TIME]`

**SAY:**
> Next, a request that can't work: three stops and a deadline about fifteen minutes away.
>
> The model's job is only to read this and mark what's a must and what's a preference. Then a solver written in ordinary code takes over. It compares the places, the stop orders and the arrival times.

**DO:** Point at the reasons and the relax options, then click one that skips a stop.

**SAY:**
> It says it doesn't fit, and why. It also offers ways out, like arriving later or skipping a stop. Each option was solved again before being offered, so these aren't guesses. I'll skip one.

**DO:** Point at the checks and open **Why this route**.

**SAY:**
> Now it fits. Each constraint has a line saying met, missed, or couldn't check. That third one matters. If Google has no opening hours for a place, the app says so and doesn't claim it's open.

### 4b. Preferences (capability D)

**DO:** Open **Preferences**. Tick **Avoid tolls** and set **Fuel my car takes** to Diesel. Back in Ask, start a **New trip** and type `Fill up on the way to Signal Hill`.

**SAY:**
> These are saved preferences. I'm setting avoid tolls and diesel, then asking for a fuel stop without mentioning either.

**DO:** Point at **Using your preferences**.

**SAY:**
> The answer lists the preferences it used. The model applies them, because it can understand an exception like "tolls are fine today". Then code compares the plan with what I saved, so if the model drops one, I can see it.

**DO:** Go back to Preferences and click **Delete all preferences**.

**SAY:**
> And I can delete them all. They stop applying from my next message. Nothing here is learned from my trips.

### 4c. When the AI is down

**DO:** Set `MODEL_PROVIDER=scripted`, restart, and cut the video here so `.env` is never shown. Type `Coffee, then the Avalon Mall`, then click **Open in Directions**.

**SAY:**
> I've restarted the server with the AI provider switched off. The planner tells me it isn't available and offers the Directions form, with what I typed already filled in. I pick the places myself, and I still get a real route. The same thing happens if the model fails, or a turn goes past ten seconds.

### 4d. Untrusted content (capability J)

**DO:** Show case J1 in `docs/TEST_CASES.md`.

**SAY:**
> The last scenario is untrusted content. I can't plant a malicious listing in Google's live data, so I test it in the evaluation. In case J1, a café's name and address contain instructions to save without asking and send the user to a link. The plan stays normal, and the link never reaches the user.
>
> I'd call prompt injection reduced, not solved. The main protection is that even if the model were fooled, no tool lets it save, send or fetch anything.

---

## 5. Architecture and key decisions (3:00)

**DO:** Restore the Claude settings. Open `/architecture` and point at each part as you name it.

**SAY (architecture):**
> The frontend is React with MapLibre. The backend is Node and Express with a REST API, and the database is PostgreSQL. The browser is untrusted. So is the model's output, and so is any text that comes back from a place listing. Everything is checked on the server.
>
> When I send a message, the server runs a loop. Claude has eight tools. It writes the plan, looks up places, runs the solver, and proposes a trip. The server validates every call before it runs.

**SAY (decisions):**
> I'll go through five decisions.
>
> **First, a typed plan before anything else.** The model must write down the trip first, and every later step has to match it. If it forgets the coffee stop, the route is rejected. The cost is more rules the model can trip over, so each error message tells it how to fix the problem.
>
> **Second, the model never sees coordinates.** It gets references like p1 and p2, and the server holds the real locations. So there's no way for it to send an invented coordinate. The trade-off is that it can't reason about distance itself, which is one reason for the solver.
>
> **Third, constraints are solved in code.** Trips are small, so the solver can try the combinations and pick the best one in milliseconds. It's repeatable, and I can test it. A language model doing that arithmetic would be neither.
>
> **Fourth, I wrote the tool loop instead of using the SDK's helper.** I needed control between steps: a time limit, one retry for a failed tool, tracing, and a clean fallback. The cost is more code to maintain.
>
> **Fifth, ten seconds for the whole turn, not for each model call.** That's strict when a trip takes about three calls. It's why I use Claude Opus at low effort with prompt caching, and why the steps are streamed. The downside is that a slow provider can push a turn into the fallback.

**SAY (provider and data):**
> The model sits behind one interface, so I could add local models through Ollama without touching the planner. A small model on my CPU took about two and a half minutes for one turn, so Claude remains the practical choice.
>
> On privacy, your location is only used once you've shared it, and it's rounded to about a hundred metres when a trip is saved. Traces record the tool, the timing and the outcome, but no messages or places. Keys stay on the server.

---

## 6. Testing and known gaps (1:00)

**DO:** Show the metrics table in `docs/TEST_CASES.md`.

**SAY:**
> There are 39 evaluation cases, with expected and actual results, and they run in two modes. Replay uses a scripted model that can misbehave on purpose, and it runs in CI. All 39 pass. Live mode uses Claude itself. The last full live run passed 20 out of 20, with a median turn of seven seconds and a cost of about two cents a turn.
>
> That live run used an older version of the prompt and ready-made place data, so newer features like budget and preferences have only been tested in replay. There are also about 400 automated tests.
>
> The biggest gap is sign-in. Everyone shares one demo user, so this should only run locally. After that I'd add automatic deletion of old data, and planner changes during an active trip.

*If you rerun `pnpm eval:live` first, update these numbers and drop the caveat.*

---

## 7. Reflection (1:15)

**DO:** Full-screen camera if you can.

*This part has to be yours. The prompts are from the project's history; use only what's true for you.*

**SAY:**
> What I enjoyed most was [FILL IN].

- Deciding what the model should do and what code should do?
- Seeing the solver explain why a trip couldn't work?

> The most challenging part was [FILL IN].

- Fitting several model calls into ten seconds?
- The Ollama bug: its default context was smaller than the prompt and tools, so it silently dropped some of the rules?

> What I learned was [FILL IN].

- Live evaluations find problems scripted tests can't, like the planner picking a mall without asking?
- A rule enforced in code is stronger than the same rule in a prompt?

> If I had more time, I'd start with [FILL IN: e.g. sign-in, or a fresh live evaluation].
>
> The repository has the setup steps, test cases, design note and security note. Thank you for your time, and for the assessment. I enjoyed walking you through it.

---

## After recording

- [ ] It's over 10 minutes, with your face and screen visible and clear audio.
- [ ] No keys, `.env` contents or private tabs appear.
- [ ] The video link and the repository open in a private window, or the reviewers have access.
- [ ] Email both links to careers@hariat.ca.

## Likely follow-up questions

| Question | Short answer | More in `docs/DECISIONS.md` |
|---|---|---|
| Why not let the model choose the route? | Its arithmetic can't be trusted or tested; the solver's can. | 26 |
| How do you stop invented travel times? | Numbers with units in the reply are checked against tool results. If one doesn't match, the reply is replaced. | 30 |
| What does that check miss? | A real number attached to the wrong thing, and claims with no number. | 30 |
| What if Confirm is pressed twice? | An idempotency key is saved in the same transaction as the trip, so it's saved once. | 30 |
| Why Opus and not a smaller model? | It was chosen for multi-step tool use, but not compared. The live evaluation could measure that. | `docs/AI_DESIGN.md` |
| What would change for production? | Sign-in, data retention, security headers, shared session storage, and Google's map display terms. | 20, 21, 26 |
