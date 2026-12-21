/**
 * The particle stage. Each particle has a place in the current shape and a
 * place in the next one; a transition flies every particle along its own
 * curve, the leaders first, so the cloud streams from one form into the next
 * instead of fading. Pages ask for a shape and a pose with go(); scroll
 * position inside a section turns and opens it.
 *
 * Plain WebGL 1, no three.js (that library was a 547 KB download on its own,
 * and three.js now needs WebGL 2, which older phones lack). The shader is the
 * one the three.js stage ran, so every shape and look renders the same.
 *
 * Two places it can draw:
 *  - screen: one fixed canvas behind the whole page (wide screens);
 *  - framed: inside a frame on the page (phones). The director moves the
 *    canvas into whichever frame holds the screen. The camera then fits the
 *    shape to the frame.
 *
 * Kept light:
 *  - It draws only while something moves: a morph, a turn, the scroll, a moving
 *    shape, the pointer. Slow idle motion (drift, a gentle spin) is drawn at
 *    30 fps, not 60.
 *  - Framed, the idle motion eases out a few seconds after the last change and
 *    the stage stops drawing: a shape at rest costs nothing.
 *  - A moving shape (the staircase, the agents) is recomputed only when it has
 *    actually moved, and a morph that starts mid-flight needs no trigonometry.
 *  - It stops while the tab is hidden, and while the director holds it (no
 *    frame on screen).
 */

import { animator, shape, type Animator, type Marker, type ShapeName } from './shapes';

export interface Pose {
  shape: ShapeName;
  /** Where the shape sits on wide screens (world units; ±3 is the edge of the text column). */
  x?: number;
  y?: number;
  z?: number;
  scale?: number;
  /** Resting turn, radians. */
  rotX?: number;
  rotY?: number;
  rotZ?: number;
  /** Idle spin, radians per second around y. */
  spin?: number;
  /** Extra turn across the section as it scrolls past. */
  scrollTurn?: number;
  /** Vertical stretch at the start and end of the section (the exploded stack). */
  scrollStretch?: [number, number];
  /** 0..1 brightness. */
  dim?: number;
  /**
   * Which way the stream flows in: the leaders come from this side. 'sweep' draws
   * the shape like a pen stroke, counter-clockwise from the top.
   */
  flow?: 'down' | 'up' | 'left' | 'right' | 'out' | 'sweep';
  /** Camera offset for a different point of view. */
  view?: [number, number, number];
  /**
   * Forms the shape with the scroll instead of on a timer: the particles wait in
   * a wide halo around the screen, then gather across this part of the section
   * (0..1). Scrolling back takes it apart again.
   */
  assemble?: [number, number];
  /** A turn in the screen plane, radians, across this part of the section (0..1). */
  scrollSpin?: { turn: number; range: [number, number] };
  /**
   * Turns the shape's twisting particles (Cloud.twist) about `axis`: slowly on
   * their own (`idle`, radians a second) and by `scroll` radians across the
   * section. A helix turning on its axis seems to stream along it.
   */
  twist?: { axis: [number, number, number]; idle: number; scroll: number };
  /**
   * For a shape that moves (an Animator in shapes.ts): it moves only with the
   * scroll. With `perScreen`, by that many units per screen height scrolled,
   * measured from the top of the page, so poses that share the shape continue
   * one motion between them (the staircase: steps climbed). With `perSection`,
   * by the section's own progress (0..1) times that. `evolve` (0..1) is how far
   * along the story this section is; the stage eases towards it.
   */
  animate?: { perScreen?: number; perSection?: number; evolve: number };
}

/** What a watcher hears every frame (see Stage.watch). */
export interface StageFrame {
  /**
   * Screen position, CSS px from the viewport's top left, of each watched point,
   * and its depth in the shape's own units (positive: towards the viewer).
   */
  points: { x: number; y: number; z: number }[];
  /** 0..1, how far the shape being assembled has gathered; 1 when not assembling. */
  form: number;
  /** The shape the particles are in, or heading for. */
  shape: ShapeName;
  /** A moving shape's markers (e.g. the agents' heads), placed like `points`. */
  markers: { x: number; y: number; z: number }[];
}

type Optional = 'scrollStretch' | 'view' | 'assemble' | 'scrollSpin' | 'twist' | 'animate';
type PoseState = Required<Omit<Pose, Optional>> & Pick<Pose, Optional>;

const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);

/*
 * Uniforms the two shaders share must have the same precision in both; the
 * fragment shader may only have mediump on an old phone, so those few are
 * declared mediump on both sides (they are only flags).
 */
const VERTEX = /* glsl */ `
  precision highp float;
  uniform mat4 uModel;
  uniform mat4 uView;
  uniform mat4 uProj;
  uniform float uMix;
  uniform float uSpread;
  uniform float uTime;
  uniform float uDrift;
  uniform float uSize;
  uniform float uPixel;
  uniform float uMinPx;
  uniform float uBurst;
  uniform vec3 uPointer;
  uniform float uPush;
  uniform mediump float uStyle;
  uniform vec2 uRes;
  uniform float uGrid;
  uniform mediump float uSkin;
  uniform vec3 uInk;
  uniform vec3 uLight;
  uniform vec3 uHot;
  uniform vec3 uCold;
  uniform mediump float uGlow;
  uniform mediump float uLeaf;
  uniform float uTwist;
  uniform vec3 uTwistAxis;
  attribute vec3 aFrom;
  attribute vec3 aTo;
  attribute vec3 aColFrom;
  attribute vec3 aColTo;
  attribute float aDelay;
  attribute float aSeed;
  attribute float aTwist;
  varying vec3 vColor;
  varying float vAlpha;
  varying float vSpin;
  varying float vPx;

  float ease(float t) { return t < 0.5 ? 4.0 * t * t * t : 1.0 - pow(-2.0 * t + 2.0, 3.0) * 0.5; }

  void main() {
    float t = clamp(uMix * (1.0 + uSpread) - aDelay * uSpread, 0.0, 1.0);
    float e = ease(t);

    // Twisting particles turn about the twist axis (Rodrigues' rotation).
    float ang = uTwist * aTwist;
    float cs = cos(ang);
    float sn = sin(ang);
    vec3 to = aTo * cs + cross(uTwistAxis, aTo) * sn + uTwistAxis * dot(uTwistAxis, aTo) * (1.0 - cs);

    // Each particle takes its own curved road, so the cloud streams rather than slides.
    vec3 mid = mix(aFrom, to, 0.5);
    float reach = length(to - aFrom);
    vec3 bend = vec3(sin(aSeed * 6.283), cos(aSeed * 4.1) * 0.6 + 0.4, sin(aSeed * 3.3 + 1.0));
    vec3 ctrl = mid + bend * (reach * 0.32 + 0.2);
    vec3 p = mix(mix(aFrom, ctrl, e), mix(ctrl, to, e), e);

    float d = uTime * 0.55 + aSeed * 40.0;
    // A breath of drift, small enough that lines stay lines.
    p += vec3(sin(d), cos(d * 1.3), sin(d * 0.7)) * 0.008 * uDrift;
    p *= 1.0 + uBurst * (0.4 + fract(aSeed * 3.7) * 0.9);

    vec4 world = uModel * vec4(p, 1.0);
    vec2 away = world.xy - uPointer.xy;
    float dist = length(away);
    world.xy += normalize(away + 1e-5) * uPush * smoothstep(1.3, 0.0, dist) * 0.38;

    vec4 mv = uView * world;
    gl_Position = uProj * mv;
    // Even sizes: a drawing made of dots reads cleaner than a cloud of mixed blobs.
    float size = uSize * (0.8 + fract(aSeed * 13.7) * 0.4);
    gl_PointSize = max(size * uPixel / -mv.z, uMinPx);

    vec3 c = mix(aColFrom, aColTo, e);
    float teal = clamp((c.g - c.r) * 1.4, 0.0, 1.0);
    float crimson = clamp((c.r - c.g) * 1.4, 0.0, 1.0);
    float light = dot(c, vec3(0.3, 0.5, 0.2));
    vAlpha = (0.8 + 0.2 * fract(aSeed * 7.3)) * (1.0 + 0.8 * sin(3.14159 * t));

    if (uStyle > 1.5) {
      // Retro: snap to a pixel grid and pick from a four-colour palette.
      vec2 px = (gl_Position.xy / gl_Position.w * 0.5 + 0.5) * uRes;
      px = floor(px / uGrid) * uGrid + uGrid * 0.5;
      gl_Position.xy = (px / uRes * 2.0 - 1.0) * gl_Position.w;
      gl_PointSize = uGrid;
      // cyan, gold, white, periwinkle: no red, no green
      vColor = crimson > 0.35 ? vec3(1.0, 0.804, 0.459)
        : teal > 0.35 ? vec3(0.451, 0.937, 0.969)
        : light > 0.72 ? vec3(0.957, 0.957, 0.957)
        : vec3(0.416, 0.49, 0.78);
      // Faint halo particles would be solid blocks here: leave them out.
      vAlpha = fract(aSeed * 9.7) > 0.12 && light > 0.32 ? 1.0 : 0.0;
    } else if (uStyle > 0.5) {
      // Classic: ink on paper.
      vec3 ink = vec3(0.1, 0.09, 0.08);
      vColor = mix(mix(ink, vec3(0.05, 0.38, 0.35), teal * 0.8), vec3(0.6, 0.12, 0.18), crimson * 0.85);
      gl_PointSize *= 0.85;
      vAlpha = (0.45 + 0.4 * fract(aSeed * 7.3)) * (1.0 + 0.5 * sin(3.14159 * t));
    } else {
      // Dark: in flight a particle glows; the stream is what leads the eye.
      vColor = c;
    }

    // A skin's own palette (styles/skins.css, theme.ts): teal parts take its
    // hot colour, crimson parts its cold one, the rest its ink, the brightest
    // its light colour.
    if (uSkin > 0.5 && uStyle < 1.5) {
      vec3 base = mix(uInk, uLight, smoothstep(0.45, 0.85, light));
      vColor = mix(mix(base, uHot, teal), uCold, crimson);
      if (uGlow > 0.5) gl_PointSize *= 1.7;
      if (uLeaf > 0.5) {
        // A leaf has less area than a round dot: drawn a little larger. A third of them
        // turn orange, so they read red, orange and yellow like the look's branch.
        gl_PointSize *= 1.55;
        vColor = mix(vColor, vec3(1.0, 0.48, 0.1), step(0.66, fract(aSeed * 17.3)) * 0.85);
      }
    }
    // Each leaf lies at its own angle and turns slowly, one way or the other.
    vSpin = aSeed * 40.0 + uTime * uDrift * (0.25 + fract(aSeed * 5.3) * 0.5) * (fract(aSeed * 2.1) > 0.5 ? 1.0 : -1.0);
    vPx = gl_PointSize;
  }
`;

const FRAGMENT = /* glsl */ `
  #ifdef GL_FRAGMENT_PRECISION_HIGH
  precision highp float;
  #else
  precision mediump float;
  #endif
  uniform float uOpacity;
  uniform mediump float uStyle;
  uniform mediump float uSkin;
  uniform float uSquare;
  uniform mediump float uGlow;
  uniform mediump float uLeaf;
  varying vec3 vColor;
  varying float vAlpha;
  varying float vSpin;
  varying float vPx;
  void main() {
    if (uSkin > 0.5 && uStyle < 1.5) {
      if (uLeaf > 0.5) {
        // A small leaf: the shape of the Anime look's branch (ui/AnimeScene.tsx).
        vec2 q = (gl_PointCoord - 0.5) * 2.0;
        float cs = cos(vSpin);
        float sn = sin(vSpin);
        q = vec2(cs * q.x - sn * q.y, sn * q.x + cs * q.y);
        float hw = 0.38;
        float hl = 0.92;
        // Two arcs that meet in points: their circles' centres and radius.
        float c = (hl * hl - hw * hw) / (2.0 * hw);
        float d = max(length(q - vec2(c, 0.0)), length(q + vec2(c, 0.0))) - (c + hw);
        float aa = 2.0 / max(vPx, 1.0);
        float a = smoothstep(aa, -aa, d);
        if (a <= 0.0) discard;
        // Folded along its midrib, as the scene's leaves: one half a shade darker.
        float shade = (q.x > 0.0 ? 0.8 : 1.0) * mix(0.75, 1.0, smoothstep(0.02, 0.1, abs(q.x)));
        gl_FragColor = vec4(vColor * shade, a * vAlpha * uOpacity);
        return;
      }
      if (uSquare > 0.5) {
        // Square points with hard edges.
        vec2 q = abs(gl_PointCoord - 0.5);
        if (max(q.x, q.y) > 0.36) discard;
        gl_FragColor = vec4(vColor, vAlpha * uOpacity);
        return;
      }
      if (uGlow > 0.5) {
        // A soft orb: bright in the middle, fading wide.
        float g = length(gl_PointCoord - 0.5);
        float glow = smoothstep(0.5, 0.0, g);
        gl_FragColor = vec4(vColor, glow * glow * vAlpha * uOpacity);
        return;
      }
    }
    if (uStyle > 1.5) {
      // Square pixels, hard edges.
      if (vAlpha < 0.5) discard;
      gl_FragColor = vec4(vColor, uOpacity);
      return;
    }
    float r = length(gl_PointCoord - 0.5);
    // A crisp dot with a short soft edge (it used to be an all-glow smudge).
    float a = smoothstep(0.5, 0.3, r);
    if (a <= 0.0) discard;
    gl_FragColor = vec4(vColor, a * vAlpha * uOpacity);
  }
`;

const UNIFORMS = [
  'uModel', 'uView', 'uProj', 'uMix', 'uSpread', 'uTime', 'uDrift', 'uSize', 'uPixel', 'uMinPx', 'uBurst', 'uPointer', 'uPush',
  'uStyle', 'uRes', 'uGrid', 'uSkin', 'uInk', 'uLight', 'uHot', 'uCold', 'uGlow', 'uLeaf', 'uTwist', 'uTwistAxis', 'uOpacity', 'uSquare',
] as const;
type UniformName = (typeof UNIFORMS)[number];
type AttributeName = 'aFrom' | 'aTo' | 'aColFrom' | 'aColTo' | 'aDelay' | 'aSeed' | 'aTwist';

function easeInOutCubic(t: number) {
  if (t < 0.5) return 4 * t * t * t;
  const u = 2 - 2 * t;
  return 1 - (u * u * u) / 2;
}

/* ------------------------------------------------------------ small math */

const FOV = (35 * Math.PI) / 180;
const TAN = Math.tan(FOV / 2);

/** A perspective projection (as three.js builds it), column-major. */
function perspective(out: Float32Array, aspect: number, near: number, far: number) {
  out.fill(0);
  out[0] = 1 / (TAN * aspect);
  out[5] = 1 / TAN;
  out[10] = -(far + near) / (far - near);
  out[11] = -1;
  out[14] = (-2 * far * near) / (far - near);
}

/** Translation, then rotation in XYZ order (three.js's default), then scale. */
function compose(out: Float32Array, x: number, y: number, z: number, rx: number, ry: number, rz: number, sx: number, sy: number, sz: number) {
  const a = Math.cos(rx), b = Math.sin(rx);
  const c = Math.cos(ry), d = Math.sin(ry);
  const e = Math.cos(rz), f = Math.sin(rz);
  const ae = a * e, af = a * f, be = b * e, bf = b * f;
  out[0] = c * e * sx;
  out[1] = (af + be * d) * sx;
  out[2] = (bf - ae * d) * sx;
  out[3] = 0;
  out[4] = -c * f * sy;
  out[5] = (ae - bf * d) * sy;
  out[6] = (be + af * d) * sy;
  out[7] = 0;
  out[8] = d * sz;
  out[9] = -b * c * sz;
  out[10] = a * c * sz;
  out[11] = 0;
  out[12] = x;
  out[13] = y;
  out[14] = z;
  out[15] = 1;
}

/**
 * A camera at `eye` looking at `target` (y up): its view matrix, and its axes
 * (right, up, back) for casting the pointer's ray.
 */
function lookAt(view: Float32Array, axes: Float32Array, ex: number, ey: number, ez: number, tx: number, ty: number, tz: number) {
  let zx = ex - tx, zy = ey - ty, zz = ez - tz;
  let len = Math.hypot(zx, zy, zz) || 1;
  zx /= len; zy /= len; zz /= len;
  // x = up × z, with up = (0, 1, 0)
  let xx = zz, xy = 0, xz = -zx;
  len = Math.hypot(xx, xy, xz) || 1;
  xx /= len; xy /= len; xz /= len;
  const yx = zy * xz - zz * xy, yy = zz * xx - zx * xz, yz = zx * xy - zy * xx;
  view[0] = xx; view[4] = xy; view[8] = xz; view[12] = -(xx * ex + xy * ey + xz * ez);
  view[1] = yx; view[5] = yy; view[9] = yz; view[13] = -(yx * ex + yy * ey + yz * ez);
  view[2] = zx; view[6] = zy; view[10] = zz; view[14] = -(zx * ex + zy * ey + zz * ez);
  view[3] = 0; view[7] = 0; view[11] = 0; view[15] = 1;
  axes.set([xx, xy, xz, yx, yy, yz, zx, zy, zz]);
}

interface Tween {
  from: number;
  to: number;
  start: number;
  duration: number;
  apply: (value: number) => void;
  done?: () => void;
}

export interface StageOptions {
  reduced: boolean;
  /** Starts inside a frame (a phone): fewer particles, as a frame is small. */
  framed: boolean;
}

export type StageStyle = 'dark' | 'classic' | 'retro';
/** A skin's particle palette (theme.ts ParticleSkin): rgb 0..1. */
export interface StageSkin {
  ink: [number, number, number];
  light: [number, number, number];
  hot: [number, number, number];
  cold: [number, number, number];
  square?: boolean;
  glow?: boolean;
  leaf?: boolean;
}
const STYLE_INDEX: Record<StageStyle, number> = { dark: 0, classic: 1, retro: 2 };

/** Framed, how long idle motion carries on after the last change before the stage rests. */
const IDLE_MS = 6000;
/** Framed: the shape's reach (shapes.ts draws within about ±2.6) fits the frame's shorter side. */
const FRAME_FIT = 2.95;

export class Stage {
  readonly count: number;
  private gl!: WebGLRenderingContext;
  private loc = {} as Record<UniformName, WebGLUniformLocation | null>;
  private buffers = {} as Record<AttributeName, WebGLBuffer | null>;
  private dirty = new Set<AttributeName>();
  private seeds: Float32Array;
  /** Each particle's curve (the shader's bend), worked out once. */
  private bend: Float32Array;
  private from: Float32Array;
  private to: Float32Array;
  private colFrom: Float32Array;
  private colTo: Float32Array;
  private delay: Float32Array;
  /** Per particle: does it twist (Cloud.twist)? */
  private twistTo: Float32Array;

  /* The uniforms, as numbers kept here and sent each frame. */
  private u = { mix: 1, spread: 0.7, opacity: 0, burst: 0, push: 0, style: 0, skin: 0, square: 0, glow: 0, leaf: 0, twist: 0 };
  private ink = [1, 1, 1];
  private light = [1, 1, 1];
  private hot = [1, 1, 1];
  private cold = [1, 1, 1];
  private additive = true;

  /* The shape's transform (three.js's group). */
  private pos = { x: 0, y: 0, z: 0 };
  private rot = { x: 0, y: 0, z: 0 };
  private scaleXZ = 1;
  private scaleY = 1;

  /** The twist angle the shader is using now. */
  private twistAngle = 0;
  /** The idle part of the twist, accumulated while the pose is held. */
  private twistIdle = 0;
  private twistAxis = [0, 1, 0];
  /** An animated shape's evolve level, eased towards the pose's (Pose.animate). */
  private animEvolve = 0;
  private animAt = NaN;
  private animFor: Animator | null = null;
  /** The markers the moving shape reported this frame. */
  private animMarks: Marker[] = [];
  private current: ShapeName = 'dust';
  private pose: PoseState;
  private progressValue = 0;
  private progressShown = 0;
  /** Set by go(): the section's first progress() is taken as-is, not eased into from the last one's. */
  private snapProgress = false;
  /** The pose's resting screen-plane turn; scrollSpin adds to it every frame. */
  private rzBase = 0;
  /**
   * The turn about y carried over from the last pose, fading to nothing. A new
   * pose's rotY and scrollTurn would otherwise apply in one frame: the old shape
   * visibly snapped round before it started to morph.
   */
  private ryCarry = 0;
  private ryCarryPending = false;
  private spinShown = 0;
  /** A shape waiting to gather out of the halo as the section scrolls. */
  private assembling: { shape: ShapeName; flow: NonNullable<Pose['flow']>; range: [number, number] } | null = null;
  /** True once that gathering has started: the morph then follows the scroll. */
  private scrubbing = false;
  private formShown = 1;
  /** Everyone listening for where things are on screen (the ring's words, the agents' names). */
  private watchers = new Set<{ points: [number, number, number][]; listener: (frame: StageFrame) => void; twist: boolean }>();
  private spinAngle = 0;
  private tweens = new Map<string, Tween>();

  /* Camera. */
  private model = new Float32Array(16);
  private view = new Float32Array(16);
  private proj = new Float32Array(16);
  private axes = new Float32Array(9);
  private cam = [0, 0, 10];
  private camBase = [0, 0, 10];
  private camTarget = [0, 0, 10];
  private camLookX = 0;
  private pointer = [9, 9];
  private pointerWorld = [99, 99, 0];
  private pushTarget = 0;

  /* Size. */
  private framed: boolean;
  private needsResize = true;
  private cssW = 1;
  private cssH = 1;
  private ratio = 1;
  private size = 0.042;
  private pixel = 400;
  private minPx = 0;
  private grid = 6;

  /* The loop. */
  private frame = 0;
  private last = 0;
  private lastDraw = 0;
  private activeAt = 0;
  private held = false;
  private lost = false;
  private disposed = false;
  private resizer: ResizeObserver | null = null;
  private drawn = 0;
  private cost = 0;

  constructor(private canvas: HTMLCanvasElement, private options: StageOptions) {
    this.framed = options.framed;
    // A frame is small: fewer particles fill it as densely as the full screen.
    this.count = options.framed ? 3000 : 7200;

    const n = this.count;
    this.seeds = new Float32Array(n);
    this.bend = new Float32Array(n * 3);
    for (let i = 0; i < n; i += 1) {
      const s = Math.random();
      this.seeds[i] = s;
      this.bend[i * 3] = Math.sin(s * 6.283);
      this.bend[i * 3 + 1] = Math.cos(s * 4.1) * 0.6 + 0.4;
      this.bend[i * 3 + 2] = Math.sin(s * 3.3 + 1);
    }
    const start = shape('dust', n);
    this.from = new Float32Array(start.pos);
    this.to = new Float32Array(start.pos);
    this.colFrom = new Float32Array(start.col);
    this.colTo = new Float32Array(start.col);
    this.delay = new Float32Array(n);
    this.twistTo = new Float32Array(n);

    if (!this.initGL()) throw new Error('No WebGL');

    this.pose = {
      shape: 'dust',
      x: 0,
      y: 0,
      z: 0,
      scale: 1,
      rotX: 0,
      rotY: 0,
      rotZ: 0,
      spin: 0.05,
      scrollTurn: 0,
      dim: 1,
      flow: 'down',
      scrollStretch: undefined,
      view: undefined,
    };

    if (typeof ResizeObserver === 'function') {
      this.resizer = new ResizeObserver(() => {
        this.needsResize = true;
        this.kick();
      });
      this.resizer.observe(canvas);
    }
    window.addEventListener('resize', this.onResize);
    window.addEventListener('pointermove', this.onPointer, { passive: true });
    document.addEventListener('visibilitychange', this.onVisibility);
    canvas.addEventListener('webglcontextlost', this.onLost);
    canvas.addEventListener('webglcontextrestored', this.onRestored);
    this.fade('opacity', 0, 1, 1200, (v) => (this.u.opacity = v));
  }

  /** Moves to a shape and pose. Same shape: only the pose changes. */
  go(next: Pose, duration = 1900) {
    const reduced = this.options.reduced;
    const target: PoseState = { ...this.pose, scrollTurn: 0, spin: 0.05, rotX: 0, rotY: 0, rotZ: 0, x: 0, y: 0, z: 0, scale: 1, dim: 1, flow: 'down' as const, scrollStretch: undefined, view: undefined, assemble: undefined, scrollSpin: undefined, twist: undefined, animate: undefined, ...next };

    // Carry the current screen-plane turn over as the new base, folded into
    // ±half a turn, so leaving a spun pose eases back instead of snapping.
    const turn = Math.PI * 2;
    const rz = this.rot.z;
    this.rzBase = rz - Math.round(rz / turn) * turn;
    this.spinShown = 0;

    if (next.assemble && !reduced) {
      if (this.assembling?.shape !== next.shape && this.current !== next.shape) {
        this.morph('halo', 'out', duration * 0.37);
        this.assembling = { shape: next.shape, flow: next.flow ?? 'out', range: next.assemble };
        this.scrubbing = false;
        this.formShown = 0;
      }
    } else {
      this.assembling = null;
      this.scrubbing = false;
      this.formShown = 1;
      if (next.shape !== this.current) {
        this.morph(next.shape, next.flow ?? 'down', reduced ? 0 : duration);
      }
    }
    this.pose = target;
    // Measured on the next frame, once this section's progress has come in.
    this.ryCarryPending = true;
    this.progressValue = 0;
    // Every section starts from where the visitor actually is; the turn they
    // would otherwise sweep through is carried over and faded instead (ryCarry).
    this.snapProgress = true;
    this.animAt = NaN;
    // A pose that doesn't spin should face the viewer: unwind to the nearest full turn.
    if (target.spin === 0) {
      const facing = Math.round(this.spinAngle / turn) * turn;
      if (reduced) this.spinAngle = facing;
      else this.fade('spin', this.spinAngle, facing, duration * 0.9, (v) => (this.spinAngle = v));
    }
    this.layout(reduced ? 0 : duration * 0.9);
    this.wake();
  }

  /** 0..1 position inside the current section. */
  progress(value: number) {
    if (value !== this.progressValue) this.wake();
    this.progressValue = value;
    // A scroll-driven pose starts where the visitor actually is, not where the
    // last section left off; otherwise it would sweep through itself on entry.
    if (this.snapProgress) {
      this.progressShown = value;
      this.snapProgress = false;
    }
  }

  /**
   * Reports, every frame drawn, where these points of the shape (in the shape's
   * own units, before the pose moves it) land on screen. With `twist`, the
   * points turn with the shape's twisting particles (Pose.twist). Any number
   * may listen at once; the returned function stops this one.
   */
  watch(points: [number, number, number][], listener: (frame: StageFrame) => void, twist = false): () => void {
    const watcher = { points, listener, twist };
    this.watchers.add(watcher);
    this.kick();
    return () => {
      this.watchers.delete(watcher);
    };
  }

  /** A skin's palette over the current style, or none (null). */
  setSkin(skin: StageSkin | null) {
    this.u.skin = skin ? 1 : 0;
    if (skin) {
      this.ink = [...skin.ink];
      this.light = [...skin.light];
      this.hot = [...skin.hot];
      this.cold = [...skin.cold];
      this.u.square = skin.square ? 1 : 0;
      this.u.glow = skin.glow ? 1 : 0;
      this.u.leaf = skin.leaf ? 1 : 0;
    }
    this.wake();
  }

  /** Glow, ink or pixels. */
  setStyle(style: StageStyle) {
    this.u.style = STYLE_INDEX[style];
    // Light adds up on a dark sky; ink and pixels are painted over the page.
    this.additive = style === 'dark';
    this.blend();
    this.wake();
  }

  /** One outward breath, e.g. when a message is sent. */
  burst() {
    if (this.options.reduced) return;
    this.fade('burst', 0, 1, 380, (v) => (this.u.burst = v), () => this.fade('burst', 1, 0, 1400, (v) => (this.u.burst = v)));
  }

  /**
   * Into a frame on the page (true) or back to the full screen (false). The
   * camera fits the shape to the frame; the pointer no longer moves it.
   */
  setFramed(framed: boolean) {
    this.framed = framed;
    this.needsResize = true;
    if (framed) {
      this.pointer = [9, 9];
      this.pushTarget = 0;
      this.u.push = 0;
    }
    this.wake();
  }

  /** Stops drawing (true), e.g. while no frame is on screen, or starts again. */
  hold(on: boolean) {
    if (this.held === on) return;
    this.held = on;
    if (on) {
      cancelAnimationFrame(this.frame);
      this.frame = 0;
    } else this.kick();
  }

  /**
   * Draws now and copies the picture into a 2D canvas: the still a frame keeps
   * once the stage has moved on to another frame.
   */
  snapshot(target: HTMLCanvasElement) {
    if (this.lost || this.disposed) return;
    const ctx = target.getContext('2d');
    if (!ctx) return;
    const w = Math.max(1, Math.round(target.clientWidth * this.ratio));
    const h = Math.max(1, Math.round(target.clientHeight * this.ratio));
    if (target.width !== w || target.height !== h) {
      target.width = w;
      target.height = h;
    }
    this.render(performance.now());
    ctx.clearRect(0, 0, w, h);
    ctx.drawImage(this.canvas, 0, 0, w, h);
  }

  /** For checking the cost: frames drawn so far, main-thread ms a frame, size. */
  stats() {
    return { count: this.count, framed: this.framed, ratio: this.ratio, w: this.canvas.width, h: this.canvas.height, drawn: this.drawn, cost: +this.cost.toFixed(2) };
  }

  dispose() {
    this.disposed = true;
    cancelAnimationFrame(this.frame);
    this.resizer?.disconnect();
    window.removeEventListener('resize', this.onResize);
    window.removeEventListener('pointermove', this.onPointer);
    document.removeEventListener('visibilitychange', this.onVisibility);
    this.canvas.removeEventListener('webglcontextlost', this.onLost);
    this.canvas.removeEventListener('webglcontextrestored', this.onRestored);
    this.gl.getExtension('WEBGL_lose_context')?.loseContext();
  }

  /* ---------------------------------------------------------------- inside */

  private initGL(): boolean {
    const gl = this.canvas.getContext('webgl', {
      alpha: true,
      antialias: false,
      depth: false,
      stencil: false,
      premultipliedAlpha: true,
      preserveDrawingBuffer: false,
      powerPreference: 'high-performance',
    });
    if (!gl) return false;
    this.gl = gl;
    const compile = (type: number, source: string) => {
      const shader = gl.createShader(type)!;
      gl.shaderSource(shader, source);
      gl.compileShader(shader);
      if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS) && !gl.isContextLost()) throw new Error(gl.getShaderInfoLog(shader) ?? 'shader');
      return shader;
    };
    const program = gl.createProgram()!;
    gl.attachShader(program, compile(gl.VERTEX_SHADER, VERTEX));
    gl.attachShader(program, compile(gl.FRAGMENT_SHADER, FRAGMENT));
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS) && !gl.isContextLost()) throw new Error(gl.getProgramInfoLog(program) ?? 'program');
    gl.useProgram(program);
    for (const name of UNIFORMS) this.loc[name] = gl.getUniformLocation(program, name);
    const attribute = (name: AttributeName, size: number, data: Float32Array, usage: number) => {
      const buffer = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
      gl.bufferData(gl.ARRAY_BUFFER, data, usage);
      const at = gl.getAttribLocation(program, name);
      if (at >= 0) {
        gl.enableVertexAttribArray(at);
        gl.vertexAttribPointer(at, size, gl.FLOAT, false, 0, 0);
      }
      this.buffers[name] = buffer;
    };
    attribute('aFrom', 3, this.from, gl.DYNAMIC_DRAW);
    attribute('aTo', 3, this.to, gl.DYNAMIC_DRAW);
    attribute('aColFrom', 3, this.colFrom, gl.DYNAMIC_DRAW);
    attribute('aColTo', 3, this.colTo, gl.DYNAMIC_DRAW);
    attribute('aDelay', 1, this.delay, gl.DYNAMIC_DRAW);
    attribute('aSeed', 1, this.seeds, gl.STATIC_DRAW);
    attribute('aTwist', 1, this.twistTo, gl.DYNAMIC_DRAW);
    gl.disable(gl.DEPTH_TEST);
    gl.enable(gl.BLEND);
    gl.blendEquation(gl.FUNC_ADD);
    gl.clearColor(0, 0, 0, 0);
    this.blend();
    this.needsResize = true;
    return true;
  }

  /** three.js's additive and normal blending, for colours that are not premultiplied. */
  private blend() {
    const gl = this.gl;
    if (!gl) return;
    if (this.additive) gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE, gl.ONE, gl.ONE);
    else gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
  }

  /** `scrub`: the mix is left at 0 for tick() to drive from the scroll. */
  private morph(name: ShapeName, flow: NonNullable<Pose['flow']>, duration: number, scrub = false) {
    const mixNow = this.u.mix;
    const spread = this.u.spread;
    const n = this.count;

    // A twisted target is drawn turned: bake that turn in, so the hand-over is seamless.
    if (this.twistAngle !== 0) this.bakeTwist();

    // Freeze where every particle is right now, so a transition can start mid-flight.
    if (mixNow < 1) {
      const { from, to, colFrom, colTo, bend, delay } = this;
      const a0 = mixNow * (1 + spread);
      for (let i = 0; i < n; i += 1) {
        let t = a0 - delay[i] * spread;
        t = t < 0 ? 0 : t > 1 ? 1 : t;
        const e = easeInOutCubic(t);
        const k = i * 3;
        const fx = from[k], fy = from[k + 1], fz = from[k + 2];
        const tx = to[k], ty = to[k + 1], tz = to[k + 2];
        const dx = tx - fx, dy = ty - fy, dz = tz - fz;
        const reach = Math.sqrt(dx * dx + dy * dy + dz * dz) * 0.32 + 0.2;
        const cx = (fx + tx) * 0.5 + bend[k] * reach;
        const cy = (fy + ty) * 0.5 + bend[k + 1] * reach;
        const cz = (fz + tz) * 0.5 + bend[k + 2] * reach;
        const ax = fx + (cx - fx) * e, ay = fy + (cy - fy) * e, az = fz + (cz - fz) * e;
        const bx = cx + (tx - cx) * e, by = cy + (ty - cy) * e, bz = cz + (tz - cz) * e;
        from[k] = ax + (bx - ax) * e;
        from[k + 1] = ay + (by - ay) * e;
        from[k + 2] = az + (bz - az) * e;
        colFrom[k] += (colTo[k] - colFrom[k]) * e;
        colFrom[k + 1] += (colTo[k + 1] - colFrom[k + 1]) * e;
        colFrom[k + 2] += (colTo[k + 2] - colFrom[k + 2]) * e;
      }
    } else {
      this.from.set(this.to);
      this.colFrom.set(this.colTo);
    }

    const cloud = shape(name, n);
    this.to.set(cloud.pos);
    this.colTo.set(cloud.col);
    if (cloud.twist) this.twistTo.set(cloud.twist);
    else this.twistTo.fill(0);

    // The leaders: whoever is nearest the side the stream comes from goes first.
    const to = this.to;
    const delay = this.delay;
    let lo = Infinity, hi = -Infinity;
    for (let i = 0; i < n; i += 1) {
      const k = i * 3;
      let v: number;
      switch (flow) {
        case 'up':
          v = to[k + 1];
          break;
        case 'left':
          v = -to[k];
          break;
        case 'right':
          v = to[k];
          break;
        case 'out':
          v = Math.sqrt(to[k] * to[k] + to[k + 1] * to[k + 1] + to[k + 2] * to[k + 2]);
          break;
        case 'sweep': {
          const a = Math.atan2(-to[k], to[k + 1]);
          v = a < 0 ? a + Math.PI * 2 : a;
          break;
        }
        default:
          // down: the top of the shape fills first
          v = -to[k + 1];
      }
      delay[i] = v;
      if (v < lo) lo = v;
      if (v > hi) hi = v;
    }
    const span = hi - lo || 1;
    for (let i = 0; i < n; i += 1) delay[i] = ((delay[i] - lo) / span) * 0.78 + this.seeds[i] * 0.22;

    for (const attr of ['aFrom', 'aTo', 'aColFrom', 'aColTo', 'aDelay', 'aTwist'] as const) this.dirty.add(attr);
    this.current = name;
    this.animAt = NaN;

    if (scrub) {
      this.tweens.delete('mix');
      this.u.mix = 0;
      return;
    }
    if (duration <= 0) {
      this.u.mix = 1;
      this.wake();
      return;
    }
    this.fade('mix', 0, 1, duration, (v) => (this.u.mix = v));
  }

  /**
   * Turns the twisting particles' targets by the current twist for real, then
   * zeroes the twist: what the shader drew a moment ago is now plain positions.
   */
  private bakeTwist() {
    const a = this.twistAngle;
    const cs = Math.cos(a), sn = Math.sin(a);
    const [kx, ky, kz] = this.twistAxis;
    for (let i = 0; i < this.count; i += 1) {
      if (!this.twistTo[i]) continue;
      const k = i * 3;
      const vx = this.to[k], vy = this.to[k + 1], vz = this.to[k + 2];
      const dot = (kx * vx + ky * vy + kz * vz) * (1 - cs);
      this.to[k] = vx * cs + (ky * vz - kz * vy) * sn + kx * dot;
      this.to[k + 1] = vy * cs + (kz * vx - kx * vz) * sn + ky * dot;
      this.to[k + 2] = vz * cs + (kx * vy - ky * vx) * sn + kz * dot;
      this.twistTo[i] = 0;
    }
    this.twistAngle = 0;
    this.twistIdle = 0;
    this.u.twist = 0;
    this.dirty.add('aTo');
    this.dirty.add('aTwist');
  }

  private layout(duration: number) {
    const p = this.pose;
    const ease = (key: string, from: number, to: number, apply: (v: number) => void) =>
      duration <= 0 ? apply(to) : this.fade(key, from, to, duration, apply);

    ease('x', this.pos.x, p.x, (v) => (this.pos.x = v));
    ease('y', this.pos.y, p.y, (v) => (this.pos.y = v));
    ease('z', this.pos.z, p.z, (v) => (this.pos.z = v));
    ease('s', this.scaleXZ, p.scale, (v) => {
      this.scaleXZ = v;
      this.scaleY = v * this.stretch();
    });
    ease('rx', this.rot.x, p.rotX, (v) => (this.rot.x = v));
    ease('rz', this.rzBase, p.rotZ, (v) => (this.rzBase = v));
    ease('dim', this.u.opacity, p.dim, (v) => (this.u.opacity = v));
    this.aimCamera();
  }

  private aimCamera() {
    const view = this.pose.view ?? [0, 0, 0];
    this.camTarget = [this.camBase[0] + view[0], this.camBase[1] + view[1], this.camBase[2] + view[2]];
  }

  private stretch() {
    const s = this.pose.scrollStretch;
    if (!s) return 1;
    return s[0] + (s[1] - s[0]) * this.progressShown;
  }

  private fade(key: string, from: number, to: number, duration: number, apply: (v: number) => void, done?: () => void) {
    this.tweens.set(key, { from, to, start: performance.now(), duration, apply, done });
    this.wake();
  }

  /** Something changed: idle motion may carry on a while, and frames are wanted. */
  private wake() {
    this.activeAt = performance.now();
    this.kick();
  }

  /** Asks for frames; the loop stops by itself once nothing moves. */
  private kick() {
    if (this.frame || this.disposed || this.lost || this.held || document.hidden) return;
    this.last = performance.now();
    this.frame = requestAnimationFrame(this.tick);
  }

  private tick = (now: number) => {
    this.frame = 0;
    if (this.disposed || this.lost || this.held || document.hidden) return;
    const started = performance.now();
    const dt = Math.min(0.05, Math.max(0, now - this.last) / 1000);
    this.last = now;
    const reduced = this.options.reduced;
    let busy = false;

    for (const [key, tween] of this.tweens) {
      const t = Math.min(1, (now - tween.start) / tween.duration);
      // The morph's own easing lives in the shader; everything else eases here.
      const k = key === 'mix' ? t : easeInOutCubic(t);
      tween.apply(tween.from + (tween.to - tween.from) * k);
      if (t >= 1) {
        this.tweens.delete(key);
        tween.done?.();
      }
      busy = true;
    }

    // Scroll inside a section turns the shape; smoothed so wheel steps don't jerk it.
    const gap = this.progressValue - this.progressShown;
    if (Math.abs(gap) > 1e-4) {
      this.progressShown += gap * Math.min(1, dt * 4);
      busy = true;
    } else this.progressShown = this.progressValue;

    // Idle motion: always on the full screen; framed, it eases out a few
    // seconds after the last change, and then the stage rests.
    const calm = reduced ? 0 : this.framed ? clamp01((IDLE_MS - (now - this.activeAt)) / 1500) : 1;
    const spinning = !reduced && this.pose.spin !== 0 && calm > 0 && !this.tweens.has('spin');
    if (spinning) this.spinAngle += this.pose.spin * dt * calm;
    const ry = this.pose.rotY + this.spinAngle + this.pose.scrollTurn * this.progressShown;
    if (this.ryCarryPending) {
      this.ryCarry = this.rot.y - ry;
      this.ryCarryPending = false;
    }
    if (this.ryCarry !== 0) {
      this.ryCarry *= Math.exp(-dt * 2.6);
      if (Math.abs(this.ryCarry) < 1e-4) this.ryCarry = 0;
      else busy = true;
    }
    this.rot.y = ry + this.ryCarry;
    if (this.pose.scrollStretch && !this.tweens.has('s')) this.scaleY = this.scaleXZ * this.stretch();

    // Gathering with the scroll: once the halo has settled round the edges and the
    // section reaches the start of its range, the halo flows into the shape and
    // the scroll decides how far.
    // Capped in speed, so a fast fling or an entry from below still reads as a gathering.
    if (this.assembling) {
      const [a, b] = this.assembling.range;
      const goal = clamp01((this.progressShown - a) / (b - a));
      if (!this.scrubbing && goal > 0 && !this.tweens.has('mix')) {
        this.morph(this.assembling.shape, this.assembling.flow, 0, true);
        this.scrubbing = true;
        this.formShown = 0;
      }
      if (this.scrubbing) {
        const step = dt * 1.7;
        const move = Math.max(-step, Math.min(step, goal - this.formShown));
        if (Math.abs(goal - this.formShown) > 1e-4) busy = true;
        this.formShown += move;
        this.u.mix = this.formShown;
      }
    }

    // The screen-plane turn, eased the same way so the whole shape rolls rather than jumps.
    const roll = this.pose.scrollSpin;
    const rollGoal = roll && !reduced ? roll.turn * easeInOutCubic(clamp01((this.progressShown - roll.range[0]) / (roll.range[1] - roll.range[0]))) : 0;
    if (Math.abs(rollGoal - this.spinShown) > 1e-4) {
      this.spinShown += (rollGoal - this.spinShown) * Math.min(1, dt * 5);
      busy = true;
    } else this.spinShown = rollGoal;
    this.rot.z = this.rzBase + this.spinShown;

    // Twist: a slow turn of its own, plus the scroll's share.
    const twist = this.pose.twist;
    let twisting = false;
    if (twist && !reduced) {
      const [ax, ay, az] = twist.axis;
      const len = Math.hypot(ax, ay, az) || 1;
      this.twistAxis = [ax / len, ay / len, az / len];
      this.twistIdle += twist.idle * dt * calm;
      twisting = twist.idle !== 0 && calm > 0;
      this.twistAngle = this.twistIdle + twist.scroll * this.progressShown;
      this.u.twist = this.twistAngle;
    }

    // A moving shape is redrawn from how far down the page the visitor is, only when that changed.
    if (this.stepAnimator(dt)) busy = true;

    // Pointer: particles near it lean away, then settle.
    this.pushTarget *= 0.96;
    if (this.pushTarget < 1e-3) this.pushTarget = 0;
    const push = this.pushTarget - this.u.push;
    if (Math.abs(push) > 1e-3) {
      this.u.push += push * Math.min(1, dt * 6);
      busy = true;
    } else this.u.push = this.pushTarget;

    // Camera drifts toward its view and follows the pointer a touch.
    const px = reduced || this.framed ? 0 : this.pointer[0];
    const py = reduced || this.framed ? 0 : this.pointer[1];
    const goal = [
      this.camTarget[0] + (Math.abs(px) < 2 ? px * 0.35 : 0),
      this.camTarget[1] + (Math.abs(py) < 2 ? py * 0.22 : 0),
      this.camTarget[2],
    ];
    for (let i = 0; i < 3; i += 1) {
      const d = goal[i] - this.cam[i];
      if (Math.abs(d) > 1e-4) {
        this.cam[i] += d * Math.min(1, dt * 1.8);
        busy = true;
      } else this.cam[i] = goal[i];
    }
    this.camLookX = this.pos.x * 0.35;

    // Idle motion is drawn at 30 fps; anything else at the display's rate.
    const drifting = !reduced && calm > 0;
    const idle = !busy && (drifting || spinning || twisting);
    if (busy || now - this.lastDraw >= 32) this.render(now, calm);
    this.cost += (performance.now() - started - this.cost) * 0.1;
    if (busy || idle) this.frame = requestAnimationFrame(this.tick);
  };

  /** Runs the moving shape if it has moved; true if it did. */
  private stepAnimator(dt: number): boolean {
    const anim = this.pose.animate;
    if (!anim || this.options.reduced || this.current !== this.pose.shape) {
      this.animMarks = [];
      return false;
    }
    const move = animator(this.current, this.count);
    if (!move) return false;
    const at =
      anim.perSection !== undefined
        ? this.progressShown * anim.perSection
        : (window.scrollY / Math.max(window.innerHeight, 1)) * (anim.perScreen ?? 1);
    const gap = anim.evolve - this.animEvolve;
    const evolving = Math.abs(gap) > 1e-3;
    if (evolving) this.animEvolve += gap * Math.min(1, dt * 1.5);
    else this.animEvolve = anim.evolve;
    if (!evolving && move === this.animFor && Math.abs(at - this.animAt) < 1e-5) return false;
    this.animFor = move;
    this.animAt = at;
    this.animMarks = move(this.to, this.colTo, at, this.animEvolve) ?? [];
    this.dirty.add('aTo');
    this.dirty.add('aColTo');
    return true;
  }

  private upload() {
    if (!this.dirty.size) return;
    const gl = this.gl;
    const data: Record<AttributeName, Float32Array> = {
      aFrom: this.from,
      aTo: this.to,
      aColFrom: this.colFrom,
      aColTo: this.colTo,
      aDelay: this.delay,
      aSeed: this.seeds,
      aTwist: this.twistTo,
    };
    for (const name of this.dirty) {
      gl.bindBuffer(gl.ARRAY_BUFFER, this.buffers[name]);
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, data[name]);
    }
    this.dirty.clear();
  }

  private render(now: number, calm = 1) {
    if (this.lost) return;
    if (this.needsResize) this.resize();
    const gl = this.gl;
    this.upload();
    compose(this.model, this.pos.x, this.pos.y, this.pos.z, this.rot.x, this.rot.y, this.rot.z, this.scaleXZ, this.scaleY, this.scaleXZ);
    lookAt(this.view, this.axes, this.cam[0], this.cam[1], this.cam[2], this.camLookX, 0, 0);
    const L = this.loc;
    const u = this.u;
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.uniformMatrix4fv(L.uModel, false, this.model);
    gl.uniformMatrix4fv(L.uView, false, this.view);
    gl.uniformMatrix4fv(L.uProj, false, this.proj);
    gl.uniform1f(L.uMix, u.mix);
    gl.uniform1f(L.uSpread, u.spread);
    gl.uniform1f(L.uTime, now / 1000);
    gl.uniform1f(L.uDrift, this.options.reduced ? 0 : calm);
    gl.uniform1f(L.uSize, this.size);
    gl.uniform1f(L.uPixel, this.pixel);
    gl.uniform1f(L.uMinPx, this.minPx);
    gl.uniform1f(L.uOpacity, u.opacity);
    gl.uniform1f(L.uBurst, u.burst);
    gl.uniform3f(L.uPointer, this.pointerWorld[0], this.pointerWorld[1], this.pointerWorld[2]);
    gl.uniform1f(L.uPush, u.push);
    gl.uniform1f(L.uStyle, u.style);
    gl.uniform2f(L.uRes, this.canvas.width, this.canvas.height);
    gl.uniform1f(L.uGrid, this.grid);
    gl.uniform1f(L.uSkin, u.skin);
    gl.uniform3f(L.uInk, this.ink[0], this.ink[1], this.ink[2]);
    gl.uniform3f(L.uLight, this.light[0], this.light[1], this.light[2]);
    gl.uniform3f(L.uHot, this.hot[0], this.hot[1], this.hot[2]);
    gl.uniform3f(L.uCold, this.cold[0], this.cold[1], this.cold[2]);
    gl.uniform1f(L.uSquare, u.square);
    gl.uniform1f(L.uGlow, u.glow);
    gl.uniform1f(L.uLeaf, u.leaf);
    gl.uniform1f(L.uTwist, u.twist);
    gl.uniform3f(L.uTwistAxis, this.twistAxis[0], this.twistAxis[1], this.twistAxis[2]);
    gl.drawArrays(gl.POINTS, 0, this.count);
    this.lastDraw = now;
    this.drawn += 1;
    if (this.watchers.size) this.notify();
  }

  /** Shape units to CSS px on screen, through this frame's matrices. */
  private project(x: number, y: number, z: number, offsetX: number, offsetY: number) {
    const m = this.model;
    const wx = m[0] * x + m[4] * y + m[8] * z + m[12];
    const wy = m[1] * x + m[5] * y + m[9] * z + m[13];
    const wz = m[2] * x + m[6] * y + m[10] * z + m[14];
    const v = this.view;
    const vx = v[0] * wx + v[4] * wy + v[8] * wz + v[12];
    const vy = v[1] * wx + v[5] * wy + v[9] * wz + v[13];
    const vz = v[2] * wx + v[6] * wy + v[10] * wz + v[14];
    const w = -vz || 1e-6;
    const nx = (this.proj[0] * vx) / w;
    const ny = (this.proj[5] * vy) / w;
    return { x: offsetX + ((nx + 1) / 2) * this.cssW, y: offsetY + ((1 - ny) / 2) * this.cssH, z };
  }

  private notify() {
    let ox = 0;
    let oy = 0;
    if (this.framed) {
      const box = this.canvas.getBoundingClientRect();
      ox = box.left;
      oy = box.top;
    }
    const markers = this.pose.animate && this.current === this.pose.shape ? this.animMarks.map(([x, y, z]) => this.project(x, y, z, ox, oy)) : [];
    const form = this.assembling ? (this.scrubbing ? this.formShown : 0) : 1;
    const shapeNow = this.assembling?.shape ?? this.current;
    const cs = Math.cos(this.twistAngle), sn = Math.sin(this.twistAngle);
    const [kx, ky, kz] = this.twistAxis;
    for (const watcher of this.watchers) {
      const turn = watcher.twist && this.twistAngle !== 0;
      const points = watcher.points.map(([x, y, z]) => {
        if (!turn) return this.project(x, y, z, ox, oy);
        const dot = (kx * x + ky * y + kz * z) * (1 - cs);
        const tx = x * cs + (ky * z - kz * y) * sn + kx * dot;
        const ty = y * cs + (kz * x - kx * z) * sn + ky * dot;
        const tz = z * cs + (kx * y - ky * x) * sn + kz * dot;
        return this.project(tx, ty, tz, ox, oy);
      });
      watcher.listener({ points, markers, form, shape: shapeNow });
    }
  }

  /**
   * Sizes the drawing to the canvas's own box. On the full screen that box is
   * 100vh tall, which on a phone is taller than innerHeight while the toolbars
   * show; measured, the shapes keep their proportions as the toolbars come and go.
   */
  private resize() {
    this.needsResize = false;
    const w = this.canvas.clientWidth || (this.framed ? 1 : window.innerWidth);
    const h = this.canvas.clientHeight || (this.framed ? 1 : window.innerHeight);
    this.ratio = Math.min(window.devicePixelRatio || 1, this.framed ? 1.5 : 1.75);
    const W = Math.max(1, Math.round(w * this.ratio));
    const H = Math.max(1, Math.round(h * this.ratio));
    if (this.canvas.width !== W || this.canvas.height !== H) {
      this.canvas.width = W;
      this.canvas.height = H;
    }
    this.gl.viewport(0, 0, W, H);
    this.cssW = w;
    this.cssH = h;
    const aspect = w / h;
    perspective(this.proj, aspect, 0.1, 100);
    if (this.framed) {
      // Far enough back that the shape fills the frame's shorter side.
      const distance = FRAME_FIT / (TAN * Math.min(1, aspect));
      this.camBase = [0, 0, distance];
      // Dots about 2.2 to 3.4 CSS px, by the frame's size, never under 1.5 device px.
      // (A dot's size on screen is size × pixel / its distance from the camera.)
      const css = Math.min(3.4, Math.max(2.2, Math.min(w, h) * 0.0085));
      this.size = 0.042;
      this.pixel = (css * this.ratio * distance) / 0.042;
      this.minPx = Math.max(1.5, this.ratio * 1.1);
    } else {
      // Keep the shapes the same size on tall and wide screens alike.
      this.camBase = [0, 0, aspect < 1 ? 12.5 : 10];
      this.size = 0.042;
      this.pixel = h * this.ratio * 0.9;
      this.minPx = 0;
    }
    this.cam[2] = this.camBase[2];
    this.grid = Math.max(2, Math.round(3 * this.ratio));
    this.aimCamera();
  }

  private onResize = () => {
    this.needsResize = true;
    this.kick();
  };

  private onPointer = (event: PointerEvent) => {
    if (this.options.reduced || this.framed || event.pointerType === 'touch') return;
    const x = (event.clientX / window.innerWidth) * 2 - 1;
    const y = -(event.clientY / window.innerHeight) * 2 + 1;
    this.pointer = [x, y];
    // The ray from the camera through the pointer, where it meets the shapes' plane (z = 0).
    const aspect = this.cssW / this.cssH;
    const a = this.axes;
    const cx = x * TAN * aspect, cy = y * TAN;
    const dx = a[0] * cx + a[3] * cy - a[6];
    const dy = a[1] * cx + a[4] * cy - a[7];
    const dz = a[2] * cx + a[5] * cy - a[8];
    if (Math.abs(dz) > 1e-6) {
      const t = -this.cam[2] / dz;
      if (t > 0) this.pointerWorld = [this.cam[0] + dx * t, this.cam[1] + dy * t, 0];
    }
    this.pushTarget = 1;
    this.wake();
  };

  private onVisibility = () => {
    if (!document.hidden) this.kick();
  };

  private onLost = (event: Event) => {
    event.preventDefault();
    cancelAnimationFrame(this.frame);
    this.frame = 0;
    this.lost = true;
  };

  private onRestored = () => {
    this.lost = false;
    this.initGL();
    for (const attr of ['aFrom', 'aTo', 'aColFrom', 'aColTo', 'aDelay', 'aTwist'] as const) this.dirty.add(attr);
    this.kick();
  };
}
