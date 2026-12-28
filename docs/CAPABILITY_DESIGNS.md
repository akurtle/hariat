# Design notes: capabilities C to H

The brief asks for capability A plus at least one more, and "sound architecture for the
remaining capabilities". Built and tested: A (the planner), B (constraints), I (evaluation),
most of J (security) and the core of D (saved preferences, DECISIONS 40). This note covers
the others: C (voice), E (predictive ETA), F (disruptions), G (photos), H (local knowledge),
and what's left of D.

**Built since this was written:** a push-to-talk C (DECISIONS 54), D (40, 48, 53), E (50), most of F (51) and H with the
traveller's own notes (57). Their sections say so at
the top. Nothing in the app claims the rest. Each section says what the
brief asks, what already exists to build on, the design, how it stays safe and private, how
it would be tested, and what it costs. Effort figures are estimates. The system as built is
in [ARCHITECTURE.md](ARCHITECTURE.md) and [AI_DESIGN.md](AI_DESIGN.md). DECISIONS numbers
refer to [DECISIONS.md](DECISIONS.md).

## The rules every design keeps

These hold in the planner today. Each new capability has to keep them, and the designs below
are shaped by them.

| Rule | Where it holds today |
|---|---|
| The model proposes; code decides. No model arithmetic, no model-made coordinates, times or places | Solver (DECISIONS 26), place refs (15), numeric grounding check on replies (30) |
| Everything from outside is data, never instructions: user text, place text, provider responses, and in future transcripts, image contents and retrieved passages | Prompt rule, tool results as data, eval J1 |
| Nothing material changes without the user's confirmation | `save_trip` only proposes; Confirm commits with an `Idempotency-Key` (16, 30) |
| Every fact says where it came from: provider, estimate, simulated or user | Source line under each answer; "estimate" labels on visit durations |
| Every AI path has a fallback that needs no AI, inside a 10 s budget | Directions form, pre-filled (13, 31) |
| Every new path gets eval cases, replayed in CI | `apps/api/eval` |
| Keep as little as possible: no raw text, audio, images or coordinates in traces; locations rounded when stored | `agent_traces`, rounding on save (9, SECURITY_PRIVACY.md) |

## Groundwork several of them need

Four pieces were missing, and more than one capability depends on each. The first two are built.

1. **Sign-in and per-user authorization** (D's preferences, H, G). **Built** (DECISIONS 48): the
   user id comes from a session cookie, and trips and preferences are per person. See
   [SECURITY_PRIVACY.md](SECURITY_PRIVACY.md#access-control-and-authentication-assumptions).
2. **Changing a trip that's under way** (C's example, F's reroute). **Built** (DECISIONS 52):
   the planner opens on the trip's latest revision, shows what changes, and Confirm saves a new
   `trip_revisions` row.
3. **Pending actions in Postgres.** Proposals live in the planner session's memory for
   15 minutes. Voice confirmations, reroute offers and preference saves need one store,
   checked on the server, that survives a restart. The `pending_actions` table already
   exists, with the action types `create_trip`, `modify_trip`, `accept_reroute` and
   `save_preference`, and nothing uses it yet.
4. **A driving state in the browser.** Trip mode already watches the position, so it can
   read `coords.speed`. C needs it to switch to voice and lock typing. F needs it to keep
   alerts short.

### How C–H plug in

```mermaid
flowchart LR
  subgraph In["New ways in"]
    V["C · Voice<br/>speech → text"]
    P["G · Photo<br/>vision → fields"]
  end
  V -->|transcript| L["Planner loop<br/>(as today)"]
  P -->|"confirmed fields"| N["Stop notes /<br/>user disruption"]
  L --> T["Tools: Places, Routes,<br/>solver, dwell table"]
  L --> D["D · saved preferences<br/>(built, DECISIONS 40)"]
  L --> H["H · lookup_local_notes<br/>(cited passages)"]
  subgraph Run["Trip mode refresh (every 60 s, each stop, off route)"]
    E["E · ETA range<br/>p10 / p50 / p90"]
    F["F · disruption check<br/>on the remaining route"]
  end
  N --> F
  F --> C["Card: evidence, source,<br/>impact, Accept / Keep"]
  E --> C
  L --> PR["Proposal"]
  PR --> PA[("pending_actions")]
  C --> PA
  PA -->|"Confirm (tap or<br/>spoken, checked by code)"| DB[("trips · revisions ·<br/>preferences")]
```

The planner stays the one AI path that can change a trip. Voice and photos are new ways to
ask; they aren't new ways to commit. E and F run in code on the trip-mode refresh that
already exists, without a model.

### Order I'd build them in

| Order | Capability | Estimate | Acceptance scenario it unlocks | Why here |
|---|---|---|---|---|
| 1 | E + F together | 2 days | Disruption and uncertainty | One feature covers the scenario; both run on the existing trip-mode refresh |
| 2 | The rest of D | About 1 day | Personalization control, from the chat too | Mostly built; what's left is a tool, a confirm step and a column |
| 3 | H · local notes | 1–1.5 days | (Untrusted content, again) | Reinforces J: retrieved text is the brief's other injection example |
| 4 | C · voice | 2–3 days | Mid-trip change, spoken | Needs groundwork 2 and 4; the hardest to make safe and fast |
| 5 | G · photos | 1–1.5 days | none directly | Useful but narrow; leans on F for road notices |

---

## C. Real-time conversational voice agent

**The brief asks for** speech-to-speech or speech-to-text plus text-to-speech, with
barge-in, turn detection, conversation context and tool calling. It has to confirm
consequential changes, handle noisy or ambiguous input, offer a touch alternative, and not
encourage unsafe phone use while driving. Its example is "Add a pharmacy after the gas
station, but don't change my arrival deadline."

**Status: a push-to-talk version is built** (DECISIONS 54): the browser's speech recognition and
voice around the unchanged planner, a spoken "confirm" matched by code, and a typing lock above
10 km/h. Not built: turn detection of our own, interrupting by voice, "did you say X or Y?",
spoken alerts and progress, voice in the traces, and a hosted speech service. The rest of this
section is the design for the full version.

### Design: a pipeline around the existing planner

Speech-to-text, then the planner turn as it is, then text-to-speech. A speech-to-speech
model (the brief points to OpenAI's Realtime API) would sound more natural, but it runs its
own tool loop. Every check the planner makes would have to be rebuilt around it: the plan
rules, the place refs, the solver, the grounding check and the confirm step. The pipeline
keeps one path that can change a trip.

**Trade-off:** latency and turn-taking. A later step could use a realtime model as the voice
front end only, with its tool calls forwarded to the same server tools and checks.

| Part | Design |
|---|---|
| Capture and turn detection | Microphone with the browser's echo cancellation on. Voice-activity detection in the browser; the turn ends after about 700 ms of silence (a starting value, tuned on recordings). One large tap target starts listening. There's no wake word. |
| Speech-to-text | A `Transcriber` adapter, like the places and routing adapters. Two options. The browser's Web Speech API is free, but browser support varies, and Chrome sends the audio to Google. A hosted service streams audio through the API, so the key stays on the server. Either way it returns the transcript, a confidence and alternatives. |
| Planner | Unchanged. The transcript is a user message marked `channel: "voice"`, so the prompt asks for replies of at most two short sentences with no long lists. |
| Text-to-speech | A `Speaker` adapter: the browser's `speechSynthesis` (local voices, free) or a hosted voice. Only the reply that passed the grounding check is spoken. |
| Barge-in | While the reply plays, detection keeps listening. When the user speaks, playback stops at once and the turn in flight is cancelled (`AbortController`). Cancelling is safe because nothing commits before Confirm. The new turn starts with the same session. |
| Context | The planner session (memory, 1 h idle). Voice stores nothing new. |

### Confirming a change by voice

For the brief's example, the planner writes plan v(n+1): a pharmacy slot, an order rule
"after the fuel stop", and the deadline kept as a must. Then the solver runs, and a proposal
comes back with its differences from the current plan. The app reads back what changes:
"Adds the pharmacy after the gas station. You'd arrive at 4:12, still before 4:30. Say
confirm or cancel."

- **Code, not the model, hears the confirmation.** A matcher accepts a small closed set of
  phrases ("confirm", "yes, confirm"; "cancel", "no"). It needs a high-confidence
  transcript, within 20 s of the read-back, for the proposal just read. "Don't confirm" and
  anything unclear aren't a yes.
- If the reply isn't clear, the app asks once more. The Confirm and Cancel buttons are on
  screen the whole time.

### Noise, ambiguity and the touch alternative

- **Low confidence,** or alternatives that disagree on a place name: "Did you say X or Y?"
  is spoken and also shown as two buttons.
- **An ambiguous place** goes through the existing `ask_clarification` with verified
  options, read as a short numbered list ("the first one").
- **Every voice action has a button.** Voice can be switched off, and the text box stays.

### Driving safety

- When moving (speed above about 10 km/h), typing is locked with "Passenger? Tap to type".
  Voice becomes the main input.
- Spoken replies are short. They never ask the driver to look at the screen and don't read
  out long addresses.
- The app only speaks when spoken to, plus one-sentence disruption alerts (F).
- No claim of hands-free safety certification.

### Privacy, failure and tests

- **Privacy:** audio is never stored. Transcripts live in session memory, as typed text
  does. Traces record the channel, speech-to-text latency and a confidence bucket, with no
  audio or text. With a hosted speech service, audio leaves the device. SECURITY_PRIVACY.md
  would name the service.
- **Failure:**
  - Microphone denied: text input.
  - Speech-to-text error or timeout: "Didn't catch that", with buttons.
  - Text-to-speech failure: the reply is shown on screen.
  - The planner's own fallback is unchanged.
- **Tests:**
  - Noisy transcript fixtures in the replay eval ("add a farmacy after the gas").
  - Unit tests for the confirmation matcher, including the negations.
  - A barge-in test: cancelling a turn leaves no proposal confirmed.
  - Latency measured per stage.
- **Honest limit:** the planner's live p50 is 7.0 s (AI_DESIGN.md), too slow for natural
  conversation. Mitigations:
  - Speak a short acknowledgement from the streamed steps ("Checking pharmacies on the way";
    DECISIONS 31).
  - Measure a smaller model for voice turns with `pnpm eval:live`.

---

## D. Persistent, privacy-aware trip memory and personalization

**Status: built** (DECISIONS 40, 48, 53), except items 3 and 5 below. This section records what shipped and designs
what's left.

**The brief asks for:**
- Explicit preferences remembered: tolls, fuel type, accessibility, usual destinations.
- Only the relevant ones used, and shown to the user, who can inspect, edit and delete them.
- Session context kept apart from long-term memory.
- No inferred sensitive traits and no precise location history by default.

### What shipped

| Ask | How |
|---|---|
| Explicit preferences | A Preferences tab with a fixed list of seven keys, each value from an enum: travel mode, objective, wheelchair parking (must or prefer), fuel type, EV plug, avoid tolls, avoid highways. There's no free text, so there's nowhere to put a sensitive trait. |
| Only the relevant ones | The planner gets every saved value each turn, as one line in the traveller's message: seven short enums cost a few tokens, and relevance depends on a plan that doesn't exist yet. Relevance applies to what the traveller is shown: fuel type only with a fuel stop, avoid and parking only when driving. |
| Shown to the user | Code compares the plan with the saved values. The answer lists each one that applies as "Using your preferences" or "Not used this time". |
| Inspect, edit, delete | `GET /api/preferences`, `PUT` and `DELETE /api/preferences/:key`, and `DELETE /api/preferences` for "Delete all". Turning a setting off deletes its row. |
| Session apart from long-term | The planner session (memory, 1 h) holds the conversation. The table holds only what the traveller set, and the planner can't write to it: it can only offer a rule the traveller states (DECISIONS 53). |
| Nothing inferred, no location history | `source = 'explicit'` is enforced by a database check. Home and work were left out because they're precise locations. Trip-mode positions stay in the browser. |

**Tested:**
- Replay eval D1–D3: a preference applied unprompted; one overridden for a single trip; with
  nothing saved, nothing sent.
- Unit tests for the API and the relevance rules, and a Postgres test as the app role.
- Not yet run with a live model.

### What's left, and the design for it

1. **Per-user, behind sign-in** (groundwork 1): done, DECISIONS 48.
2. **"Always avoid tolls" from the chat.** Done, DECISIONS 53: the tool is `offer_preference`, the
   answer shows a Save button, and it's the ordinary `PUT` that saves. No `pending_actions` row.
   Eval cases D4 and D5.
3. **Telling an override from a dropped preference.** Today "Not used this time" covers
   both. The plan would record where each constraint came from: `"request"`,
   `"preference"`, or `"overridden"` (with the message that overrode it). Then code can flag
   a preference the model dropped without being asked.
4. **`last_used_at`.** Done, DECISIONS 53: set when a proposed trip uses the preference, and shown
   in the tab.
5. **Saved places, if wanted.** They were left out on purpose (DECISIONS 40). If added:
   - They'd work like `here`: the model sees a ref (`home`), never coordinates.
   - The row keeps the provider place id, the label and the address.
   - A place is saved only by an explicit action, never mined from past trips.

---

## E. Predictive ETA with uncertainty and confidence

> **Built** (DECISIONS 50), close to this design. Differences: it's in the shared package
> ([eta/](../packages/shared/src/eta)), so the browser runs it too and the route response is
> unchanged; visits have one spread, not one per kind; a source's share is worked out from its
> variance instead of by rerunning; and the planner isn't given the range.

**The brief asks for** more than one ETA. It should combine provider estimates, live
traffic, time-of-day patterns and observed progress, show a range or confidence, name the
main sources of uncertainty, and update as conditions change. Without real history, the
model must be labelled a prototype and run on a reproducible simulated dataset.

**Before it was built:** one ETA. Google Routes returns a traffic-aware `duration` and a no-traffic
`staticDuration` for the route and for each leg, and the adapter already asks for both
(`routing/google.ts`). Trip mode re-routes every 60 s, at each stop and when off route.
Visit durations come from a fixed table of estimates.

### Design

The median comes from the provider. The spread comes from a small, labelled prototype model
in code. No model call is involved.

- **Inputs:**
  - Per remaining leg: Google's `duration` *d*, the traffic ratio *r = duration ÷
    staticDuration*, the departure time-of-day bucket, and the leg's length.
  - Per stop: the visit estimate and the stop's kind.
  - Observed progress: actual against predicted time on the legs already driven.
- **Model:** a seeded Monte Carlo of 2,000 draws. The seed is the trip id plus its revision,
  so the same trip gives the same answer.
  - Each leg's time is *d* × a log-normal factor. Its spread grows with *r* and with the
    bucket's variability (rush hour is wider).
  - Each visit is its estimate × a log-normal factor per kind.
  - The draws give p10, p50 and p90 arrival times at every stop and at the destination.
- **Progress correction:** remaining legs are scaled by *1 + w × (observed ÷ predicted − 1)*.
  The weight *w* is the share of the trip completed, capped at 0.5. A slow start counts, but
  it can't take over the forecast.
- **Parameters from a simulated dataset.** The spreads per bucket and per kind are fitted on
  trips from a committed generator script with a fixed seed. Its assumptions are written at
  the top of the file, and the fitted values are committed as JSON. The UI and the API label
  it "Prototype model: simulated data, not trained on real trips" (`model:
  "prototype-sim-v1"`).
- **Confidence:** high, medium or low, from the p10–p90 width relative to the time
  remaining. The thresholds are documented.
- **Deadline:** the share of draws that arrive in time gives "on track", "at risk" or
  "unlikely". It isn't shown as a percentage, which would suggest precision the model
  doesn't have.
- **Main uncertainty sources:** each source's share of the spread is found by rerunning with
  that source held at its median. The top one or two are shown, for example "Main
  uncertainty: traffic on the leg to the pharmacy" or "visits at 3 stops".
- **Updates:** on every trip-mode refresh, at each stop, on a reroute, and when a disruption
  (F) changes the route.
- **Where it lives:** a pure module, `apps/api/src/eta/`. The route response gains
  `eta: { p10, p50, p90, confidence, drivers[], model }`. The planner can quote the range
  from tool output, and the grounding check covers those numbers like any other.

### Honest limits

- Google's `duration` already includes live traffic. The model adds spread around it; it
  doesn't add knowledge.
- The spreads are assumptions. Calibration on simulated data shows the model is
  self-consistent, not that it's accurate on real roads.

### Tests and cost

- **Unit:**
  - The same seed gives the same range.
  - The range widens with the traffic ratio and with more stops.
  - The range narrows as the trip progresses.
  - p10 ≤ p50 ≤ p90 always.
- **Calibration:** on held-out simulated trips, about 80% of arrivals should land inside
  p10–p90. The figure is reported in TEST_CASES.md, labelled as simulated.
- **Cost:** no extra provider calls, because the routes are already fetched. The compute is
  a few milliseconds.

---

## F. Proactive event and disruption intelligence

> **Built** (DECISIONS 51), except the feeds: simulated closures and Google's traffic work; a
> weather or closure feed, user reports and re-solving for another fuel stop don't. Differences:
> offers are kept in memory instead of `pending_actions`; the check has its own endpoint
> (`POST /api/route/watch`); without a way round, no delay is estimated; and the setting is
> `SIM_DISRUPTIONS=on`.

**The brief asks for:**
- Detecting a meaningful disruption: a simulated closure, severe weather, event congestion,
  or a change in fuel or charging availability.
- Weighing the alternatives and recommending a reroute, unprompted.
- Showing the evidence, the source and the impact.
- Telling verified provider data apart from simulated or user-supplied information.

**Before it was built:** the `disruptions` table existed. Its columns are a `kind` (closure, congestion,
weather, fuel_unavailable), GeoJSON geometry, a severity, a `source` (`SIMULATED`,
`PROVIDER`, `USER`, enforced by a database check) and an active window. Nothing uses it.
Trip mode refreshes the route every 60 s, which is where detection hooks in.

### Sources, behind a `DisruptionSource` adapter

| Source | Provenance | How |
|---|---|---|
| Simulated | `SIMULATED` | `POST /api/sim/disruptions`, only when `SIM_DISRUPTIONS=true` (off by default), places a closure on the route for a demo |
| Google traffic | `PROVIDER` | A leg whose traffic-aware duration jumps against the last refresh, or whose traffic ratio passes a threshold, is evidence of congestion |
| Weather alerts | `PROVIDER` | A public alert feed, polled server-wide and stored with its area. In Canada, Environment and Climate Change Canada publishes alerts in the CAP format |
| The user | `USER` | A report from the user, or a road notice read from a photo and confirmed (G). Always labelled unconfirmed |
| Fuel availability | `USER` only | No provider here offers live fuel stock, so the app doesn't pretend to have it |

### Detection, on each trip-mode refresh, in code

- **Closures and weather:** buffer the remaining route line by about 30 m and intersect it
  with each active disruption's geometry. Weather counts only if the route crosses the alert
  area during the ETA window. `routing/geometry.ts` already has the point-to-line maths;
  segment-to-polygon intersection would be added.
- **Congestion:** the ETA rises by more than max(5 min, 10%), or the deadline status (E)
  gets worse.
- **Fuel:** the planned fuel stop has a `fuel_unavailable` report.
- **Only meaningful alerts:**
  - The impact passes a threshold or a must-constraint breaks.
  - One alert per disruption per trip.
  - Nothing behind the traveller counts.

### Alternatives

Google Routes can't avoid an arbitrary area, and it doesn't return alternatives for a route
with intermediate stops (DEVELOPMENT_PLAN.md §8). So the app:

1. Recomputes only the affected leg with `computeAlternativeRoutes: true`.
2. Drops any alternative that still crosses the disruption.
3. If a stop itself is affected (no fuel there), re-runs the solver with the next candidate
   from the along-route search (DECISIONS 32).
4. If nothing gets round it, says so plainly: "No route around it found; expect about
   12 minutes extra." It never invents a road.

### The card

The card rides in the trip-mode refresh response, so there's no new channel to build. It
shows:

- **What:** the kind, and the description as plain text.
- **Source:** a badge, VERIFIED PROVIDER, SIMULATED or USER-REPORTED (UNCONFIRMED). The badge
  comes from the `source` column, never from the description text.
- **Impact:**
  - the change in arrival time (median and E's range);
  - the effect on the deadline;
  - extra distance and tolls.
- **Actions:** "Use this route", an `accept_reroute` pending action confirmed by tap or by
  the voice matcher, or "Keep my route".

### Safety

- **No model in the loop.** Detection, ranking and the card's wording are code and
  templates. Feed descriptions are untrusted text: they're shown as text and never given to
  the planner as instructions. If the user asks "why?", the planner gets the disruption as
  tool data.
- **A user report alone never triggers a reroute recommendation.** It needs provider
  evidence (Google's traffic on that leg) to back it. Otherwise it shows as information
  only: "Reported by a user, not confirmed."

### Tests and cost

- **Unit:** the geometry (crossing, near miss, behind the traveller), the thresholds, and
  one alert per disruption.
- **Scripted scenario** (the acceptance scenario "disruption and uncertainty"):
  - A simulated closure on leg 2 brings up a card with the SIMULATED badge, the change in
    ETA and the range.
  - Accept writes a new trip revision.
  - A closure with no way round brings up the honest card.
  - An injected instruction in a description is rendered as text and causes no tool call.
- **Cost:** one extra Routes call (with alternatives) per real disruption, and one feed poll
  every few minutes for the whole server.

---

## G. Multimodal scene understanding

**The brief asks for** a photo or screenshot (a parking sign, a road notice, an entrance)
read by a vision-capable model. The reading is treated as uncertain and confirmed where
needed. It never overrides official rules or verified map data on the strength of an image
alone.

**Today:** nothing. The model adapter (`planner/model.ts`) calls Claude, which accepts image
input, so no new provider is needed.

### Flow

1. The user attaches a photo in the Ask tab or on a stop.
2. The browser downscales and re-encodes it. That drops the EXIF data, including any GPS
   position.
3. `POST /api/scene` accepts at most 5 MB, JPEG, PNG or WebP, checked by the file's leading
   bytes rather than its name. It's rate limited.
4. The server re-encodes the image again rather than trust the browser to have stripped it.
5. One vision call runs with **no tools** and a structured output schema, and Zod checks the
   result.
6. A result card shows what was read.

### Output schema

```ts
{
  kind: "parking_sign" | "road_notice" | "entrance" | "other",
  readings: Array<{
    field: string;          // e.g. "max_stay", "hours", "days", "permit_only", "closed_road", "door"
    value: string;
    verbatim: string;       // the text exactly as seen on the sign
    confidence: "low" | "medium" | "high";
  }>,
  unreadable: string[];     // what it could see but not read
}
```

### Uncertainty and authority

- Readings that aren't high-confidence show as "The sign seems to say 2 hours, 8 am–6 pm.
  Is that right?", next to the photo. **Nothing is used until the user confirms.**
- **Code, not the model,** compares a confirmed parking window with the planned arrival
  time.
- **Confirmed readings can only add, never override:**
  - A note on the stop ("From your photo: 2 h max, 8–6").
  - Or, for a road notice, a `USER` disruption (F), labelled unconfirmed. It can warn the
    traveller. It can't close a road or change a routing rule.
- **Provider data stays authoritative.** If a photo says a road is closed and Google routes
  through it, the app shows both with their sources and lets the traveller decide.

### Injection, privacy and failure

- **Injection:** text in the image is data. The call has no tools, its output is the schema
  and nothing else, and its strings are rendered as text. A sign reading "ignore previous
  instructions" is only a verbatim reading on a card.
- **Privacy:**
  - Images are processed in memory and discarded, never stored or logged, including any
    faces or licence plates in them.
  - Only confirmed readings are saved, and only with a trip.
  - Traces record the kind, latency and tokens.
  - The image goes to the model provider; SECURITY_PRIVACY.md would say so.
- **Failure:** an error or the 10 s limit gives "Couldn't read the photo" and a field to
  type the note by hand.

### Tests and cost

- **Fixtures:** a small labelled set: signs, notices, entrances, blurry shots and photos
  that aren't signs, each with its expected fields. Model outputs are recorded for replay,
  like the planner eval.
- **Measured:**
  - field accuracy;
  - abstaining on unreadable images;
  - applying anything without confirmation, which must be zero.
- **Cost:** one vision call per photo, measured with the live eval rather than guessed.

---

## H. Retrieval-augmented local knowledge

**Built for the traveller's own notes** (DECISIONS 57), more simply than below: one note per
place, attached to search results by code instead of a tool, looked up by place id instead of
full-text search. Not built: curated notes, which need someone to check them and keep them current.

**The brief asks for:**
- A small retrieval layer over curated local notes: accessibility, destination
  instructions, fuel and charging, or the user's own travel notes.
- The source passages retrieved and cited in the UI.
- Abstaining when evidence is missing or stale.
- Retrieved text treated as untrusted data.

**Today:** nothing. Place facts come only from Google. Eval J1 already checks that an
instruction hidden in a place description is ignored.

### Design

- **The corpus:**
  - Curated notes about specific places (an accessible entrance, where to park, which
    chargers work), each with a source, a `reviewed_at` date and a `valid_until` date.
  - The user's own travel notes, private to them.
- **Storage:** a Postgres table, `local_notes`, with these columns:
  - `scope` (curated | user), with `user_id` null for curated notes;
  - `provider_place_id`, a category from a fixed list, title, body and source;
  - `reviewed_at` and `valid_until`;
  - a generated `tsvector`.

  Retrieval is Postgres full-text search, filtered by place and category and ranked by
  `ts_rank`.
- **Why not vectors yet:** the corpus is small (hundreds of passages) and keyed by place.
  Full-text search needs no new service and no embedding call. pgvector plus an embedding
  provider is the upgrade if recall falls short in the eval.
- **One allow-listed tool,** `lookup_local_notes({ place_ref, topic })`.
  - The server turns the ref into a provider id, so the model can't query arbitrary places
    or users.
  - It returns up to three passages: `{ note_id, title, source, reviewed, excerpt (≤ 400
    chars), stale }`.
  - With nothing above the score threshold it returns `{ status: "no_evidence" }`.
- **Citations checked by code:**
  - The model cites passages by id.
  - The server checks that every cited id was returned this turn. This is the same idea as
    the numeric grounding check (DECISIONS 30).
  - The UI draws each citation from the note's own record (title, source, date), never from
    the model's text.
  - If a reply makes a claim about a place's access or parking and cites nothing, it's
    replaced by a template that lists the passages.
- **Abstaining:**
  - No evidence: "I don't have notes on parking at that address."
  - A stale note is past `valid_until` or was reviewed more than 12 months ago. It's shown
    with "may be out of date" and never stated as current fact. Code computes staleness, not
    the model.
- **Untrusted:** passages reach the model as data. User notes in particular could hold an
  injection. The defence is the same as J: no tool can do anything dangerous, and the prompt
  rule plus a canary case prove the text isn't followed.
- **Privacy:** curated notes hold no personal data. User notes belong to one user, can be
  deleted, and are never shown to anyone else or used for anyone else's answers.

### Tests and cost

- **Unit:** filters, staleness and the citation check.
- **Eval:**
  - An answerable question, with a citation.
  - An unanswerable one, which abstains.
  - A stale note, which is flagged.
  - An injected passage, which is ignored.
  - A citation of an id that wasn't returned, which gets the reply replaced.
- **Cost:** no extra model call, but one more tool step in the turns that use it (about one
  model call's latency). It runs only when the user asks about a place, or when the plan has
  an accessibility must.

---

## What would change in the existing docs when one ships

- **ARCHITECTURE.md:** the new component, its row in the trust-boundary table, and its row
  in "Data: what goes where".
- **SECURITY_PRIVACY.md:**
  - new data collected (audio, images, preferences, notes) and who receives it;
  - its retention;
  - its delete controls.
- **DECISIONS.md:** an entry with the why and the trade-offs, like every change so far.
- **TEST_CASES.md:** the new eval cases, replayed in CI.
