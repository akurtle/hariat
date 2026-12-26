import { MercatorCoordinate, type CustomLayerInterface, type MapLibreMap } from "maplibre-gl";
import { clamp, metersPerPixel } from "../geo";
import { easeOutBack, easeOutCubic } from "../cameraMath";
import { AVATARS, buildShadowQuad, FLOATS_PER_VERTEX, type Avatar } from "./avatars";

/**
 * What the vehicle layer draws. The drive controller mutates this object every
 * frame and asks the map to repaint; React never sees it.
 */
export interface VehiclePose {
  /** Car, cyclist or walker, from the route's travel mode. */
  avatar: Avatar;
  lng: number;
  lat: number;
  /** Degrees clockwise from north. */
  bearing: number;
  /** 0 hidden … 1 fully shown; it drops in and scales up as it rises. */
  reveal: number;
  /** Roughly how big it looks on screen, CSS pixels (never smaller than life size). */
  sizePx: number;
  /** Limb swing for the gait, radians (0 standing still). */
  swing: number;
  /** Wheel roll, radians. */
  spin: number;
}

export const VEHICLE_LAYER_ID = "drive-vehicle";

const CAR_VS = `#version 300 es
uniform mat4 u_matrix;
uniform vec2 u_rot;
uniform float u_swing;
uniform float u_spin;
in vec3 a_pos;
in vec3 a_normal;
in vec3 a_color;
in vec4 a_anim;
out vec3 v_color;
void main() {
  // Limbs and wheels turn about the x axis through their own pivot (see avatars.ts).
  float ang = a_anim.x * u_swing + a_anim.y * u_spin;
  float c = cos(ang);
  float s = sin(ang);
  vec2 yz = a_pos.yz - a_anim.zw;
  vec3 pos = vec3(a_pos.x, a_anim.z + c * yz.x - s * yz.y, a_anim.w + s * yz.x + c * yz.y);
  vec3 nl = vec3(a_normal.x, c * a_normal.y - s * a_normal.z, s * a_normal.y + c * a_normal.z);
  // Shade in a north-up frame so the light stays put while the vehicle turns.
  vec3 n = vec3(u_rot.x * nl.x - u_rot.y * nl.y,
                u_rot.y * nl.x + u_rot.x * nl.y,
                nl.z);
  vec3 sun = normalize(vec3(0.35, -0.45, 0.82));
  float diffuse = max(dot(n, sun), 0.0);
  float sky = 0.5 + 0.5 * n.z;
  v_color = a_color * (0.42 + 0.22 * sky + 0.46 * diffuse);
  gl_Position = u_matrix * vec4(pos, 1.0);
}`;

const CAR_FS = `#version 300 es
precision mediump float;
uniform float u_alpha;
in vec3 v_color;
out vec4 fragColor;
void main() {
  fragColor = vec4(v_color, 1.0) * u_alpha;
}`;

const SHADOW_VS = `#version 300 es
uniform mat4 u_matrix;
uniform vec2 u_size;
in vec2 a_pos;
in vec2 a_uv;
out vec2 v_uv;
void main() {
  v_uv = a_uv;
  gl_Position = u_matrix * vec4(a_pos * u_size, 0.02, 1.0);
}`;

const SHADOW_FS = `#version 300 es
precision mediump float;
uniform float u_alpha;
in vec2 v_uv;
out vec4 fragColor;
void main() {
  float d = length(v_uv);
  float a = (1.0 - smoothstep(0.35, 1.0, d)) * 0.34 * u_alpha;
  fragColor = vec4(0.05, 0.09, 0.12, 1.0) * a;
}`;

interface MeshGl {
  vao: WebGLVertexArrayObject;
  count: number;
}

interface GlResources {
  car: WebGLProgram;
  shadow: WebGLProgram;
  meshes: Record<Avatar, MeshGl>;
  shadowVao: WebGLVertexArrayObject;
  buffers: WebGLBuffer[];
  uCarMatrix: WebGLUniformLocation | null;
  uCarRot: WebGLUniformLocation | null;
  uCarAlpha: WebGLUniformLocation | null;
  uSwing: WebGLUniformLocation | null;
  uSpin: WebGLUniformLocation | null;
  uShadowMatrix: WebGLUniformLocation | null;
  uShadowAlpha: WebGLUniformLocation | null;
  uShadowSize: WebGLUniformLocation | null;
}

function compile(gl: WebGL2RenderingContext, vs: string, fs: string): WebGLProgram {
  const program = gl.createProgram();
  for (const [type, src] of [
    [gl.VERTEX_SHADER, vs],
    [gl.FRAGMENT_SHADER, fs],
  ] as const) {
    const shader = gl.createShader(type)!;
    gl.shaderSource(shader, src);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS) && !gl.isContextLost()) {
      throw new Error(`Car shader failed: ${gl.getShaderInfoLog(shader) ?? "unknown"}`);
    }
    gl.attachShader(program, shader);
    gl.deleteShader(shader);
  }
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS) && !gl.isContextLost()) {
    throw new Error(`Car program failed: ${gl.getProgramInfoLog(program) ?? "unknown"}`);
  }
  return program;
}

/** out = a × b, column-major 4×4. */
function multiply(out: Float64Array, a: ArrayLike<number>, b: ArrayLike<number>): void {
  for (let c = 0; c < 4; c++) {
    for (let r = 0; r < 4; r++) {
      let s = 0;
      for (let k = 0; k < 4; k++) s += a[k * 4 + r]! * b[c * 4 + k]!;
      out[c * 4 + r] = s;
    }
  }
}

/**
 * A MapLibre custom layer that draws a small 3D car, cyclist or walker straight
 * into the map's own WebGL context, depth-tested against the 3D buildings.
 * Plain WebGL2 rather than Three.js: three small meshes and two tiny shaders
 * don't justify a 600 kB dependency or a second scene graph (see DECISIONS.md,
 * decision 40). All three meshes are uploaded once; the pose picks one.
 *
 * The layer survives WebGL context loss: MapLibre drops custom layers when it
 * rebuilds the style after a restore, and the drive controller adds this one
 * back, which runs `onAdd` again with the new context.
 */
export function createVehicleLayer(pose: VehiclePose): CustomLayerInterface {
  let map: MapLibreMap | null = null;
  let res: GlResources | null = null;
  const model = new Float64Array(16);
  const shadowModel = new Float64Array(16);
  const mvp64 = new Float64Array(16);
  const mvp = new Float32Array(16);

  function setModel(out: Float64Array, s: number, z: number, cos: number, sin: number) {
    const m = MercatorCoordinate.fromLngLat({ lng: pose.lng, lat: pose.lat }, 0);
    // T(m) · S(s, -s, s) · Rz(-bearing): local +y (the bonnet) points along the bearing.
    out.fill(0);
    out[0] = s * cos;
    out[1] = -s * sin;
    out[4] = -s * sin;
    out[5] = -s * cos;
    out[10] = s;
    out[12] = m.x;
    out[13] = m.y;
    out[14] = z;
    out[15] = 1;
  }

  return {
    id: VEHICLE_LAYER_ID,
    type: "custom",
    renderingMode: "3d",

    onAdd(m, gl) {
      map = m;
      const car = compile(gl, CAR_VS, CAR_FS);
      const shadow = compile(gl, SHADOW_VS, SHADOW_FS);
      const quad = buildShadowQuad();
      const stride = FLOATS_PER_VERTEX * 4;
      const buffers: WebGLBuffer[] = [];

      const upload = (avatar: Avatar): MeshGl => {
        const mesh = AVATARS[avatar].build();
        const vao = gl.createVertexArray()!;
        gl.bindVertexArray(vao);
        const buf = gl.createBuffer()!;
        buffers.push(buf);
        gl.bindBuffer(gl.ARRAY_BUFFER, buf);
        gl.bufferData(gl.ARRAY_BUFFER, mesh, gl.STATIC_DRAW);
        for (const [name, size, offset] of [
          ["a_pos", 3, 0],
          ["a_normal", 3, 12],
          ["a_color", 3, 24],
          ["a_anim", 4, 36],
        ] as const) {
          const loc = gl.getAttribLocation(car, name);
          gl.enableVertexAttribArray(loc);
          gl.vertexAttribPointer(loc, size, gl.FLOAT, false, stride, offset);
        }
        return { vao, count: mesh.length / FLOATS_PER_VERTEX };
      };
      const meshes = { car: upload("car"), bike: upload("bike"), person: upload("person") };

      const shadowVao = gl.createVertexArray()!;
      gl.bindVertexArray(shadowVao);
      const shadowBuf = gl.createBuffer()!;
      buffers.push(shadowBuf);
      gl.bindBuffer(gl.ARRAY_BUFFER, shadowBuf);
      gl.bufferData(gl.ARRAY_BUFFER, quad, gl.STATIC_DRAW);
      for (const [name, offset] of [
        ["a_pos", 0],
        ["a_uv", 8],
      ] as const) {
        const loc = gl.getAttribLocation(shadow, name);
        gl.enableVertexAttribArray(loc);
        gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 16, offset);
      }
      gl.bindVertexArray(null);
      gl.bindBuffer(gl.ARRAY_BUFFER, null);

      res = {
        car,
        shadow,
        meshes,
        shadowVao,
        buffers,
        uCarMatrix: gl.getUniformLocation(car, "u_matrix"),
        uCarRot: gl.getUniformLocation(car, "u_rot"),
        uCarAlpha: gl.getUniformLocation(car, "u_alpha"),
        uSwing: gl.getUniformLocation(car, "u_swing"),
        uSpin: gl.getUniformLocation(car, "u_spin"),
        uShadowMatrix: gl.getUniformLocation(shadow, "u_matrix"),
        uShadowAlpha: gl.getUniformLocation(shadow, "u_alpha"),
        uShadowSize: gl.getUniformLocation(shadow, "u_size"),
      };
    },

    onRemove(_m, gl) {
      if (res && !gl.isContextLost()) {
        gl.deleteProgram(res.car);
        gl.deleteProgram(res.shadow);
        Object.values(res.meshes).forEach((m) => gl.deleteVertexArray(m.vao));
        gl.deleteVertexArray(res.shadowVao);
        res.buffers.forEach((b) => gl.deleteBuffer(b));
      }
      res = null;
      map = null;
    },

    render(gl, options) {
      if (!res || !map || pose.reveal <= 0.001 || gl.isContextLost()) return;
      const reveal = clamp(pose.reveal, 0, 1);
      const spec = AVATARS[pose.avatar];
      const mesh = res.meshes[pose.avatar];
      const meter = MercatorCoordinate.fromLngLat(
        { lng: pose.lng, lat: pose.lat },
        0,
      ).meterInMercatorCoordinateUnits();
      const mpp = metersPerPixel(pose.lat, map.getZoom());
      const lifeScale = Math.max(1, (pose.sizePx * mpp) / spec.sizeM);
      const grow = easeOutBack(reveal);
      const s = meter * lifeScale * grow;
      const rad = (-pose.bearing * Math.PI) / 180;
      const cos = Math.cos(rad);
      const sin = Math.sin(rad);
      // Drops in from a few car-heights up as it appears.
      const drop = (1 - easeOutCubic(reveal)) * 5 * meter * lifeScale;
      const alpha = clamp(reveal * 2.2, 0, 1);
      const projection = options.defaultProjectionData.mainMatrix;

      gl.enable(gl.BLEND);
      gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
      gl.disable(gl.CULL_FACE);
      gl.disable(gl.STENCIL_TEST);

      // Shadow first: on the ground, no depth writes.
      setModel(shadowModel, meter * lifeScale * Math.max(0.2, grow), 0, cos, sin);
      multiply(mvp64, projection, shadowModel);
      mvp.set(mvp64);
      gl.useProgram(res.shadow);
      gl.uniformMatrix4fv(res.uShadowMatrix, false, mvp);
      gl.uniform2f(res.uShadowSize, spec.shadow.x, spec.shadow.y);
      // The shadow firms up as the car lands.
      gl.uniform1f(res.uShadowAlpha, alpha * (0.35 + 0.65 * easeOutCubic(reveal)));
      gl.enable(gl.DEPTH_TEST);
      gl.depthFunc(gl.LEQUAL);
      gl.depthMask(false);
      gl.bindVertexArray(res.shadowVao);
      gl.drawArrays(gl.TRIANGLES, 0, 6);

      // The vehicle, depth-tested against itself and the buildings.
      setModel(model, s, drop, cos, sin);
      multiply(mvp64, projection, model);
      mvp.set(mvp64);
      gl.useProgram(res.car);
      gl.uniformMatrix4fv(res.uCarMatrix, false, mvp);
      gl.uniform2f(res.uCarRot, cos, sin);
      gl.uniform1f(res.uCarAlpha, alpha);
      gl.uniform1f(res.uSwing, pose.swing);
      gl.uniform1f(res.uSpin, pose.spin);
      gl.depthMask(true);
      gl.bindVertexArray(mesh.vao);
      gl.drawArrays(gl.TRIANGLES, 0, mesh.count);
      gl.bindVertexArray(null);
    },
  };
}
