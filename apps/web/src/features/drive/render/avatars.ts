/**
 * The three things the 3D view can follow, built procedurally: a car, a
 * cyclist on a bike, and a walker. Each is a few hundred vertices in metres in
 * its own frame: x to the right, y forward, z up, origin on the ground at its
 * centre.
 *
 * Interleaved per vertex: position (3), normal (3), colour (3), animation (4).
 * The animation part says how the vertex moves in the shader, so the mesh is
 * uploaded once and never rebuilt: it turns about the x axis through the pivot
 * (0, pivotY, pivotZ) by `swing × u_swing + spin × u_spin` radians. Legs and
 * arms use the swing (the gait), wheels the spin (rolling).
 */
export type Avatar = "car" | "bike" | "person";

export const FLOATS_PER_VERTEX = 13;

export interface AvatarSpec {
  build: () => Float32Array;
  /** Footprint, metres. */
  lengthM: number;
  widthM: number;
  /** The dimension that is held at a fixed size on screen: length, or a walker's height. */
  sizeM: number;
  /** Half-extents of the soft ground shadow, metres. */
  shadow: { x: number; y: number };
}

type Vec3 = [number, number, number];
type Rgb = [number, number, number];
type Anim = [swing: number, spin: number, pivotY: number, pivotZ: number];

const hex = (h: string): Rgb => {
  const n = parseInt(h.slice(1), 16);
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
};

const PAINT = hex("#f6f8f8");
const TRIM = hex("#d9dfe1");
const GLASS = hex("#22303a");
const TYRE = hex("#141b20");
const HEADLIGHT = hex("#fff4cc");
const TAILLIGHT = hex("#e2365c");
const JACKET = hex("#f0703f");
const TROUSERS = hex("#2b3440");
const SKIN = hex("#e2b394");
const HAIR = hex("#3a2a22");
const SHOE = hex("#1d2329");
const FRAME = hex("#1f8a8a");
const METAL = hex("#c9d2d6");
const SADDLE = hex("#20262b");
const HELMET = hex("#f6f8f8");

const STILL: Anim = [0, 0, 0, 0];

function normalOf(a: Vec3, b: Vec3, c: Vec3): Vec3 {
  const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
  const v = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
  const n: Vec3 = [
    u[1]! * v[2]! - u[2]! * v[1]!,
    u[2]! * v[0]! - u[0]! * v[2]!,
    u[0]! * v[1]! - u[1]! * v[0]!,
  ];
  const len = Math.hypot(...n) || 1;
  return [n[0] / len, n[1] / len, n[2] / len];
}

class MeshBuilder {
  readonly data: number[] = [];
  /** How the parts added next move (see the file comment). */
  anim: Anim = STILL;

  /** A flat quad a-b-c-d (counter-clockwise seen from outside). */
  quad(a: Vec3, b: Vec3, c: Vec3, d: Vec3, color: Rgb): void {
    const n = normalOf(a, b, c);
    for (const p of [a, b, c, a, c, d]) this.data.push(...p, ...n, ...color, ...this.anim);
  }

  /** A quad lit from the side `outward` points to, whatever its winding. */
  facing(a: Vec3, b: Vec3, c: Vec3, d: Vec3, color: Rgb, outward: Vec3): void {
    const n = normalOf(a, b, c);
    const dot = n[0] * outward[0] + n[1] * outward[1] + n[2] * outward[2];
    if (dot >= 0) this.quad(a, b, c, d, color);
    else this.quad(d, c, b, a, color);
  }

  /**
   * A box whose top face may be smaller than its bottom (a cabin). `top` gives
   * the top face's x half-width and y range; omit it for a straight box.
   */
  block(
    x: number,
    y: [number, number],
    z: [number, number],
    sides: Rgb,
    topColor: Rgb = sides,
    top?: { x: number; y: [number, number] },
  ): void {
    const [y0, y1] = y;
    const [z0, z1] = z;
    const tx = top?.x ?? x;
    const [ty0, ty1] = top?.y ?? y;
    // Bottom corners, then top corners: front-left, front-right, back-right, back-left.
    const b: Vec3[] = [
      [-x, y1, z0],
      [x, y1, z0],
      [x, y0, z0],
      [-x, y0, z0],
    ];
    const t: Vec3[] = [
      [-tx, ty1, z1],
      [tx, ty1, z1],
      [tx, ty0, z1],
      [-tx, ty0, z1],
    ];
    this.quad(t[3]!, t[2]!, t[1]!, t[0]!, topColor); // top
    this.quad(b[0]!, b[1]!, b[2]!, b[3]!, sides); // bottom
    this.quad(b[1]!, b[0]!, t[0]!, t[1]!, sides); // front
    this.quad(b[3]!, b[2]!, t[2]!, t[3]!, sides); // back
    this.quad(b[2]!, b[1]!, t[1]!, t[2]!, sides); // right
    this.quad(b[0]!, b[3]!, t[3]!, t[0]!, sides); // left
  }

  /** An axis-aligned box from corner to corner. */
  box(
    x: [number, number],
    y: [number, number],
    z: [number, number],
    color: Rgb,
    top = color,
  ): void {
    const cx = (x[0] + x[1]) / 2;
    const hx = (x[1] - x[0]) / 2;
    const start = this.data.length;
    this.block(hx, y, z, color, top);
    for (let i = start; i < this.data.length; i += FLOATS_PER_VERTEX) this.data[i]! += cx;
  }

  /**
   * A straight bar in the y-z plane from `a` to `b` (each [y, z]), centred on
   * x = `cx`, `halfX` wide either side and `thick` deep: tubes, limbs, a torso.
   */
  beam(
    cx: number,
    a: [number, number],
    b: [number, number],
    halfX: number,
    thick: number,
    color: Rgb,
  ): void {
    const dy = b[0] - a[0];
    const dz = b[1] - a[1];
    const len = Math.hypot(dy, dz) || 1;
    // Perpendicular to the bar, in the y-z plane.
    const py = (-dz / len) * (thick / 2);
    const pz = (dy / len) * (thick / 2);
    const corner = (p: [number, number], sx: number, sp: number): Vec3 => [
      cx + sx * halfX,
      p[0] + sp * py,
      p[1] + sp * pz,
    ];
    const along: Vec3 = [0, dy / len, dz / len];
    const perp: Vec3 = [0, py, pz];
    const back: Vec3 = [0, -dy / len, -dz / len];
    const neg = (v: Vec3): Vec3 => [-v[0], -v[1], -v[2]];
    const [a00, a01, a10, a11] = [
      corner(a, -1, -1),
      corner(a, -1, 1),
      corner(a, 1, -1),
      corner(a, 1, 1),
    ];
    const [b00, b01, b10, b11] = [
      corner(b, -1, -1),
      corner(b, -1, 1),
      corner(b, 1, -1),
      corner(b, 1, 1),
    ];
    this.facing(a01, a11, b11, b01, color, perp);
    this.facing(a00, b00, b10, a10, color, neg(perp));
    this.facing(a10, b10, b11, a11, color, [1, 0, 0]);
    this.facing(a00, a01, b01, b00, color, [-1, 0, 0]);
    this.facing(b00, b01, b11, b10, color, along);
    this.facing(a00, a10, a11, a01, color, back);
  }

  /** A wheel in the y-z plane: tyre ring, two spokes and a hub; it rolls with u_spin. */
  wheel(cy: number, cz: number, r: number, halfX: number): void {
    const saved = this.anim;
    this.anim = [0, -1, cy, cz];
    const n = 16;
    const inner = r - 0.055;
    for (let i = 0; i < n; i++) {
      const a0 = (i / n) * Math.PI * 2;
      const a1 = ((i + 1) / n) * Math.PI * 2;
      const at = (a: number, rr: number, x: number): Vec3 => [
        x,
        cy + rr * Math.cos(a),
        cz + rr * Math.sin(a),
      ];
      const mid = (a0 + a1) / 2;
      const out: Vec3 = [0, Math.cos(mid), Math.sin(mid)];
      this.facing(
        at(a0, r, -halfX),
        at(a1, r, -halfX),
        at(a1, r, halfX),
        at(a0, r, halfX),
        TYRE,
        out,
      );
      this.facing(
        at(a0, inner, -halfX),
        at(a0, inner, halfX),
        at(a1, inner, halfX),
        at(a1, inner, -halfX),
        TYRE,
        [0, -out[1], -out[2]],
      );
      for (const side of [-1, 1]) {
        const x = side * halfX;
        this.facing(at(a0, inner, x), at(a0, r, x), at(a1, r, x), at(a1, inner, x), TYRE, [
          side,
          0,
          0,
        ]);
      }
    }
    // Spokes cross at the hub, so the roll is visible.
    for (const a of [0, Math.PI / 2]) {
      const dy = Math.cos(a) * inner;
      const dz = Math.sin(a) * inner;
      this.beam(0, [cy - dy, cz - dz], [cy + dy, cz + dz], halfX * 0.4, 0.035, METAL);
    }
    this.box(
      [-halfX * 1.2, halfX * 1.2],
      [cy - 0.045, cy + 0.045],
      [cz - 0.045, cz + 0.045],
      METAL,
    );
    this.anim = saved;
  }
}

// ── Car ──────────────────────────────────────────────────────────────────────

export const CAR_LENGTH_M = 4.6;
export const CAR_WIDTH_M = 1.9;

export function buildCarMesh(): Float32Array {
  const m = new MeshBuilder();
  const L = CAR_LENGTH_M / 2;
  const W = CAR_WIDTH_M / 2;

  // Body, slightly narrower at the sill so it reads as rounded from above.
  m.block(W * 0.94, [-L + 0.05, L - 0.05], [0.24, 0.42], TRIM, TRIM, { x: W, y: [-L, L] });
  m.block(W, [-L, L], [0.42, 0.82], PAINT, PAINT, { x: W * 0.95, y: [-L + 0.12, L - 0.28] });
  // Cabin: glass sides, painted roof, set back from the bonnet.
  m.block(W * 0.86, [-L + 0.55, L - 1.35], [0.82, 1.32], GLASS, PAINT, {
    x: W * 0.72,
    y: [-L + 0.85, L - 2.05],
  });

  // Wheels, standing slightly proud of the body.
  for (const side of [-1, 1]) {
    const x: [number, number] = side < 0 ? [-W - 0.04, -W + 0.22] : [W - 0.22, W + 0.04];
    for (const axle of [-1.42, 1.42]) m.box(x, [axle - 0.36, axle + 0.36], [0, 0.66], TYRE);
  }

  // Lights.
  for (const side of [-1, 1]) {
    const x: [number, number] = side < 0 ? [-W + 0.1, -W + 0.5] : [W - 0.5, W - 0.1];
    m.box(x, [L - 0.04, L + 0.02], [0.56, 0.72], HEADLIGHT);
    m.box(x, [-L - 0.02, -L + 0.04], [0.58, 0.74], TAILLIGHT);
  }

  return new Float32Array(m.data);
}

// ── Walker ───────────────────────────────────────────────────────────────────

export const PERSON_HEIGHT_M = 1.78;
const HIP_Z = 0.92;
const SHOULDER_Z = 1.42;

export function buildPersonMesh(): Float32Array {
  const m = new MeshBuilder();
  // Legs swing about the hip, opposite each other; shoes go with them.
  for (const side of [-1, 1]) {
    m.anim = [side, 0, 0, HIP_Z];
    const x: [number, number] = side < 0 ? [-0.17, -0.03] : [0.03, 0.17];
    m.box(x, [-0.07, 0.07], [0.07, HIP_Z + 0.02], TROUSERS);
    m.box([x[0] - 0.01, x[1] + 0.01], [-0.09, 0.15], [0, 0.08], SHOE);
  }
  m.anim = STILL;
  // Torso, a little narrower at the shoulders.
  m.block(0.2, [-0.11, 0.11], [HIP_Z - 0.04, SHOULDER_Z + 0.04], JACKET, JACKET, {
    x: 0.185,
    y: [-0.1, 0.1],
  });
  // Arms swing about the shoulder, against the leg on their side.
  for (const side of [-1, 1]) {
    m.anim = [-0.8 * side, 0, 0, SHOULDER_Z];
    const x: [number, number] = side < 0 ? [-0.29, -0.205] : [0.205, 0.29];
    m.box(x, [-0.055, 0.055], [0.86, SHOULDER_Z + 0.02], JACKET);
    m.box(x, [-0.045, 0.045], [0.77, 0.86], SKIN);
  }
  m.anim = STILL;
  // Neck, head and hair.
  m.box([-0.05, 0.05], [-0.05, 0.05], [SHOULDER_Z + 0.04, 1.52], SKIN);
  m.box([-0.1, 0.1], [-0.1, 0.12], [1.52, 1.72], SKIN, HAIR);
  m.box([-0.105, 0.105], [-0.12, 0.06], [1.66, PERSON_HEIGHT_M], HAIR);
  return new Float32Array(m.data);
}

// ── Cyclist ──────────────────────────────────────────────────────────────────

export const BIKE_LENGTH_M = 1.76;
const WHEEL_R = 0.34;
const AXLE = 0.53;

export function buildBikeMesh(): Float32Array {
  const m = new MeshBuilder();
  // Wheels (they roll), then the frame in the bike's centre plane.
  m.wheel(-AXLE, WHEEL_R, WHEEL_R, 0.028);
  m.wheel(AXLE, WHEEL_R, WHEEL_R, 0.028);
  const rear: [number, number] = [-AXLE, WHEEL_R];
  const crank: [number, number] = [-0.02, 0.3];
  const seat: [number, number] = [-0.15, 0.84];
  const head: [number, number] = [0.4, 0.86];
  const headLow: [number, number] = [0.44, 0.7];
  const front: [number, number] = [AXLE, WHEEL_R];
  const tube = (a: [number, number], b: [number, number], w = 0.045) =>
    m.beam(0, a, b, w / 2, w, FRAME);
  tube(rear, crank);
  tube(rear, [seat[0] + 0.02, seat[1] - 0.06]);
  tube(crank, seat);
  tube(seat, head);
  tube(crank, headLow);
  tube(headLow, head);
  m.beam(0, headLow, front, 0.02, 0.035, METAL);
  // Saddle, stem and handlebar.
  m.box([-0.07, 0.07], [seat[0] - 0.1, seat[0] + 0.1], [seat[1], seat[1] + 0.05], SADDLE);
  m.beam(0, head, [0.36, 0.95], 0.02, 0.035, METAL);
  m.box([-0.25, 0.25], [0.33, 0.39], [0.93, 0.97], SADDLE);

  // Rider: legs pump about the hip (opposite each other), the rest holds still.
  const hip: [number, number] = [seat[0] + 0.02, seat[1] + 0.12];
  for (const side of [-1, 1]) {
    m.anim = [0.55 * side, 0, hip[0], hip[1]];
    m.beam(side * 0.1, hip, [crank[0] + 0.04, crank[1] + 0.06], 0.065, 0.13, TROUSERS);
    m.box(
      [side * 0.1 - 0.065, side * 0.1 + 0.065],
      [crank[0] - 0.04, crank[0] + 0.16],
      [crank[1] - 0.02, crank[1] + 0.05],
      SHOE,
    );
  }
  m.anim = STILL;
  const shoulders: [number, number] = [0.14, 1.36];
  m.beam(0, [hip[0], hip[1] - 0.04], shoulders, 0.19, 0.22, JACKET);
  for (const side of [-1, 1]) {
    m.beam(side * 0.2, [shoulders[0], shoulders[1] - 0.03], [0.36, 0.97], 0.045, 0.09, JACKET);
  }
  // Head with a helmet, leaning forward over the bars.
  m.box([-0.095, 0.095], [shoulders[0] + 0.02, shoulders[0] + 0.22], [1.4, 1.6], SKIN);
  m.box([-0.12, 0.12], [shoulders[0] - 0.02, shoulders[0] + 0.25], [1.56, 1.67], HELMET);
  return new Float32Array(m.data);
}

export const AVATARS: Record<Avatar, AvatarSpec> = {
  car: {
    build: buildCarMesh,
    lengthM: CAR_LENGTH_M,
    widthM: CAR_WIDTH_M,
    sizeM: CAR_LENGTH_M,
    shadow: { x: CAR_WIDTH_M * 0.85, y: CAR_LENGTH_M * 0.68 },
  },
  bike: {
    build: buildBikeMesh,
    lengthM: BIKE_LENGTH_M,
    widthM: 0.5,
    sizeM: BIKE_LENGTH_M,
    shadow: { x: 0.45, y: BIKE_LENGTH_M * 0.62 },
  },
  person: {
    build: buildPersonMesh,
    lengthM: 0.3,
    widthM: 0.6,
    sizeM: PERSON_HEIGHT_M,
    shadow: { x: 0.42, y: 0.38 },
  },
};

/** A unit ground quad for the soft shadow: x, y, then u, v, all in -1..1 (scaled in the shader). */
export function buildShadowQuad(): Float32Array {
  return new Float32Array([
    -1, -1, -1, -1, 1, -1, 1, -1, 1, 1, 1, 1, -1, -1, -1, -1, 1, 1, 1, 1, -1, 1, -1, 1,
  ]);
}
