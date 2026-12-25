// Geometry for the system map, worked out once from data.ts: where each edge
// starts and ends, its path, and which edges a flow step travels along.
import {
  ACTORS,
  EDGES,
  NODES,
  nodeById,
  type ActorId,
  type ArchEdge,
  type ArchNode,
  type Flow,
  type FlowStep,
} from "./data";

interface Pt {
  x: number;
  y: number;
}

/** A path as points: a cubic (4 points) or a polyline (any other count). */
type Shape = { kind: "cubic"; p: [Pt, Pt, Pt, Pt] } | { kind: "poly"; p: Pt[] };

export interface EdgeGeometry {
  edge: ArchEdge;
  d: string;
  shape: Shape;
}

const TOP_CHANNEL_Y = 10;
const GATE = "gate";

const node = (id: string): ArchNode => {
  const n = nodeById.get(id);
  if (!n) throw new Error(`unknown node ${id}`);
  return n;
};
const cx = (n: ArchNode) => n.x + n.w / 2;
const cy = (n: ArchNode) => n.y + n.h / 2;
const overlapsX = (a: ArchNode, b: ArchNode) => a.x < b.x + b.w && b.x < a.x + a.w;

type Side = "left" | "right" | "top" | "bottom";

function sides(edge: ArchEdge): [Side, Side] {
  const a = node(edge.from);
  const b = node(edge.to);
  if (edge.overTop) return ["top", "top"];
  if (a.id !== GATE && b.id !== GATE && overlapsX(a, b)) {
    return cy(a) < cy(b) ? ["bottom", "top"] : ["top", "bottom"];
  }
  return cx(a) < cx(b) ? ["right", "left"] : ["left", "right"];
}

/**
 * Where each edge meets each node. Edges sharing a side of a node are spread
 * along it (ordered by where the other end is) so they don't sit on top of
 * each other. The gatekeeper is a tall bar: an edge meets it level with the
 * node at the other end.
 */
function anchors(): Map<string, [Pt, Pt]> {
  const bySide = new Map<string, { edge: ArchEdge; end: 0 | 1; other: ArchNode }[]>();
  for (const edge of EDGES) {
    const [sa, sb] = sides(edge);
    for (const [end, id, side, otherId] of [
      [0, edge.from, sa, edge.to],
      [1, edge.to, sb, edge.from],
    ] as const) {
      const key = `${id}:${side}`;
      const list = bySide.get(key) ?? [];
      list.push({ edge, end, other: node(otherId) });
      bySide.set(key, list);
    }
  }

  const out = new Map<string, [Pt, Pt]>();
  const set = (edgeId: string, end: 0 | 1, p: Pt) => {
    const pair =
      out.get(edgeId) ??
      ([
        { x: 0, y: 0 },
        { x: 0, y: 0 },
      ] as [Pt, Pt]);
    pair[end] = p;
    out.set(edgeId, pair);
  };

  for (const [key, list] of bySide) {
    const [id, side] = key.split(":") as [string, Side];
    const n = node(id);
    if (id === GATE) continue; // done below, once the other ends are known
    const vertical = side === "left" || side === "right";
    list.sort((p, q) => (vertical ? cy(p.other) - cy(q.other) : cx(p.other) - cx(q.other)));
    list.forEach(({ edge, end }, i) => {
      const t = (i + 1) / (list.length + 1);
      if (edge.overTop) {
        // Over the top: leave near the right of the source, land near the right of the target,
        // clear of the lane headings on the left.
        set(edge.id, end, { x: n.x + n.w - 24, y: n.y });
        return;
      }
      if (side === "left") set(edge.id, end, { x: n.x, y: n.y + n.h * (0.25 + 0.5 * t) });
      else if (side === "right")
        set(edge.id, end, { x: n.x + n.w, y: n.y + n.h * (0.25 + 0.5 * t) });
      else if (side === "top") set(edge.id, end, { x: n.x + n.w * (0.3 + 0.4 * t), y: n.y });
      else set(edge.id, end, { x: n.x + n.w * (0.3 + 0.4 * t), y: n.y + n.h });
    });
  }

  const gate = node(GATE);
  for (const edge of EDGES) {
    if (edge.from !== GATE && edge.to !== GATE) continue;
    const end = edge.from === GATE ? 0 : 1;
    const other = out.get(edge.id)![end === 0 ? 1 : 0];
    const [side] = edge.from === GATE ? sides(edge) : [sides(edge)[1]];
    set(edge.id, end, { x: side === "right" ? gate.x + gate.w : gate.x, y: other.y });
  }
  return out;
}

function shapeFor(edge: ArchEdge, a: Pt, b: Pt): Shape {
  if (edge.overTop) {
    return {
      kind: "poly",
      p: [a, { x: a.x, y: TOP_CHANNEL_Y }, { x: b.x, y: TOP_CHANNEL_Y }, b],
    };
  }
  const [sa] = sides(edge);
  if (sa === "top" || sa === "bottom") {
    const my = (a.y + b.y) / 2;
    return { kind: "cubic", p: [a, { x: a.x, y: my }, { x: b.x, y: my }, b] };
  }
  const mx = (a.x + b.x) / 2;
  return { kind: "cubic", p: [a, { x: mx, y: a.y }, { x: mx, y: b.y }, b] };
}

const f = (n: number) => Math.round(n * 10) / 10;
const pt = (p: Pt) => `${f(p.x)} ${f(p.y)}`;

function pathOf(shape: Shape, move = true): string {
  const [first, ...rest] = shape.p;
  const start = move ? `M${pt(first!)}` : `L${pt(first!)}`;
  if (shape.kind === "cubic") return `${start} C${rest.map(pt).join(" ")}`;
  return `${start} ${rest.map((p) => `L${pt(p)}`).join(" ")}`;
}

function reversed(shape: Shape): Shape {
  return shape.kind === "cubic"
    ? { kind: "cubic", p: [...shape.p].reverse() as [Pt, Pt, Pt, Pt] }
    : { kind: "poly", p: [...shape.p].reverse() };
}

const ANCHORS = anchors();

export const EDGE_GEOMETRY: EdgeGeometry[] = EDGES.map((edge) => {
  const [a, b] = ANCHORS.get(edge.id)!;
  const shape = shapeFor(edge, a, b);
  return { edge, shape, d: pathOf(shape) };
});
const geometryById = new Map(EDGE_GEOMETRY.map((g) => [g.edge.id, g]));

/** The node that edges attach to: a part inside the planner box uses the box's edges too. */
const outer = (id: string) => node(id).parent ?? id;

function direct(a: string, b: string): { edge: ArchEdge; reverse: boolean } | undefined {
  for (const [x, y] of [
    [a, b],
    [outer(a), b],
    [a, outer(b)],
    [outer(a), outer(b)],
  ]) {
    const fwd = EDGES.find((e) => e.from === x && e.to === y);
    if (fwd) return { edge: fwd, reverse: false };
    const back = EDGES.find((e) => e.from === y && e.to === x);
    if (back) return { edge: back, reverse: true };
  }
  return undefined;
}

export interface StepRoute {
  /** Edges the step travels along, in order. Empty for work inside one place. */
  edges: ArchEdge[];
  /** The path a moving dot follows, from the step's start to its end. */
  d: string | null;
  /** True for work inside one node, or between parts of the planner. */
  internal: boolean;
}

/**
 * How a step crosses the map: along one edge, or, between the browser and an
 * API part, through the gatekeeper (every request goes through it).
 */
export function routeStep(step: FlowStep): StepRoute {
  const { from, to } = step;
  if (from === to || (node(from).parent && node(from).parent === node(to).parent)) {
    return { edges: [], d: null, internal: true };
  }
  const one = direct(from, to);
  if (one) {
    const g = geometryById.get(one.edge.id)!;
    return {
      edges: [one.edge],
      d: pathOf(one.reverse ? reversed(g.shape) : g.shape),
      internal: false,
    };
  }
  const legA = direct(from, GATE);
  const legB = direct(GATE, to);
  if (legA && legB) {
    const ga = geometryById.get(legA.edge.id)!;
    const gb = geometryById.get(legB.edge.id)!;
    const a = legA.reverse ? reversed(ga.shape) : ga.shape;
    const b = legB.reverse ? reversed(gb.shape) : gb.shape;
    return {
      edges: [legA.edge, legB.edge],
      d: `${pathOf(a)} ${pathOf(b, false)}`,
      internal: false,
    };
  }
  throw new Error(`no route from ${from} to ${to}`);
}

/** A flow's steps grouped into moments: steps marked `with` happen alongside the one before. */
export function ticksOf(flow: Flow): FlowStep[][] {
  const ticks: FlowStep[][] = [];
  for (const step of flow.steps) {
    if (step.with && ticks.length > 0) ticks[ticks.length - 1]!.push(step);
    else ticks.push([step]);
  }
  return ticks;
}

/** The step-by-step lanes a flow needs, in a fixed order. */
export function actorsOf(flow: Flow): ActorId[] {
  const used = new Set<ActorId>(["browser", "api"]);
  for (const s of flow.steps) {
    used.add(node(s.from).actor);
    used.add(node(s.to).actor);
  }
  return ACTORS.map((a) => a.id).filter((id) => used.has(id));
}

export const actorOf = (id: string): ActorId => node(id).actor;
export const labelOf = (id: string): string => node(id).label;

/** Every edge that touches a node (a box's parts count as the box). */
export function edgesOf(id: string): ArchEdge[] {
  const ids = new Set([id, ...NODES.filter((n) => n.parent === id).map((n) => n.id)]);
  return EDGES.filter((e) => ids.has(e.from) || ids.has(e.to));
}
