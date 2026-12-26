import type { KeyboardEvent } from "react";
import { LANES, NODES, TRIP, VIEW, type ArchNode } from "../data";
import { EDGE_GEOMETRY } from "../layout";

/** What to light up: the parts in play, the edges in play, and the dots moving now. */
export interface MapHighlight {
  /** Lit brightest: the parts acting right now (or the selected part). */
  active: Set<string>;
  /** Shown normally; everything else fades. Empty set: nothing fades. */
  involved: Set<string>;
  activeEdges: Set<string>;
  involvedEdges: Set<string>;
  /** Paths for the dots that travel along the active edges. */
  dots: { d: string; dashed: boolean }[];
}

/** Extra lines for the boxes tall enough to say more. */
const EXTRA: Record<string, string[]> = {
  ui: [
    "Ask: planner chat, streamed",
    "Directions: works with no AI",
    "Trips: saved trips, trip mode",
    "Preferences: saved settings",
    "",
    "Calls only /api on its own origin",
  ],
  run: [
    `${TRIP.arriveM} m: stop reached`,
    `${TRIP.fixes} × ${TRIP.offRouteM} m: off the route`,
    `${TRIP.rerouteS} s: re-route again`,
  ],
  db: [
    "trips · trip_stops",
    "trip_revisions",
    "idempotency_keys",
    "agent_traces",
    "users · preferences",
    "+ 6 tables for later features",
  ],
};

interface Props {
  highlight: MapHighlight;
  selected: string | null;
  onSelect: (id: string | null) => void;
  reducedMotion: boolean;
}

export function SystemMap({ highlight, selected, onSelect, reducedMotion }: Props) {
  const fading = highlight.involved.size > 0;
  const nodeState = (id: string) =>
    highlight.active.has(id) ? "active" : !fading || highlight.involved.has(id) ? "on" : "dim";
  const edgeState = (id: string) =>
    highlight.activeEdges.has(id)
      ? "active"
      : !fading || highlight.involvedEdges.has(id)
        ? "on"
        : "dim";

  const onKey = (e: KeyboardEvent, id: string) => {
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      onSelect(selected === id ? null : id);
    }
  };

  const outerNodes = NODES.filter((n) => !n.parent);
  const innerNodes = NODES.filter((n) => n.parent);

  return (
    <svg
      className="sysmap"
      viewBox={`0 0 ${VIEW.w} ${VIEW.h}`}
      role="group"
      aria-label="System map: the browser, the API, outside services and the database, and the calls between them"
    >
      <defs>
        <marker
          id="arrow"
          viewBox="0 0 10 10"
          refX="9"
          refY="5"
          markerWidth="7"
          markerHeight="7"
          orient="auto-start-reverse"
        >
          <path d="M0 1 L9 5 L0 9 z" className="sysmap__arrow" />
        </marker>
        <marker
          id="arrow-active"
          viewBox="0 0 10 10"
          refX="9"
          refY="5"
          markerWidth="7"
          markerHeight="7"
          orient="auto-start-reverse"
        >
          <path d="M0 1 L9 5 L0 9 z" className="sysmap__arrow sysmap__arrow--active" />
        </marker>
      </defs>

      {LANES.map((lane) => (
        <g key={lane.id} className={`sysmap__lane sysmap__lane--${lane.id}`}>
          <rect x={lane.x} y={lane.y} width={lane.w} height={lane.h} rx={18} />
          <text x={lane.x + 16} y={lane.y + 24} className="sysmap__lane-label">
            {lane.label}
          </text>
          <text x={lane.x + 16} y={lane.y + 40} className="sysmap__lane-sub">
            {lane.sub}
          </text>
        </g>
      ))}

      <g>
        {EDGE_GEOMETRY.map(({ edge, d }) => {
          const state = edgeState(edge.id);
          return (
            <path
              key={edge.id}
              d={d}
              className={`sysmap__edge sysmap__edge--${state}${edge.background ? " sysmap__edge--bg" : ""}`}
              markerEnd={`url(#${state === "active" ? "arrow-active" : "arrow"})`}
            >
              <title>{edge.label}</title>
            </path>
          );
        })}
      </g>

      {[...outerNodes, ...innerNodes].map((n) => (
        <MapNode
          key={n.id}
          node={n}
          state={nodeState(n.id)}
          selected={selected === n.id}
          onClick={() => onSelect(selected === n.id ? null : n.id)}
          onKey={(e) => onKey(e, n.id)}
        />
      ))}

      {!reducedMotion &&
        highlight.dots.map((dot, i) => (
          // Keyed by path, so a new step restarts its dot from the beginning.
          <circle
            key={`${dot.d}-${i}`}
            r={5.5}
            className={`sysmap__dot${dot.dashed ? " sysmap__dot--async" : ""}`}
          >
            <animateMotion dur="1.6s" repeatCount="indefinite" path={dot.d} />
          </circle>
        ))}
    </svg>
  );
}

interface NodeProps {
  node: ArchNode;
  state: "active" | "on" | "dim";
  selected: boolean;
  onClick: () => void;
  onKey: (e: KeyboardEvent) => void;
}

function MapNode({ node: n, state, selected, onClick, onKey }: NodeProps) {
  const isGate = n.id === "gate";
  const isBox = n.id === "planner";
  const lines = EXTRA[n.id] ?? [];
  const cls = [
    "sysmap__node",
    `sysmap__node--${n.lane}`,
    `sysmap__node--${state}`,
    n.parent ? "sysmap__node--part" : "",
    isBox ? "sysmap__node--box" : "",
    selected ? "sysmap__node--selected" : "",
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <g
      className={cls}
      role="button"
      tabIndex={0}
      aria-pressed={selected}
      aria-label={`${n.label}: ${n.sub}`}
      onClick={(e) => {
        e.stopPropagation();
        onClick();
      }}
      onKeyDown={onKey}
    >
      <rect x={n.x} y={n.y} width={n.w} height={n.h} rx={isGate ? 12 : n.parent ? 10 : 12} />
      {isGate ? (
        <text
          className="sysmap__gate-label"
          transform={`translate(${n.x + n.w / 2} ${n.y + n.h / 2}) rotate(-90)`}
          textAnchor="middle"
          dominantBaseline="central"
        >
          <tspan className="sysmap__node-label">{n.label}</tspan>
          <tspan className="sysmap__node-sub" dx={12}>
            {n.sub}
          </tspan>
        </text>
      ) : (
        <>
          <text x={n.x + 14} y={n.y + (isBox ? 24 : 26)} className="sysmap__node-label">
            {n.label}
          </text>
          <text x={n.x + 14} y={n.y + (isBox ? 40 : 43)} className="sysmap__node-sub">
            {n.sub}
          </text>
          {lines.map((line, i) => (
            <text key={i} x={n.x + 14} y={n.y + 68 + i * 18} className="sysmap__node-line">
              {line}
            </text>
          ))}
        </>
      )}
    </g>
  );
}
