import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { Brand } from "@/components/Brand";
import { EDGES, FLOWS, LANES, VIEW, nodeById } from "./data";
import { edgesOf, routeStep, ticksOf } from "./layout";
import { Background } from "./components/Background";
import { FlowPanel } from "./components/FlowPanel";
import { SystemMap, type MapHighlight } from "./components/SystemMap";
import "./architecture.css";

/** How long each step of a flow stays up while playing. */
const STEP_MS = 2400;

const REDUCED = "(prefers-reduced-motion: reduce)";
function usePrefersReducedMotion(): boolean {
  return useSyncExternalStore(
    (onChange) => {
      const mq = window.matchMedia(REDUCED);
      mq.addEventListener("change", onChange);
      return () => mq.removeEventListener("change", onChange);
    },
    () => window.matchMedia(REDUCED).matches,
  );
}

/** /architecture: the whole system on one page, and each flow played through it step by step. */
export function ArchitecturePage() {
  const [flowId, setFlowId] = useState(FLOWS[0]!.id);
  const [tick, setTick] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [selected, setSelected] = useState<string | null>(null);
  const reducedMotion = usePrefersReducedMotion();

  const flow = FLOWS.find((f) => f.id === flowId)!;
  const ticks = ticksOf(flow);

  useEffect(() => {
    if (!playing) return;
    const id = setTimeout(() => {
      if (tick >= ticks.length - 1) setPlaying(false);
      else setTick(tick + 1);
    }, STEP_MS);
    return () => clearTimeout(id);
  }, [playing, tick, ticks.length]);

  const chooseFlow = (id: string) => {
    setFlowId(id);
    setTick(0);
    setPlaying(true);
    setSelected(null);
  };
  const goTo = (t: number) => {
    setTick(Math.max(0, Math.min(ticks.length - 1, t)));
    setSelected(null);
  };

  const highlight = selected ? selectionHighlight(selected) : flowHighlight(ticks, tick);

  // On a phone the map is wider than its card: scroll it sideways to the parts in play.
  const mapRef = useRef<HTMLDivElement>(null);
  const [left, right] = spanOf(highlight.active);
  useEffect(() => {
    const card = mapRef.current;
    if (!card || card.scrollWidth <= card.clientWidth) return;
    const middle = ((left + right) / 2 / VIEW.w) * card.scrollWidth;
    card.scrollTo({
      left: middle - card.clientWidth / 2,
      behavior: reducedMotion ? "auto" : "smooth",
    });
  }, [left, right, reducedMotion]);

  return (
    <div className="arch">
      <header className="arch__bar">
        <a href="/" className="arch__home" aria-label="Hariat: back to the map">
          <Brand />
        </a>
        <span className="arch__crumb">Architecture</span>
        <a href="/" className="arch__back">
          Back to the map
        </a>
      </header>

      <main>
        <section className="arch__intro">
          <h1>How Hariat works</h1>
          <p>
            Every box is a part of the running app and every line is a real call. Pick a flow to
            watch it move through the system one step at a time. Select any box to see what it does
            and what it talks to.
          </p>
          <ul className="legend" aria-label="Key">
            <li>
              <span className="legend__line" /> a call that someone waits for
            </li>
            <li>
              <span className="legend__line legend__line--bg" /> background: nobody waits
            </li>
            <li>
              <span className="legend__dot" /> the step playing now
            </li>
            {LANES.map((l) => (
              <li key={l.id}>
                <span className={`legend__swatch legend__swatch--${l.id}`} /> {l.label}
              </li>
            ))}
          </ul>
        </section>

        <div className="arch__main">
          <div className="arch__mapcol">
            <div className="arch__map" ref={mapRef}>
              <SystemMap
                highlight={highlight}
                selected={selected}
                onSelect={(id) => {
                  setSelected(id);
                  if (id) setPlaying(false);
                }}
                reducedMotion={reducedMotion}
              />
            </div>
            <NodeDetail id={selected} onSelect={setSelected} />
          </div>
          <FlowPanel
            flow={flow}
            tick={tick}
            playing={playing}
            onFlow={chooseFlow}
            onTick={goTo}
            onPlay={(p) => {
              setPlaying(p);
              if (p) setSelected(null);
            }}
          />
        </div>

        <Background />

        <footer className="arch__foot">
          Drawn from <code>apps/web/src/features/architecture/data.ts</code>. The long-form version,
          with trust boundaries and failure behaviour, is <code>docs/ARCHITECTURE.md</code>.
        </footer>
      </main>
    </div>
  );
}

/** The left and right edges of a set of parts, in map units. */
function spanOf(ids: Set<string>): [number, number] {
  const nodes = [...ids].map((id) => nodeById.get(id)!);
  return [Math.min(...nodes.map((n) => n.x)), Math.max(...nodes.map((n) => n.x + n.w))];
}

function flowHighlight(ticks: ReturnType<typeof ticksOf>, tick: number): MapHighlight {
  const h: MapHighlight = {
    active: new Set(),
    involved: new Set(),
    activeEdges: new Set(),
    involvedEdges: new Set(),
    dots: [],
  };
  ticks.forEach((group, t) => {
    for (const step of group) {
      const route = routeStep(step);
      const nodes = [step.from, step.to, ...route.edges.flatMap((e) => [e.from, e.to])];
      for (const id of nodes) {
        h.involved.add(id);
        const parent = nodeById.get(id)?.parent;
        if (parent) h.involved.add(parent);
      }
      for (const e of route.edges) h.involvedEdges.add(e.id);
      if (t !== tick) continue;
      for (const id of nodes) h.active.add(id);
      for (const e of route.edges) h.activeEdges.add(e.id);
      if (route.d) h.dots.push({ d: route.d, dashed: !!step.async });
    }
  });
  return h;
}

function selectionHighlight(id: string): MapHighlight {
  const edges = edgesOf(id);
  const h: MapHighlight = {
    active: new Set([id]),
    involved: new Set([id]),
    activeEdges: new Set(edges.map((e) => e.id)),
    involvedEdges: new Set(),
    dots: [],
  };
  for (const e of edges) {
    h.involved.add(e.from);
    h.involved.add(e.to);
  }
  // A part's box stays visible, and a box's parts do too.
  const node = nodeById.get(id);
  if (node?.parent) h.involved.add(node.parent);
  for (const n of nodeById.values()) if (n.parent === id) h.involved.add(n.id);
  return h;
}

function NodeDetail({
  id,
  onSelect,
}: {
  id: string | null;
  onSelect: (id: string | null) => void;
}) {
  const node = id ? nodeById.get(id) : undefined;
  if (!node) {
    return (
      <div className="detail detail--empty">
        Select any box on the map to see what it does, where it lives in the code, and what it's
        connected to.
      </div>
    );
  }
  const lane = LANES.find((l) => l.id === node.lane)!;
  const touching = edgesOf(node.id);
  const parts = [...nodeById.values()].filter((n) => n.parent === node.id);
  const outgoing = touching.filter(
    (e) => e.from === node.id || nodeById.get(e.from)?.parent === node.id,
  );
  const incoming = touching.filter((e) => !outgoing.includes(e));
  // Parts inside the planner use the box's own connections too.
  const viaBox = node.parent
    ? EDGES.filter((e) => e.from === node.parent || e.to === node.parent)
    : [];

  return (
    <div className="detail">
      <div className="detail__top">
        <span className={`detail__lane detail__lane--${node.lane}`}>
          {node.parent ? `${lane.label} · Trip planner` : lane.label}
        </span>
        <button
          type="button"
          className="detail__close"
          onClick={() => onSelect(null)}
          aria-label="Close"
        >
          ×
        </button>
      </div>
      <h3>{node.label}</h3>
      <p className="detail__sub">{node.sub}</p>
      <p>{node.what}</p>
      <p className="detail__where">
        {node.where.map((w) => (
          <code key={w}>{w}</code>
        ))}
      </p>
      {parts.length > 0 && (
        <Links
          title="Parts inside"
          items={parts.map((p) => ({ id: p.id, text: p.sub }))}
          onSelect={onSelect}
        />
      )}
      {outgoing.length > 0 && (
        <Links
          title="Calls"
          items={outgoing.map((e) => ({ id: e.to, text: e.label }))}
          onSelect={onSelect}
        />
      )}
      {incoming.length > 0 && (
        <Links
          title="Called by"
          items={incoming.map((e) => ({ id: e.from, text: e.label }))}
          onSelect={onSelect}
        />
      )}
      {viaBox.length > 0 && (
        <Links
          title="Through the planner box"
          items={viaBox.map((e) => ({ id: e.from === node.parent ? e.to : e.from, text: e.label }))}
          onSelect={onSelect}
        />
      )}
    </div>
  );
}

function Links({
  title,
  items,
  onSelect,
}: {
  title: string;
  items: { id: string; text: string }[];
  onSelect: (id: string) => void;
}) {
  return (
    <div className="detail__links">
      <h4>{title}</h4>
      <ul>
        {items.map((item, i) => (
          <li key={`${item.id}-${i}`}>
            <button type="button" onClick={() => onSelect(item.id)}>
              {nodeById.get(item.id)?.label}
            </button>
            <span>{item.text}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}
