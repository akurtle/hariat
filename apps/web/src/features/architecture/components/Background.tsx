import { useEffect, useState, type CSSProperties, type ReactNode } from "react";
import { SERVER, TRIP } from "../data";
import { simulateTripMode, type RerouteWhy } from "../tripTimeline";

/** What the server does without being asked, and when. */
const HOUSEKEEPING: { when: string; what: string; detail: string; missing?: boolean }[] = [
  {
    when: "At start-up",
    what: "Settings, database pool, warm-up",
    detail:
      "Every setting is checked by Zod and the pool opens as hariat_app. One warm-up call primes Claude's prompt cache without holding up requests.",
  },
  {
    when: "Through every planner turn",
    what: `A ${SERVER.turnS} s deadline`,
    detail:
      "It covers model and tool calls together. Closing the stream cancels the turn and its model call, and a failed turn is rolled back.",
  },
  {
    when: "On every planner request",
    what: "Session sweep",
    detail: `Sessions idle for over ${SERVER.sessionH} h are dropped. At ${SERVER.sessions}, the least recently used idle one goes first.`,
  },
  {
    when: "When a proposal is read",
    what: "Proposal expiry",
    detail: `A proposal pending for over ${SERVER.proposalMin} minutes becomes expired and can't be confirmed.`,
  },
  {
    when: "After every turn",
    what: "Trace writes",
    detail:
      "One agent_traces row per step, fire-and-forget: outcome, latency, counts and tokens, no message text.",
  },
  {
    when: "Rolling minute, per IP",
    what: "Rate limits",
    detail: `${SERVER.plansPerMin} planner turns, ${SERVER.searchesPerMin} place searches, ${SERVER.routesPerMin} routes and ${SERVER.tripCallsPerMin} trip calls a minute.`,
  },
  {
    when: "In the browser, as the map moves",
    what: "Map tiles",
    detail: "Straight from OpenFreeMap, not through the API. The typeface comes from Google Fonts.",
  },
  {
    when: "Not built yet",
    what: "Clearing out old rows",
    detail: "agent_traces and idempotency_keys have no purge job yet.",
    missing: true,
  },
];

const RULES = {
  rerouteS: TRIP.rerouteS,
  minGapS: TRIP.minGapS,
  fixesNeeded: TRIP.fixes,
};
// The invented drive: three minutes, a fix every 3 s, a wrong turn at 1:21, a stop at 2:10.
const SCRIPT = { durationS: 180, fixEveryS: 3, strayS: 81, rejoinS: 90, stopS: 130 };
const TIMELINE = simulateTripMode(RULES, SCRIPT);
/** How long the new route takes to arrive and be drawn, for the picture. */
const DRAW_LAG_S = 2;
/** Seconds of the drive per tick of the playhead (10 ticks a second: 18 s for 3 minutes). */
const STEP_S = 1;

const clock = (s: number) => `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, "0")}`;
const pct = (s: number) => `${(s / SCRIPT.durationS) * 100}%`;

function why(r: { why: RerouteWhy; sinceLastS: number | null }): string {
  switch (r.why) {
    case "start":
      return "Trip starts: the first route from where you are.";
    case "timer":
      return `Timer: ${RULES.rerouteS} s since the last re-route, for fresh traffic.`;
    case "off-route":
      return `Off route: ${RULES.fixesNeeded} fixes in a row over ${TRIP.offRouteM} m from the line. ${r.sinceLastS} s since the last re-route (at least ${RULES.minGapS} s), so it goes now.`;
    case "stop":
      return `Stop reached (within ${TRIP.arriveM} m): a route through the stops left, and the timer starts again.`;
  }
}

const WHY_SHORT: Record<RerouteWhy, string> = {
  start: "start",
  timer: "timer",
  "off-route": "off route",
  stop: "stop",
};

export function Background() {
  return (
    <section className="bg" aria-labelledby="bg-title">
      <header className="bg__head">
        <h2 id="bg-title">Running in the background</h2>
        <p>
          Work nobody clicks for: the server's housekeeping on the left, and trip mode on the right,
          where the browser, the API and Google work side by side while you drive.
        </p>
      </header>
      <div className="bg__grid">
        <ul className="chores">
          {HOUSEKEEPING.map((h) => (
            <li key={h.what} className={`chore${h.missing ? " chore--missing" : ""}`}>
              <span className="chore__when">{h.when}</span>
              <strong className="chore__what">{h.what}</strong>
              <span className="chore__detail">{h.detail}</span>
            </li>
          ))}
        </ul>
        <TripTimeline />
      </div>
    </section>
  );
}

function TripTimeline() {
  const [t, setT] = useState(0);
  const [playing, setPlaying] = useState(false);

  useEffect(() => {
    if (!playing) return;
    const id = setTimeout(() => {
      if (t >= SCRIPT.durationS) setPlaying(false);
      else setT(Math.min(SCRIPT.durationS, t + STEP_S));
    }, 100);
    return () => clearTimeout(id);
  }, [playing, t]);

  const toggle = () => {
    if (!playing && t >= SCRIPT.durationS) setT(0);
    setPlaying(!playing);
  };
  const seen = (at: number) => at <= t;
  const axis = Array.from({ length: SCRIPT.durationS / 30 + 1 }, (_, i) => i * 30);

  return (
    <div className="tl">
      <div className="tl__top">
        <div>
          <h3>Trip mode, three minutes of it</h3>
          <p className="tl__note">
            The drive is made up (a fix every {SCRIPT.fixEveryS} s, one wrong turn, one stop). The
            rules are the app's own settings.
          </p>
        </div>
        <div className="tl__controls">
          <span className="tl__clock" aria-live="off">
            {clock(t)}
          </span>
          <button type="button" className="flow__btn flow__btn--primary" onClick={toggle}>
            {playing ? "Pause" : t >= SCRIPT.durationS ? "Play again" : "Play"}
          </button>
        </div>
      </div>

      <div className="tl__rows" style={{ "--playhead": pct(t) } as CSSProperties}>
        <Row label="GPS fixes" sub="Browser · watchPosition">
          {TIMELINE.fixes.map((f) => (
            <span
              key={f.t}
              className={`tl__fix${f.miss ? " tl__fix--miss" : ""}${seen(f.t) ? " tl__mark--seen" : ""}`}
              style={{ left: pct(f.t) }}
              title={f.miss ? `${clock(f.t)}: off the line` : `${clock(f.t)}: on the line`}
            />
          ))}
        </Row>
        <Row label="Trip mode decides" sub="Browser · in memory">
          {TIMELINE.offRouteAt.map((at) => (
            <Mark key={`o${at}`} at={at} seen={seen(at)} kind="warn" text="off route" />
          ))}
          {TIMELINE.stops.map((at) => (
            <Mark key={`s${at}`} at={at} seen={seen(at)} kind="good" text="stop reached" />
          ))}
        </Row>
        <Row label="Re-route" sub="API → Google Routes">
          {TIMELINE.reroutes.map((r) => (
            <Mark key={r.t} at={r.t} seen={seen(r.t)} kind="call" text={WHY_SHORT[r.why]} />
          ))}
        </Row>
        <Row label="Route line" sub="Browser · map">
          {TIMELINE.reroutes.map((r) => (
            <span
              key={r.t}
              className={`tl__draw${seen(r.t + DRAW_LAG_S) ? " tl__mark--seen" : ""}`}
              style={{ left: pct(r.t + DRAW_LAG_S) }}
              title={`${clock(r.t + DRAW_LAG_S)}: new route drawn`}
            />
          ))}
        </Row>
        <div className="tl__axis" aria-hidden="true">
          <span />
          <span className="tl__axis-track">
            {axis.map((s) => (
              <span key={s} style={{ left: pct(s) }}>
                {clock(s)}
              </span>
            ))}
          </span>
        </div>
      </div>

      <ol className="tl__log">
        {TIMELINE.reroutes.map((r) => (
          <li key={r.t} className={seen(r.t) ? "tl__log--seen" : ""}>
            <span className="tl__log-time">{clock(r.t)}</span>
            {why(r)}
          </li>
        ))}
      </ol>
    </div>
  );
}

function Row({ label, sub, children }: { label: string; sub: string; children: ReactNode }) {
  return (
    <div className="tl__row">
      <span className="tl__label">
        <strong>{label}</strong>
        <span>{sub}</span>
      </span>
      <span className="tl__track">
        {children}
        <span className="tl__playhead" aria-hidden="true" />
      </span>
    </div>
  );
}

function Mark({
  at,
  seen,
  kind,
  text,
}: {
  at: number;
  seen: boolean;
  kind: "warn" | "good" | "call";
  text: string;
}) {
  return (
    <span
      className={`tl__mark tl__mark--${kind}${seen ? " tl__mark--seen" : ""}`}
      style={{ left: pct(at) }}
    >
      <span className="tl__mark-text">{text}</span>
    </span>
  );
}
