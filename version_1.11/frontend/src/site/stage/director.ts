/**
 * The one door to the particle stage. The stage loads in its own small chunk
 * after the first paint; anything asked of it before then is remembered and
 * replayed.
 *
 * Two layouts, one stage:
 *  - Wide screens: one fixed canvas behind the page. Sections take the screen
 *    in turn (useScene and friends) and the particles take their shape.
 *  - Phones (up to 900px wide): the shapes stand in frames on the page (ui/StageFrame).
 *    The one canvas moves into whichever frame holds most of the screen, and
 *    the particles stream into that frame's shape. A frame it leaves keeps a
 *    still of its shape. Nothing is drawn behind the text, so the text needs
 *    no halo or glass, and with no frame on screen nothing is drawn at all.
 */

import { useEffect, useLayoutEffect, useState, type RefObject } from 'react';
import { ScrollTrigger } from '../motion/motion';
import { hasLogo, logoCloud } from './logos';
import { pictureCloud } from './picture';
import { animator, registerCloud, shape, type ShapeName } from './shapes';
import type { Pose, Stage, StageFrame, StageSkin, StageStyle } from './Stage';

export type { StageFrame };

let instance: Stage | null = null;
let canvas: HTMLCanvasElement | null = null;
let home: HTMLElement | null = null;
let queued: { pose: Pose; duration?: number } | null = null;
/** Every page element following the particles; replayed onto the stage once it has loaded. */
const watching = new Set<{ points: [number, number, number][]; listener: (frame: StageFrame) => void; twist: boolean; stop?: () => void }>();
let lastPose: Pose | null = null;
let style: StageStyle = 'dark';
let skin: StageSkin | null = null;
let projectToken = 0;
/** The latest full-screen request, replayed when a phone-sized window grows wide again. */
let lastScreen: (() => void) | null = null;

/* ------------------------------------------------------------ the layout */

const PHONE = '(max-width: 900px)';
const phoneQuery = typeof window !== 'undefined' ? window.matchMedia(PHONE) : null;
let framed = !!phoneQuery?.matches;
const modeListeners = new Set<() => void>();

/** True on phones: the shapes stand in frames on the page. */
export function isFramed(): boolean {
  return framed;
}

/** Re-renders when the layout switches between frames and the full screen. */
export function useFramed(): boolean {
  const [value, setValue] = useState(framed);
  useEffect(() => {
    const update = () => setValue(framed);
    modeListeners.add(update);
    update();
    return () => {
      modeListeners.delete(update);
    };
  }, []);
  return value;
}

phoneQuery?.addEventListener('change', (event) => setMode(event.matches));

function setMode(next: boolean) {
  if (next === framed) return;
  framed = next;
  modeListeners.forEach((listener) => listener());
  if (!instance || !canvas) return;
  if (framed) {
    // The frames mount with the re-render and claim the stage.
    park();
    return;
  }
  owner?.el.classList.remove('is-live');
  owner = null;
  if (home) home.appendChild(canvas);
  canvas.hidden = false;
  instance.setFramed(false);
  instance.hold(false);
  lastScreen?.();
}

/* ----------------------------------------------------------- the screen */

/**
 * Screen pixels per world unit where the shapes stand (z = 0). Mirrors the
 * stage's camera: a 35° vertical field of view from z = 10 (12.5 on tall
 * screens). Lets a page put a shape in a gap it has measured in pixels.
 */
export function pixelsPerUnit(): number {
  const w = window.innerWidth;
  const h = window.innerHeight;
  const distance = w / h < 1 ? 12.5 : 10;
  return h / (2 * Math.tan((35 * Math.PI) / 360) * distance);
}

/**
 * Where to put a shape, at z = 0, so its middle shows at this point on screen
 * (CSS pixels). The camera turns to look a third of the way toward the shape
 * (camLook in Stage.ts), so a shape at x shows nearer the middle than x alone
 * says: the angle it is seen at is atan(x / d) - atan(0.35 x / d). That is
 * solved for x here.
 */
export function worldAt(x: number, y: number): { x: number; y: number } {
  const w = window.innerWidth;
  const h = window.innerHeight;
  const distance = w / h < 1 ? 12.5 : 10;
  const focal = h / 2 / Math.tan((35 * Math.PI) / 360);
  const seen = Math.atan((x - w / 2) / focal);
  const angle = (worldX: number) => Math.atan(worldX / distance) - Math.atan((0.35 * worldX) / distance);
  let low = -40;
  let high = 40;
  for (let i = 0; i < 40; i += 1) {
    const mid = (low + high) / 2;
    if (angle(mid) < seen) low = mid;
    else high = mid;
  }
  return { x: (low + high) / 2, y: -(y - h / 2) / pixelsPerUnit() };
}

/** Where a project's logo sits: the right-hand column, clear of the text. */
const LOGO_POSE: Omit<Pose, 'shape'> = { x: 3.5, y: 0.05, scale: 0.54, rotY: -0.2, spin: 0, scrollTurn: 0.3, flow: 'left' };

/**
 * Creates the stage's canvas in `holder` (an empty element React never
 * touches, so the canvas can move into frames and back freely).
 */
export function mountStage(holder: HTMLElement, reduced: boolean): () => void {
  let alive = true;
  home = holder;
  const element = document.createElement('canvas');
  element.className = 'stage';
  element.setAttribute('aria-hidden', 'true');
  element.hidden = framed;
  holder.appendChild(element);
  canvas = element;
  void import('./Stage').then(({ Stage }) => {
    if (!alive) return;
    try {
      instance = new Stage(element, { reduced, framed });
      instance.setStyle(style);
      instance.setSkin(skin);
    } catch {
      // No WebGL: the site reads fine without the particles.
      element.remove();
      canvas = null;
      instance = null;
      return;
    }
    if (import.meta.env.DEV) (window as unknown as { __stage?: Stage }).__stage = instance;
    if (framed) {
      instance.hold(true);
      if (owner) attach(owner);
    } else if (queued) instance.go(queued.pose, queued.duration);
    queued = null;
    for (const entry of watching) entry.stop = instance.watch(entry.points, entry.listener, entry.twist);
  });
  return () => {
    alive = false;
    instance?.dispose();
    instance = null;
    element.remove();
    canvas = null;
  };
}

/* What the stage is asked to show, whichever layout asked. */

function show(pose: Pose, duration?: number) {
  lastPose = pose;
  if (instance) instance.go(pose, duration);
  else queued = { pose, duration };
}

function showProject(slug: string, pose: Omit<Pose, 'shape'>, duration: number, onStart?: () => void) {
  const token = ++projectToken;
  if (!hasLogo(slug)) {
    show({ ...pose, shape: 'grid' }, duration);
    onStart?.();
    return;
  }
  const run = () => {
    if (token !== projectToken) return;
    if (!instance) {
      window.setTimeout(run, 200);
      return;
    }
    void logoCloud(slug, instance.count)
      .then((cloud) => {
        if (token !== projectToken || !instance) return;
        registerCloud(`logo:${slug}`, cloud);
        show({ ...pose, shape: `logo:${slug}` }, duration);
        onStart?.();
      })
      .catch(() => token === projectToken && show({ ...pose, shape: 'grid' }, duration));
  };
  run();
}

function showPicture(name: string, src: string, pose: Omit<Pose, 'shape'>, duration = 1500) {
  const token = ++projectToken;
  const run = () => {
    if (token !== projectToken) return;
    if (!instance) {
      window.setTimeout(run, 200);
      return;
    }
    void pictureCloud(src, instance.count)
      .then((cloud) => {
        if (token !== projectToken || !instance) return;
        registerCloud(`logo:${name}`, cloud);
        show({ ...pose, shape: `logo:${name}` }, duration);
      })
      .catch(() => token === projectToken && show({ ...pose, shape: 'scatter' }, duration));
  };
  run();
}

/**
 * The stage as the pages see it. On phones the full-screen requests (go,
 * goProject, goPicture, page, progress) are only remembered: there the frames
 * decide what the particles show.
 */
export const stage = {
  /** The page's own shape: shown now, and again whenever the visitor is back above its first section. */
  page(pose: Pose | null) {
    pagePose = pose;
    if (pose) this.go(pose);
  },
  go(pose: Pose, duration?: number) {
    lastScreen = () => show(pose);
    if (framed) return;
    show(pose, duration);
  },
  progress(value: number) {
    if (framed) return;
    instance?.progress(value);
  },
  burst() {
    instance?.burst();
  },
  /**
   * Forms a project's logo (loaded on first use). The latest call wins.
   * `onStart` runs when the particles actually begin to move, which can be a
   * moment later the first time a logo is sampled.
   */
  goProject(slug: string, pose: Omit<Pose, 'shape'> = LOGO_POSE, duration = 1500, onStart?: () => void) {
    lastScreen = () => showProject(slug, pose, 1500);
    if (framed) return;
    showProject(slug, pose, duration, onStart);
  },
  /**
   * Samples these projects' logos ahead of time, one at a time in idle
   * moments, so a list that switches logo as it scrolls never waits on one.
   * The returned function stops whatever is still queued.
   */
  preloadProjects(slugs: string[]): () => void {
    let stopped = false;
    const queue = slugs.filter(hasLogo);
    const step = () => {
      if (stopped) return;
      if (!instance) {
        window.setTimeout(step, 200);
        return;
      }
      const slug = queue.shift();
      if (!slug) return;
      void logoCloud(slug, instance.count)
        .catch(() => undefined)
        .then(() => idle(step));
    };
    idle(step);
    return () => {
      stopped = true;
    };
  },
  /**
   * A picture (a transparent PNG) as the shape, once it has been sampled.
   * Until then the particles keep whatever they were doing.
   */
  goPicture(name: string, src: string, pose: Omit<Pose, 'shape'>) {
    lastScreen = () => showPicture(name, src, pose);
    if (framed) return;
    showPicture(name, src, pose);
  },
  setStyle(next: StageStyle) {
    style = next;
    instance?.setStyle(next);
  },
  /** A skin's particle palette over the style, or none. */
  setSkin(next: StageSkin | null) {
    skin = next;
    instance?.setSkin(next);
  },
  /**
   * Hears, every frame drawn, where these points of the current shape are on
   * screen, so page elements can ride on the particles. Works before the stage
   * has loaded (it starts once it has); with no WebGL it never fires. With
   * `twist`, the points turn with the shape's twisting particles.
   */
  watch(points: [number, number, number][], listener: (frame: StageFrame) => void, twist = false): () => void {
    const entry: { points: typeof points; listener: typeof listener; twist: boolean; stop?: () => void } = { points, listener, twist };
    watching.add(entry);
    if (instance) entry.stop = instance.watch(points, listener, twist);
    return () => {
      entry.stop?.();
      watching.delete(entry);
    };
  },
  get pose() {
    return lastPose;
  },
};

function idle(next: () => void) {
  if (typeof window.requestIdleCallback === 'function') window.requestIdleCallback(next, { timeout: 800 });
  else window.setTimeout(next, 60);
}

/* ------------------------------------------------------------ the frames */

/**
 * What a frame shows: a shape from shapes.ts, a project's logo, or a picture
 * (a transparent PNG), with the pose to show it in. The pose's x, y and scale
 * are in the frame: 0, 0 and 1 fill it.
 */
export type FrameShow = Omit<Pose, 'shape'> & ({ shape: ShapeName } | { project: string } | { picture: string; name: string });

interface FrameEntry {
  el: HTMLElement;
  slot: HTMLElement;
  still: HTMLCanvasElement;
  /** The part of the page whose scroll turns the shape (the frame's section). */
  section: HTMLElement;
  show: () => FrameShow;
  /** How much of the frame is on screen, 0..1. */
  ratio: number;
  /** The section's scroll, measured as the full-screen stage measures a section's (from cached positions, no layout reads). */
  trigger: ScrollTrigger;
}

const frames = new Map<Element, FrameEntry>();
let owner: FrameEntry | null = null;
let observer: IntersectionObserver | null = null;

function frameObserver(): IntersectionObserver {
  if (observer) return observer;
  observer = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        const frame = frames.get(entry.target);
        if (frame) frame.ratio = entry.isIntersecting ? entry.intersectionRatio : 0;
      }
      choose();
    },
    { threshold: [0, 0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9, 1] }
  );
  return observer;
}

/** The stage goes to the frame most on screen, once a good part of it shows. */
function choose() {
  if (!framed) return;
  let best: FrameEntry | null = null;
  for (const frame of frames.values()) if (!best || frame.ratio > best.ratio) best = frame;
  if (best && best !== owner && best.ratio >= 0.3) own(best);
  // No frame on screen: nothing to draw.
  instance?.hold(!owner || owner.ratio <= 0);
}

function own(frame: FrameEntry) {
  const previous = owner;
  owner = frame;
  if (!instance || !canvas) return;
  // The frame left behind keeps a still of its shape.
  if (previous && previous !== frame && frames.has(previous.el)) {
    instance.snapshot(previous.still);
    previous.el.classList.remove('is-live');
  }
  attach(frame);
}

function attach(frame: FrameEntry) {
  if (!instance || !canvas) return;
  frame.slot.appendChild(canvas);
  canvas.hidden = false;
  frame.el.classList.add('is-live');
  instance.setFramed(true);
  instance.hold(frame.ratio <= 0);
  apply(frame);
}

function apply(frame: FrameEntry) {
  const target = frame.show();
  if ('project' in target) {
    const { project, ...pose } = target;
    showProject(project, pose, 1500);
  } else if ('picture' in target) {
    const { picture, name, ...pose } = target;
    showPicture(name, picture, pose);
  } else {
    const { shape: name, ...pose } = target;
    projectToken += 1; // a frame's own shape replaces any pending logo
    show({ ...pose, shape: name }, 1700);
  }
  sendProgress();
}

/** Back to the holder, out of sight, when no frame has the stage. */
function park() {
  if (!canvas || !instance) return;
  instance.hold(true);
  canvas.hidden = true;
  if (home && canvas.parentElement !== home) home.appendChild(canvas);
}

function sendProgress() {
  if (framed && owner && instance) instance.progress(owner.trigger.progress);
}

/** Builds a frame's shape ahead of time, in an idle moment, so taking it over never stalls. */
function prepare(frame: FrameEntry) {
  idle(() => {
    if (!instance || !frames.has(frame.el)) return;
    const target = frame.show();
    const n = instance.count;
    if ('shape' in target) {
      shape(target.shape, n);
      animator(target.shape, n);
    } else if ('project' in target && hasLogo(target.project)) void logoCloud(target.project, n).catch(() => undefined);
    else if ('picture' in target) void pictureCloud(target.picture, n).catch(() => undefined);
  });
}

/** A frame joins the page (ui/StageFrame). Returns its leaving. */
export function registerFrame(el: HTMLElement, slot: HTMLElement, still: HTMLCanvasElement, show: () => FrameShow): () => void {
  const section = (el.closest('section') as HTMLElement | null) ?? el.parentElement ?? el;
  const frame = { el, slot, still, section, show, ratio: 0 } as FrameEntry;
  // The section's scroll, as the full-screen scenes measure theirs: from its top at 62% of the screen to its bottom at 38%.
  const trigger = ScrollTrigger.create({
    trigger: section,
    start: 'top 62%',
    end: 'bottom 38%',
    onUpdate: () => {
      if (owner === frame) sendProgress();
    },
  });
  frame.trigger = trigger;
  frames.set(el, frame);
  frameObserver().observe(el);
  prepare(frame);
  return () => {
    trigger.kill();
    observer?.unobserve(el);
    frames.delete(el);
    if (owner === frame) {
      owner = null;
      park();
    }
  };
}

/** A frame's show changed (a different project's logo): shown now if it has the stage. */
export function refreshFrame(el: HTMLElement) {
  const frame = frames.get(el);
  if (frame && frame === owner && instance) apply(frame);
}

/* -------------------------------------------------- the full-screen scenes */

/*
 * Sections overlap near their edges: the next one switches on (its top at 62%)
 * before the last one switches off (its bottom at 38%). So the director keeps
 * every active section in the order they switched on; the newest is in charge.
 * When it switches off, the shape goes back to whichever is still on screen,
 * and only the section in charge reports its scroll progress. Without this a
 * small scroll back and forth near an edge could leave one section's shape
 * stuck over the next, and two sections' progress fought over the same shape.
 */
interface Scene {
  apply: () => void;
  progress: () => number;
  element: HTMLElement;
}
const active: Scene[] = [];
/** Every section with a shape on the current page, active or not. */
const mounted = new Set<Scene>();
/** The page's own shape, for the top of a page above its first section. */
let pagePose: Pose | null = null;

function drop(scene: Scene) {
  const at = active.indexOf(scene);
  if (at >= 0) active.splice(at, 1);
}
function inCharge(scene: Scene) {
  return active[active.length - 1] === scene;
}
function enter(scene: Scene) {
  drop(scene);
  active.push(scene);
  scene.apply();
  stage.progress(scene.progress());
}
/**
 * A section switches off. If another is still on, it takes over. If none is
 * and the visitor scrolled up out of it, into a stretch with no shape of its
 * own, the shape of the section above comes back (or the page's own shape at
 * the top), so a shape never lingers over the part of the page it belongs below.
 */
function leave(scene: Scene, upward: boolean) {
  const was = inCharge(scene);
  drop(scene);
  const next = active[active.length - 1];
  if (was && next) {
    next.apply();
    stage.progress(next.progress());
    return;
  }
  if (!was || !upward) return;
  const top = scene.element.getBoundingClientRect().top;
  let above: Scene | null = null;
  let aboveTop = -Infinity;
  for (const other of mounted) {
    const at = other.element.getBoundingClientRect().top;
    if (other !== scene && at < top && at > aboveTop) {
      above = other;
      aboveTop = at;
    }
  }
  if (above) {
    above.apply();
    stage.progress(1);
  } else if (pagePose) {
    stage.go(pagePose);
  }
}

function useSceneTrigger(
  ref: RefObject<HTMLElement | null>,
  apply: () => void,
  enabled: boolean,
  key: unknown,
  start = 'top 62%'
) {
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element || !enabled) return;
    let trigger: ScrollTrigger | null = null;
    const scene: Scene = { apply, progress: () => trigger?.progress ?? 0, element };
    mounted.add(scene);
    trigger = ScrollTrigger.create({
      trigger: element,
      start,
      end: 'bottom 38%',
      onToggle: (self) => (self.isActive ? enter(scene) : leave(scene, self.direction < 0)),
      onUpdate: (self) => {
        if (inCharge(scene)) stage.progress(self.progress);
      },
    });
    return () => {
      drop(scene);
      mounted.delete(scene);
      trigger?.kill();
    };
    // The pose is a literal per section; it never changes for the same element.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ref, enabled, key]);
}

/**
 * Binds a section to a pose: while the section holds the middle of the screen
 * the particles take that shape, and scrolling through it turns the shape.
 * Wide screens only; on phones the section's StageFrame shows its shape.
 */
export function useScene(ref: RefObject<HTMLElement | null>, pose: Pose | (() => Pose), enabled = true, start?: string) {
  useSceneTrigger(
    ref,
    () => {
      projectToken += 1; // a section's own shape replaces any pending logo
      // A function is measured each time the section takes over, so the shape
      // fits the page as it is laid out now.
      stage.go(typeof pose === 'function' ? pose() : pose);
    },
    enabled,
    null,
    start
  );
}

/** A section that shows a picture (see picture.ts) while it holds the screen. */
export function usePictureScene(
  ref: RefObject<HTMLElement | null>,
  name: string,
  src: string,
  pose: Omit<Pose, 'shape'> | (() => Omit<Pose, 'shape'>)
) {
  useSceneTrigger(ref, () => stage.goPicture(name, src, typeof pose === 'function' ? pose() : pose), true, src);
}

/** A section that shows a project's logo while it holds the screen. */
export function useProjectScene(ref: RefObject<HTMLElement | null>, slug: string) {
  useSceneTrigger(ref, () => stage.goProject(slug), true, slug);
}
