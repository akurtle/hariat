import { useEffect, useRef, type CSSProperties } from "react";
import { ACTORS, FLOWS, type Flow, type FlowStep } from "../data";
import { actorOf, actorsOf, labelOf, ticksOf } from "../layout";

interface Props {
  flow: Flow;
  tick: number;
  playing: boolean;
  onFlow: (id: string) => void;
  onTick: (tick: number) => void;
  onPlay: (playing: boolean) => void;
}

/** The chosen flow: its controls, the step playing now, and every step in lanes side by side. */
export function FlowPanel({ flow, tick, playing, onFlow, onTick, onPlay }: Props) {
  const ticks = ticksOf(flow);
  const actors = actorsOf(flow);
  const current = ticks[tick] ?? [];
  const last = ticks.length - 1;
  const listRef = useRef<HTMLOListElement>(null);

  // Keep the step playing now in view inside the step list (not the whole page).
  useEffect(() => {
    const list = listRef.current;
    const row = list?.querySelector<HTMLElement>("[data-current='true']");
    if (!list || !row) return;
    const r = row.getBoundingClientRect();
    const l = list.getBoundingClientRect();
    if (r.top < l.top || r.bottom > l.bottom) {
      list.scrollBy({ top: r.top - l.top - 48, behavior: "smooth" });
    }
  }, [tick, flow.id]);

  // Steps are numbered straight through, across moments.
  const firstNumber = ticks.map((_, t) => ticks.slice(0, t).reduce((sum, g) => sum + g.length, 1));
  const col = (i: number) => ((i + 0.5) / actors.length) * 100;
  // Lifelines as backgrounds, so they run the full height of the scrolling list.
  const lifelines: CSSProperties = {
    backgroundImage: actors.map(() => "linear-gradient(var(--line), var(--line))").join(", "),
    backgroundSize: "1px 100%",
    backgroundRepeat: "no-repeat",
    backgroundPosition: actors.map((_, i) => `${col(i)}% 0`).join(", "),
    backgroundAttachment: "local",
  };

  return (
    <section className="flow" aria-labelledby="flow-title">
      <div className="flow__picker" role="group" aria-label="Flow">
        {FLOWS.map((f) => (
          <button
            key={f.id}
            type="button"
            className="flow__pick"
            aria-pressed={f.id === flow.id}
            onClick={() => onFlow(f.id)}
          >
            {f.title}
          </button>
        ))}
      </div>

      <header className="flow__head">
        <h2 id="flow-title">{flow.title}</h2>
        <p>{flow.summary}</p>
      </header>

      <div className="flow__controls">
        <button type="button" className="flow__btn" onClick={() => onTick(0)} disabled={tick === 0}>
          Restart
        </button>
        <button
          type="button"
          className="flow__btn"
          onClick={() => onTick(tick - 1)}
          disabled={tick === 0}
        >
          Back
        </button>
        <button
          type="button"
          className="flow__btn flow__btn--primary"
          onClick={() => {
            if (!playing && tick === last) onTick(0);
            onPlay(!playing);
          }}
        >
          {playing ? "Pause" : tick === last ? "Play again" : "Play"}
        </button>
        <button
          type="button"
          className="flow__btn"
          onClick={() => onTick(tick + 1)}
          disabled={tick === last}
        >
          Next
        </button>
        <span className="flow__count" aria-live="polite">
          Step {tick + 1} of {ticks.length}
        </span>
      </div>

      <div className="flow__now" aria-live="polite">
        {current.length > 1 && <p className="flow__together">At the same time</p>}
        {current.map((step, i) => (
          <div key={i} className="flow__now-step">
            <p className="flow__route">
              {step.from === step.to
                ? labelOf(step.from)
                : `${labelOf(step.from)} → ${labelOf(step.to)}`}
              {step.async && <span className="flow__tag">nobody waits</span>}
            </p>
            <p className="flow__text">{step.text}</p>
            {step.detail && <p className="flow__detail">{step.detail}</p>}
          </div>
        ))}
      </div>

      <div className="seq" style={{ "--cols": actors.length } as CSSProperties}>
        <div className="seq__head" aria-hidden="true">
          {actors.map((a) => (
            <span key={a} className={`seq__actor seq__actor--${a}`}>
              {ACTORS.find((x) => x.id === a)!.label}
            </span>
          ))}
        </div>
        <ol className="seq__body" ref={listRef} style={lifelines}>
          {ticks.map((group, t) => (
            <li
              key={t}
              className={`seq__tick seq__tick--${t === tick ? "current" : t < tick ? "past" : "next"}${group.length > 1 ? " seq__tick--together" : ""}`}
              data-current={t === tick}
            >
              {group.map((step, i) => (
                <button key={i} type="button" className="seq__step" onClick={() => onTick(t)}>
                  <span className="seq__label">
                    <span className="seq__num">{firstNumber[t]! + i}</span>
                    {step.text}
                  </span>
                  <Arrow step={step} actors={actors} />
                </button>
              ))}
            </li>
          ))}
        </ol>
      </div>
    </section>
  );
}

/** The step's arrow between two lanes, or a mark in one lane for work done in one place. */
function Arrow({ step, actors }: { step: FlowStep; actors: string[] }) {
  const a = actors.indexOf(actorOf(step.from));
  const b = actors.indexOf(actorOf(step.to));
  const col = (i: number) => ((i + 0.5) / actors.length) * 100;
  if (a === b) {
    const inside =
      step.from === step.to ? labelOf(step.from) : `${labelOf(step.from)} → ${labelOf(step.to)}`;
    return (
      <span className="seq__track" aria-label={inside}>
        <span
          className={`seq__self${a === 0 ? " seq__self--first" : ""}`}
          style={a === 0 ? undefined : { left: `${col(a)}%` }}
        >
          {inside}
        </span>
      </span>
    );
  }
  const left = Math.min(col(a), col(b));
  const width = Math.abs(col(a) - col(b));
  return (
    <span className="seq__track" aria-label={`${labelOf(step.from)} to ${labelOf(step.to)}`}>
      <span
        className={`seq__arrow seq__arrow--${b > a ? "right" : "left"}${step.async ? " seq__arrow--async" : ""}`}
        style={{ left: `${left}%`, width: `${width}%` }}
      />
    </span>
  );
}
