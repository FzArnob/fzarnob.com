import { useEffect, useRef, useState, type FormEvent, type MouseEvent, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { Link } from 'react-router-dom';
import { sendDirectMessage } from '../../lib/api';
import { openAgent } from '../agent/store';
import { featured, loadGamingVideos, usePortfolio } from '../data/portfolio';
import { formatPeriod, grownTotal, isCurrent, newestFirst, numberShown, yearOf, type Growth, type Portfolio } from '../data/types';
import { gsap, lockScroll, reducedMotion, scrollToElement, SplitText } from '../motion/motion';
import { stage, useScene, type FrameShow } from '../stage/director';
import type { Pose } from '../stage/Stage';
import { useTheme } from '../theme';
import { track } from '../track';
import { Icon } from '../ui/Icons';
import { usePage } from '../ui/Layout';
import { picture } from '../media';
import { PhotoViewer } from '../ui/PhotoViewer';
import { StageFrame } from '../ui/StageFrame';
import type { GamingVideo } from '../../types/gaming';
import { useResumeDownload } from '../resume/useResume';

/* --------------------------------------------------------------- poses */

const HERO: Pose = { shape: 'logo', x: 3.05, y: 0.15, scale: 0.8, rotY: -0.3, spin: 0, scrollTurn: 0.9, flow: 'out' };
const THESIS: Pose = { shape: 'chip', x: 2.9, scale: 0.95, rotX: -0.55, rotY: -0.35, spin: 0.08, scrollTurn: 1.2, flow: 'out' };
// Full-width sections get their shape as a faint backdrop, never over the words.
/*
 * One climb, from the numbers to the end of What I do: someone walking up a
 * staircase that keeps coming. It moves only with the scroll (three steps a
 * screen, counted from the top of the page), so the walk carries on unbroken
 * from section to section; each section only places it and sets how far the
 * climber has evolved (they brighten as the story goes on).
 */
const CLIMB = { shape: 'ascent', rotY: -0.08, spin: 0, flow: 'up' } as const;
const STEPS_PER_SCREEN = 3;
// The numbers: the climb begins, faint behind the counts.
const NUMBERS: Pose = { ...CLIMB, x: 0.9, y: -0.2, scale: 0.85, dim: 0.2, animate: { perScreen: STEPS_PER_SCREEN, evolve: 0.15 } };
// What colleagues say: still faint, behind the cards.
const RECS: Pose = { ...CLIMB, x: 0.9, y: -0.2, scale: 0.85, dim: 0.12, animate: { perScreen: STEPS_PER_SCREEN, evolve: 0.35 } };
// Where I've worked: it moves right, beside the timeline, and comes up to full brightness.
const CAREER: Pose = { ...CLIMB, x: 2.75, y: -0.05, scale: 0.92, dim: 0.75, animate: { perScreen: STEPS_PER_SCREEN, evolve: 0.75 } };
// What I do: the top of the climb, behind the text again.
const FOCUS: Pose = { ...CLIMB, x: 0.9, y: -0.2, scale: 0.85, dim: 0.34, animate: { perScreen: STEPS_PER_SCREEN, evolve: 1 } };
// Selected work: agents at work. Each hangs on a long thin thread and, as you
// scroll through the list, falls and spirals round the axis, paying out thread
// behind it (what's drawn above stays put). The page labels the heads (WorkAgents).
const WORK: Pose = {
  shape: 'agents',
  x: 2.45,
  y: 0.15,
  scale: 0.95,
  spin: 0,
  dim: 0.7,
  flow: 'down',
  animate: { perSection: 1, evolve: 1 },
};
// The loop holds the screen for two screens of scroll. First a line says what's coming,
// word by word (LoopRing), while the ring starts gathering behind it; the line leaves, the ring
// closes from Plan round to Fix, then rolls a three-quarter turn so each step takes the top in
// order, and holds on Fix.
// Ranges are fractions of the section's scroll (its sticky stretch is ~0.2-0.8).
const LOOP: Pose = {
  shape: 'ring',
  x: 0,
  scale: 1,
  spin: 0,
  flow: 'sweep',
  assemble: [0.2, 0.47],
  scrollSpin: { turn: -Math.PI * 1.5, range: [0.52, 0.78] },
};
const BEYOND: Pose = { shape: 'gamepad', x: 3, y: 0.9, scale: 0.6, rotX: -0.35, rotY: -0.4, spin: 0, scrollTurn: 0.8, dim: 0.7, flow: 'left' };
const BEYOND_HALO: Pose = { shape: 'halo', x: 0, scale: 1, spin: 0, dim: 0.45, flow: 'out' };
const ASK: Pose = { shape: 'chat', x: -2.7, scale: 0.85, rotY: 0.35, spin: 0, scrollTurn: 0.6, flow: 'out' };
const CONTACT: Pose = { shape: 'plane', x: 3, y: 1.2, scale: 0.7, rotY: -0.25, spin: 0, scrollTurn: 0.5, dim: 0.6, flow: 'right' };

/*
 * On a phone each part has its shape in a frame of its own (ui/StageFrame),
 * centred and at full brightness. Scale 1 fills the frame.
 */
const FRAMES = {
  hero: { shape: 'logo', rotY: -0.3, spin: 0, scrollTurn: 0.9, flow: 'out' },
  thesis: { shape: 'chip', rotX: -0.55, rotY: -0.35, spin: 0.08, scrollTurn: 1.2, flow: 'out', scale: 1.15 },
  career: { ...CLIMB, y: -0.45, scale: 0.86, animate: { perScreen: STEPS_PER_SCREEN, evolve: 0.75 } },
  focus: { ...CLIMB, y: -0.45, scale: 0.86, animate: { perScreen: STEPS_PER_SCREEN, evolve: 1 } },
  work: { shape: 'agents', spin: 0, flow: 'down', scale: 0.95, animate: { perSection: 1, evolve: 1 } },
  // Gathers with the scroll and rolls as on wide screens, so the words land with it.
  loop: { shape: 'ring', spin: 0, flow: 'sweep', scale: 0.92, assemble: LOOP.assemble, scrollSpin: LOOP.scrollSpin },
  beyond: { shape: 'gamepad', rotX: -0.35, rotY: -0.4, spin: 0, scrollTurn: 0.8, flow: 'left' },
  ask: { shape: 'chat', rotY: 0.35, spin: 0, scrollTurn: 0.6, flow: 'out', scale: 1.1 },
  contact: { shape: 'plane', rotY: -0.25, spin: 0, scrollTurn: 0.5, flow: 'right' },
} satisfies Record<string, FrameShow>;

/* --------------------------------------------------------------- pieces */

const GLYPHS = '01<>/{}#*+=';

const decoding = new WeakMap<HTMLElement, number>();
/**
 * Writes `text` into `el` by decoding it out of glyph noise, left to right: the
 * hero roles' effect, quicker, for longer lines. A new call cancels one already
 * running in the same element, so fast scrolling never garbles it.
 */
function decodeInto(el: HTMLElement, text: string, charsPerFrame = 1.6) {
  cancelAnimationFrame(decoding.get(el) ?? 0);
  if (reducedMotion) {
    el.textContent = text;
    return;
  }
  let frame = 0;
  const run = () => {
    const done = Math.floor(frame * charsPerFrame);
    el.textContent = text
      .split('')
      .map((c, i) => (i < done || c === ' ' ? c : GLYPHS[(i * 7 + frame) % GLYPHS.length]))
      .join('');
    frame += 1;
    if (done < text.length) decoding.set(el, requestAnimationFrame(run));
  };
  decoding.set(el, requestAnimationFrame(run));
}

/** Cycles the roles, each one decoding out of noise; it waits while scrolled out of sight. */
function Roles({ roles, start }: { roles: string[]; start: boolean }) {
  const [text, setText] = useState(roles[0] ?? '');
  const box = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (!start || reducedMotion || roles.length < 2 || !box.current) return;
    let index = 0;
    let frame = 0;
    let timer = 0;
    let raf = 0;
    let seen = true;
    let waiting = false;
    const next = () => {
      if (seen) raf = requestAnimationFrame(run);
      else waiting = true;
    };
    const run = () => {
      const target = roles[index];
      const done = Math.floor(frame / 2);
      setText(target.split('').map((c, i) => (i < done || c === ' ' ? c : GLYPHS[(i * 7 + frame) % GLYPHS.length])).join(''));
      frame += 1;
      if (done < target.length) raf = requestAnimationFrame(run);
      else
        timer = window.setTimeout(() => {
          index = (index + 1) % roles.length;
          frame = 0;
          next();
        }, 2400);
    };
    const observer = new IntersectionObserver(([entry]) => {
      seen = entry.isIntersecting;
      if (seen && waiting) {
        waiting = false;
        next();
      }
    });
    observer.observe(box.current);
    timer = window.setTimeout(next, 1800);
    return () => {
      observer.disconnect();
      window.clearTimeout(timer);
      cancelAnimationFrame(raf);
    };
  }, [start, roles]);
  return (
    <span ref={box} className="roles" aria-label={roles.join(', ')}>
      <span aria-hidden="true">{text}</span>
    </span>
  );
}

/** Buttons that lean toward the pointer. */
function magnetic(event: MouseEvent<HTMLElement>) {
  if (reducedMotion) return;
  const el = event.currentTarget;
  const box = el.getBoundingClientRect();
  const x = event.clientX - box.left - box.width / 2;
  const y = event.clientY - box.top - box.height / 2;
  el.style.transform = `translate(${x * 0.22}px, ${y * 0.3}px)`;
}
function unmagnet(event: MouseEvent<HTMLElement>) {
  event.currentTarget.style.transform = '';
}

/** Splits the thesis into words, marking the highlighted phrases. */
function ThesisWords({ text, highlights }: { text: string; highlights: string[] }) {
  const parts: { word: string; hl: boolean }[] = [];
  let rest = text;
  while (rest.length) {
    const hit = highlights
      .map((phrase) => ({ phrase, at: rest.indexOf(phrase) }))
      .filter((item) => item.at >= 0)
      .sort((a, b) => a.at - b.at)[0];
    const plain = hit ? rest.slice(0, hit.at) : rest;
    plain.split(/\s+/).filter(Boolean).forEach((word) => parts.push({ word, hl: false }));
    if (!hit) break;
    hit.phrase.split(/\s+/).forEach((word) => parts.push({ word, hl: true }));
    rest = rest.slice(hit.at + hit.phrase.length);
  }
  return (
    <p className="thesis-text" data-scrub>
      {parts.map((part, index) => {
        const next = parts[index + 1]?.word ?? '';
        const gap = next && !/^[,.;:!?)]/.test(next) ? ' ' : '';
        return (
          <span key={index} className={`w${part.hl ? ' hl' : ''}`}>
            {part.word}
            {gap}
          </span>
        );
      })}
    </p>
  );
}

const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);
const easeOut = (t: number) => 1 - (1 - t) ** 3;
/** The ring's radius in shapes.ts, and how far outside it the words sit. */
const RING_R = 2.0;
const WORD_OUT = 1.3;
/** The line before the ring, unless the data has its own. */
const LOOP_INTRO = 'Let me show you how Living Software works...';
/** Parts of the section's scroll (0..1, as the stage measures it) where the line comes in, word by word, and goes. */
const INTRO_IN: [number, number] = [0.06, 0.24];
const INTRO_OUT: [number, number] = [0.33, 0.39];
/** The section's scroll as the stage measures it: from its top at 62% of the screen to its bottom at 38%. */
const sectionProgress = (rect: DOMRect, vh: number) => (vh * 0.62 - rect.top) / (rect.height + vh * 0.24);
const smooth = (t: number) => t * t * (3 - 2 * t);

/**
 * Splits words (their widths) into the fewest lines, two at least, that fit
 * `room`, choosing the breaks that keep the longest line shortest.
 */
function balanceLines(widths: number[], gap: number, room: number): number[][] {
  const n = widths.length;
  const span = (a: number, b: number) => widths.slice(a, b).reduce((sum, w) => sum + w, 0) + gap * (b - a - 1);
  for (let count = Math.min(2, n); count <= n; count += 1) {
    let best: number[][] | null = null;
    let bestWidth = Infinity;
    const walk = (from: number, left: number, acc: number[][], widest: number) => {
      if (left === 1) {
        const w = span(from, n);
        if (w > room) return;
        const top = Math.max(widest, w);
        if (top < bestWidth) {
          bestWidth = top;
          best = [...acc, Array.from({ length: n - from }, (_, k) => from + k)];
        }
        return;
      }
      for (let to = from + 1; to <= n - left + 1; to += 1) {
        const w = span(from, to);
        if (w > room) break;
        walk(to, left - 1, [...acc, Array.from({ length: to - from }, (_, k) => from + k)], Math.max(widest, w));
      }
    };
    walk(0, count, [], 0);
    if (best) return best;
  }
  return widths.map((_, i) => [i]);
}

/**
 * Plan, Make, Look, Fix on the particle ring. The words aren't laid out by CSS
 * once the stage is running: every frame the stage says where the ring's four
 * knots are on screen, and each word rides on its knot. So they fly in from
 * around the screen as the ring gathers, roll with it as it turns, and leave
 * with it. Without WebGL, or with reduced motion, they sit in a plain cross.
 */
function LoopRing({ loop, sectionRef }: { loop: Portfolio['loop']; sectionRef: RefObject<HTMLElement | null> }) {
  const view = useRef<HTMLDivElement>(null);
  const core = useRef<HTMLDivElement>(null);
  const line = useRef<HTMLParagraphElement>(null);
  const words = useRef<(HTMLSpanElement | null)[]>([]);
  const steps = useRef<(HTMLSpanElement | null)[]>([]);
  const intro = useRef<HTMLParagraphElement>(null);
  const introWords = useRef<(HTMLSpanElement | null)[]>([]);
  const sentence = (loop.intro || LOOP_INTRO).split(/\s+/).filter(Boolean);

  useEffect(() => {
    const section = sectionRef.current;
    if (reducedMotion || !section) return;
    const points: [number, number, number][] = [[0, 0, 0]];
    for (let i = 0; i < 4; i += 1) {
      const a = (i * Math.PI) / 2 + Math.PI / 2; // as the knots in shapes.ts: top, left, bottom, right
      points.push([Math.cos(a) * RING_R * WORD_OUT, Math.sin(a) * RING_R * WORD_OUT, 0]);
    }

    let stop: (() => void) | null = null;
    let shown = 0;
    // The step whose words are in the centre: whichever node is at the top.
    let active = -1;
    const mark = (index: number) => steps.current.forEach((el, i) => el?.classList.toggle('is-on', i === index));

    // The intro's word widths and its lines, worked out once per screen width.
    let measuredAt = -1;
    let widths: number[] = [];
    let gap = 0;
    let lineHeight = 0;
    let lines: number[][] = [];
    // Half of each step word's width: measured with the rest, never between the frame's writes.
    let halves: number[] = [];
    const measure = (vw: number) => {
      if (measuredAt === vw) return;
      measuredAt = vw;
      widths = introWords.current.map((el) => el?.offsetWidth ?? 0);
      halves = words.current.map((el) => (el?.offsetWidth ?? 0) / 2 + 10);
      const size = parseFloat(getComputedStyle(intro.current ?? document.body).fontSize);
      gap = size * 0.28;
      lineHeight = size * 1.22;
      // At least two lines, as even as the words allow, none wider than the screen.
      const room = vw * 0.88;
      lines = balanceLines(widths, gap, room);
    };

    /**
     * The line before the ring. Each word comes in at the right end of its line
     * as you scroll, and the line stays centred, so the words already there
     * slide left to make room. Then they leave, first word first, drifting left.
     */
    const drawIntro = (p: number, vw: number) => {
      if (!intro.current) return;
      measure(vw);
      const n = widths.length;
      const told = clamp01((p - INTRO_IN[0]) / (INTRO_IN[1] - INTRO_IN[0])) * n;
      const gone = clamp01((p - INTRO_OUT[0]) / (INTRO_OUT[1] - INTRO_OUT[0]));
      const ks = widths.map((_, i) => smooth(clamp01(told - i)));
      lines.forEach((line, row) => {
        const y = (row - (lines.length - 1) / 2) * lineHeight;
        const total = line.reduce((sum, i, j) => sum + (widths[i] + (j < line.length - 1 ? gap : 0)) * ks[i], 0);
        let x = -total / 2;
        line.forEach((i) => {
          const el = introWords.current[i];
          if (!el) return;
          const k = ks[i];
          const out = smooth(clamp01(gone * 1.7 - (i / Math.max(1, n - 1)) * 0.7));
          const shift = (1 - k) * 28 - out * 70;
          el.style.transform = `translate(${x + shift}px, calc(-50% + ${y.toFixed(1)}px)) translateY(${((1 - k) * 0.35).toFixed(3)}em)`;
          el.style.opacity = String(k * (1 - out));
          const blur = (1 - k) * 8 + out * 8;
          el.style.filter = blur > 0.2 ? `blur(${blur.toFixed(1)}px)` : '';
          x += (widths[i] + gap) * k;
        });
      });
    };

    const start = () => {
      if (stop) return;
      stop = stage.watch(points, (frame) => {
        const box = view.current;
        if (!box) return;
        if (!box.classList.contains('is-live')) {
          box.classList.add('is-live');
          // Live, the centre speaks for the step at the top: Plan, until the ring turns.
          if (line.current) line.current.textContent = loop.steps[0]?.text ?? loop.line;
          active = 0;
          mark(0);
        }
        const rect = box.getBoundingClientRect();
        const vh = window.innerHeight;
        const vw = window.innerWidth;
        drawIntro(sectionProgress(section.getBoundingClientRect(), vh), vw);
        // Gathered as far as the particles are; fades as the section lets go of the screen.
        const target = frame.shape === 'ring' ? frame.form : 0;
        shown += (target - shown) * 0.18;
        const hold = clamp01((rect.bottom - vh * 0.45) / (vh * 0.55));

        const [centre, ...knots] = frame.points;
        let top = 0;
        knots.forEach((p, i) => {
          if (p.y < knots[top].y) top = i;
        });
        knots.forEach((p, i) => {
          const el = words.current[i];
          if (!el) return;
          // Each word lands as the stroke reaches its knot (Plan first, Fix last),
          // flying in from far out and swinging round as it comes. They wait
          // for the intro line to leave the middle first.
          const e = easeOut(clamp01((shown - 0.66 - i * 0.06) / 0.16));
          const swing = (1 - e) * 1.5;
          const reach = 1 + (1 - e) * 1.9;
          const dx = p.x - centre.x;
          const dy = p.y - centre.y;
          let x = centre.x + (dx * Math.cos(swing) - dy * Math.sin(swing)) * reach;
          const y = centre.y + (dx * Math.sin(swing) + dy * Math.cos(swing)) * reach;
          // On a narrow screen a landed word is kept inside the edges.
          const half = halves[i] ?? 10;
          x += (Math.min(vw - half, Math.max(half, x)) - x) * e;
          el.style.transform = `translate(${x - rect.left}px, ${y - rect.top}px) translate(-50%, -50%) scale(${0.7 + 0.3 * e})`;
          el.style.opacity = String(e * hold);
          el.style.filter = e < 0.98 ? `blur(${((1 - e) * 6).toFixed(1)}px)` : '';
          el.classList.toggle('is-on', shown > 0.97 && i === top);
        });

        // As the ring turns, the centre decodes into the step that has reached the top.
        if (shown > 0.97 && top !== active && line.current && loop.steps[top]) {
          active = top;
          mark(top);
          decodeInto(line.current, loop.steps[top].text);
        }

        const c = core.current;
        if (c) {
          const ce = clamp01((shown - 0.72) / 0.28);
          c.style.transform = `translate(${centre.x - rect.left}px, ${centre.y - rect.top}px) translate(-50%, -50%) scale(${0.94 + 0.06 * ce})`;
          c.style.opacity = String(ce * hold);
        }
      });
    };
    const halt = () => {
      stop?.();
      stop = null;
      shown = 0;
    };

    // Only while the section is near the screen: no work per frame anywhere else.
    const seen = new IntersectionObserver(([entry]) => (entry.isIntersecting ? start() : halt()), { rootMargin: '25% 0px' });
    seen.observe(section);
    return () => {
      seen.disconnect();
      halt();
      view.current?.classList.remove('is-live');
      mark(-1);
    };
  }, [loop, sectionRef]);

  return (
    <div className="loop-pin">
      <div ref={view} className="loop-view">
        <StageFrame show={FRAMES.loop} />
        <p ref={intro} className="loop-intro" aria-label={sentence.join(' ')}>
          {sentence.map((word, index) => (
            <span
              key={index}
              ref={(el) => void (introWords.current[index] = el)}
              className={`loop-intro-w${/living/i.test(word) ? ' hl' : index < 2 ? ' lead' : ''}`}
              aria-hidden="true"
            >
              {word}{' '}
            </span>
          ))}
        </p>
        {loop.steps.map((step, index) => (
          <span key={step.id} ref={(el) => void (words.current[index] = el)} className={`loop-word k${index}`}>
            {step.title}
          </span>
        ))}
        <div ref={core} className="loop-core">
          <p className="kicker loop-steps">
            {loop.steps.map((step, index) => (
              <span key={step.id} ref={(el) => void (steps.current[index] = el)}>
                {step.title}
              </span>
            ))}
          </p>
          {/* Without the stage, the loop's own line; live, the step at the top of the ring. */}
          <p ref={line} className="loop-line">
            {loop.line}
          </p>
        </div>
      </div>
    </div>
  );
}

/** The exact running total under a growing number, ticking up as the day goes on. */
function LiveTotal({ growth }: { growth: Growth }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 3000);
    return () => window.clearInterval(timer);
  }, []);
  return (
    <small className="number-live">
      <i aria-hidden="true" />
      {grownTotal(growth, now).toLocaleString('en')} and counting
    </small>
  );
}

/**
 * Names on the agents falling and spiralling behind Selected work. Each label
 * rides on its agent's glowing head: the moving shape reports every frame where
 * the heads are and how near the viewer each one is. Labels at the back fade,
 * so the depth reads and the rows underneath stay clear. On a phone they ride
 * on the agents in the section's frame.
 */
function WorkAgents({ agents, sectionRef }: { agents: string[]; sectionRef: RefObject<HTMLElement | null> }) {
  const box = useRef<HTMLDivElement>(null);
  const tags = useRef<(HTMLSpanElement | null)[]>([]);

  useEffect(() => {
    const section = sectionRef.current;
    if (!section || !agents.length) return;
    let stop: (() => void) | null = null;
    let shown = 0;
    const start = () => {
      if (stop) return;
      stop = stage.watch([], (frame) => {
        const el = box.current;
        if (!el) return;
        const on = frame.shape === 'agents' && frame.markers.length > 0;
        shown += ((on ? 1 : 0) - shown) * 0.08;
        el.style.opacity = shown.toFixed(3);
        frame.markers.forEach((p, i) => {
          const tag = tags.current[i];
          if (!tag) return;
          const front = clamp01((p.z + 0.58) / 1.16); // 0 at the back, 1 at the front
          // Whole pixels and no scaling, so the text stays sharp; clear of the glow.
          tag.style.transform = `translate3d(${Math.round(p.x + 24)}px, ${Math.round(p.y - 9)}px, 0)`;
          // At the back a name dims a little, never so far it can't be read.
          tag.style.opacity = (0.68 + 0.32 * front).toFixed(2);
          tag.style.zIndex = front > 0.5 ? '2' : '1';
        });
      });
    };
    const halt = () => {
      stop?.();
      stop = null;
      shown = 0;
      if (box.current) box.current.style.opacity = '0';
    };
    const seen = new IntersectionObserver(([entry]) => (entry.isIntersecting ? start() : halt()), { rootMargin: '20% 0px' });
    seen.observe(section);
    return () => {
      seen.disconnect();
      halt();
    };
  }, [agents.length, sectionRef]);

  return createPortal(
    <div ref={box} className="agent-tags" aria-hidden="true">
      {agents.map((name, index) => (
        <span key={name} ref={(el) => void (tags.current[index] = el)} className={`agent-tag a${index}`}>
          {name}
        </span>
      ))}
    </div>,
    document.body
  );
}

function ContactForm({ email }: { email: string }) {
  const [state, setState] = useState<'idle' | 'sending' | 'sent' | 'failed'>('idle');
  const [error, setError] = useState('');
  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const name = String(form.get('name') ?? '').trim();
    const from = String(form.get('email') ?? '').trim();
    const message = String(form.get('message') ?? '').trim();
    // A field people never see: only a bot fills it in (the server thanks it and drops the message).
    const website = String(form.get('website') ?? '');
    if (!name || !/^\S+@\S+\.\S+$/.test(from) || message.length < 5) {
      setState('failed');
      setError('Please add your name, a valid email and a short message.');
      return;
    }
    setState('sending');
    try {
      await sendDirectMessage({ name, email: from, subject: `Portfolio: ${name}`, message, website });
      setState('sent');
      stage.burst();
      track('CONTACT_FORM', 'SUBMIT', 'SENT');
    } catch (err) {
      setState('failed');
      setError(`It didn't go through${err instanceof Error && err.message ? ` (${err.message})` : ''}. Email me at ${email} instead.`);
      track('CONTACT_FORM', 'SUBMIT', 'FAILED');
    }
  };
  if (state === 'sent') {
    return (
      <div className="form-done" role="status">
        <Icon name="check" size={28} />
        <p>Thanks, it's on its way. I'll reply soon.</p>
      </div>
    );
  }
  return (
    <form className="form" onSubmit={submit} noValidate data-reveal="stagger">
      <label>
        <span>Name</span>
        <input name="name" autoComplete="name" required />
      </label>
      <label>
        <span>Email</span>
        <input name="email" type="email" autoComplete="email" required />
      </label>
      <label className="form-wide">
        <span>What do you want to build?</span>
        {/* No browser writing suggestions here either (see the chat box). */}
        <textarea name="message" rows={4} required {...({ writingsuggestions: 'false' } as Record<string, string>)} />
      </label>
      <div aria-hidden="true" style={{ position: 'absolute', left: '-10000px', width: 1, height: 1, overflow: 'hidden' }}>
        <label>
          Website <input name="website" tabIndex={-1} autoComplete="off" defaultValue="" />
        </label>
      </div>
      <div className="form-foot">
        {state === 'failed' && <p className="form-error">{error}</p>}
        <button type="submit" className="btn btn-solid" disabled={state === 'sending'} onMouseMove={magnetic} onMouseLeave={unmagnet}>
          {state === 'sending' ? 'Sending…' : 'Send it'} <Icon name="arrow" size={16} />
        </button>
      </div>
    </form>
  );
}

/* ------------------------------------------------------- recommendations */

type Recommendation = Portfolio['testimonials'][number];

/** How many recommendations Home shows; the admin marks which (featured). The rest are on LinkedIn. */
const SHOWN_RECS = 8;

/** The ones marked to show, in their order; with none marked, the newest. */
function shownRecs(all: Recommendation[]): Recommendation[] {
  const chosen = all.filter((item) => item.featured);
  return (chosen.length ? chosen : all).slice(0, SHOWN_RECS);
}

/** "Md. Aktaruzzaman Rakib" → "AR": the first and last words that are names, not titles. */
function initials(name: string): string {
  const words = name.split(/[\s.]+/).filter((word) => /^\p{L}{2,}/u.test(word) && !/^(md|mohammad|muhammad)$/i.test(word));
  const picked = words.length > 1 ? [words[0], words[words.length - 1]] : words;
  return picked.map((word) => word.charAt(0).toUpperCase()).join('') || name.charAt(0).toUpperCase();
}

const paragraphs = (text: string) => text.split(/\n\s*\n/).map((part) => part.trim()).filter(Boolean);

/** LinkedIn's mark, in its own blue. */
function LinkedInMark({ size = 18 }: { size?: number }) {
  return (
    <svg className="rec-li" viewBox="0 0 24 24" width={size} height={size} aria-hidden="true">
      <rect width="24" height="24" rx="4" fill="#0a66c2" />
      <path
        fill="#fff"
        d="M7.1 9.3H4.6V19h2.5V9.3zM5.9 5a1.45 1.45 0 1 0 0 2.9 1.45 1.45 0 0 0 0-2.9zM19.4 13.4c0-2.6-.6-4.3-3.5-4.3-1.4 0-2.3.7-2.7 1.4V9.3h-2.4V19h2.5v-4.8c0-1.3.2-2.5 1.8-2.5s1.6 1.5 1.6 2.6V19h2.5l.2-5.6z"
      />
    </svg>
  );
}

/**
 * Who wrote it, as LinkedIn shows them: their picture, name, headline and how
 * we worked together. It opens the recommendations they have given, on LinkedIn.
 */
function RecAuthor({ item, mark = false }: { item: Recommendation; mark?: boolean }) {
  const inner = (
    <>
      <span className="rec-avatar" aria-hidden="true">
        {item.photo ? <img src={picture(item.photo).src} alt="" width={48} height={48} loading="lazy" decoding="async" draggable={false} /> : initials(item.name)}
      </span>
      <span className="rec-who">
        {mark ? (
          <span className="rec-name">
            <b>{item.name}</b>
            <LinkedInMark size={16} />
          </span>
        ) : (
          <b>{item.name}</b>
        )}
        <small>{item.role}</small>
        {item.relation && <small className="rec-rel">{item.relation}</small>}
      </span>
    </>
  );
  if (!item.url) return <div className="rec-author">{inner}</div>;
  return (
    <a
      className="rec-author"
      href={item.url}
      target="_blank"
      rel="noreferrer"
      draggable={false}
      title={`${item.name} on LinkedIn: the recommendations they have given`}
      onClick={(event) => {
        event.stopPropagation();
        track('SOCIAL', 'CLICK', `REC_PROFILE:${item.name}`);
      }}
    >
      {inner}
    </a>
  );
}

/** One recommendation in full, over the page: the arrows move between them, Esc closes. */
function RecommendationDialog({ items, index, onIndex, onClose }: { items: Recommendation[]; index: number; onIndex: (index: number) => void; onClose: () => void }) {
  const close = useRef<HTMLButtonElement>(null);
  const item = items[index];
  useEffect(() => {
    lockScroll(true);
    const before = document.activeElement as HTMLElement | null;
    close.current?.focus({ preventScroll: true });
    return () => {
      lockScroll(false);
      before?.focus({ preventScroll: true });
    };
  }, []);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
      else if (event.key === 'ArrowRight') onIndex((index + 1) % items.length);
      else if (event.key === 'ArrowLeft') onIndex((index - 1 + items.length) % items.length);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [index, items.length, onClose, onIndex]);
  return createPortal(
    <div className="rec-dialog" data-lenis-prevent role="dialog" aria-modal="true" aria-label={`Recommendation from ${item.name}`} onClick={(event) => event.target === event.currentTarget && onClose()}>
      <article className="rec-dialog-card">
        <header>
          <RecAuthor item={item} mark />
          <button ref={close} type="button" className="rec-close" onClick={onClose} aria-label="Close">
            <Icon name="close" size={20} />
          </button>
        </header>
        <blockquote className="rec-dialog-text" tabIndex={-1}>
          {paragraphs(item.quote).map((part, i) => (
            <p key={i}>{part}</p>
          ))}
        </blockquote>
      </article>
    </div>,
    document.body,
  );
}

/**
 * Previous or next, at an edge of the screen: a frosted dial with a chevron
 * (a gradient ring lights on hover) and who comes up: their picture and first
 * name. Gone at the ends of the row.
 */
function EdgeControl({ direction, target, hint = false, onClick }: { direction: 1 | -1; target?: Recommendation; hint?: boolean; onClick: () => void }) {
  const word = direction > 0 ? 'Next' : 'Previous';
  const first = target?.name.replace(/^(md\.?|mohammad|muhammad)\s+/i, '').split(/\s+/)[0] ?? '';
  return (
    <button
      type="button"
      className={`recs-edge ${direction > 0 ? 'is-next' : 'is-prev'}${hint && target ? ' is-hint' : ''}`}
      onClick={onClick}
      disabled={!target}
      aria-label={target ? `${word}: ${target.name}` : word}
    >
      <span className="recs-edge-dial" aria-hidden="true">
        <svg viewBox="0 0 24 24" width="22" height="22">
          <path d={direction > 0 ? 'M9.5 5.5 16 12l-6.5 6.5' : 'M14.5 5.5 8 12l6.5 6.5'} fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </span>
      {target && (
        <span className="recs-edge-who" aria-hidden="true">
          {target.photo ? <img src={picture(target.photo).src} alt="" width={22} height={22} draggable={false} /> : <i>{initials(target.name)}</i>}
          {first}
        </span>
      )}
    </button>
  );
}

/**
 * What colleagues say: the chosen recommendations as a carousel. The card in
 * front sits on the left, in line with the heading, lit and full size; the
 * ones after it step back a little, continuously, as the row moves. It moves every way a visitor might try:
 * a finger swipes it (native scrolling), a mouse drags and flings it (it
 * glides on and settles on the nearest card), a click on a side card brings
 * it to the middle, and the arrows, the dots and the arrow keys step through.
 * A long recommendation is cut short on its card and opens in full; the
 * button under the row leads to all of them on LinkedIn.
 */
function Recommendations({ all, url }: { all: Recommendation[]; url: string }) {
  const items = shownRecs(all);
  const row = useRef<HTMLDivElement>(null);
  const [active, setActive] = useState(0);
  const [open, setOpen] = useState<number | null>(null);
  // Until the visitor moves the row, the Next control nudges, a few times.
  const moved = active > 0;
  const activeRef = useRef(0);
  const dragged = useRef(false);

  /** Where the active card sits: the row's left padding, in line with the page's text. */
  const edge = (element: HTMLElement) => parseFloat(getComputedStyle(element).paddingLeft) || 0;

  /** Brings card `index` to the front: the left, in line with the heading. */
  const center = (index: number, smooth = !reducedMotion) => {
    const element = row.current;
    const card = element?.children[index] as HTMLElement | undefined;
    if (!element || !card) return;
    element.scrollTo({ left: card.offsetLeft - edge(element), behavior: smooth ? 'smooth' : 'auto' });
  };

  // Each card's distance from the front (--k, 0 in front, 1 a card or more
  // away) drives its size and light; worked out once a frame while the row moves.
  useEffect(() => {
    const element = row.current;
    if (!element) return;
    let frame = 0;
    const update = () => {
      frame = 0;
      const front = element.scrollLeft + edge(element);
      let best = 0;
      let bestDistance = Infinity;
      Array.from(element.children).forEach((child, index) => {
        const card = child as HTMLElement;
        const distance = (card.offsetLeft - front) / (card.offsetWidth || 1);
        card.style.setProperty('--k', Math.min(Math.abs(distance), 1).toFixed(3));
        if (Math.abs(distance) < bestDistance) {
          bestDistance = Math.abs(distance);
          best = index;
        }
      });
      if (best !== activeRef.current) {
        activeRef.current = best;
        setActive(best);
      }
    };
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(update);
    };
    update();
    element.addEventListener('scroll', schedule, { passive: true });
    window.addEventListener('resize', schedule, { passive: true });
    return () => {
      cancelAnimationFrame(frame);
      element.removeEventListener('scroll', schedule);
      window.removeEventListener('resize', schedule);
    };
  }, [items.length]);

  // A mouse drags the row and flings it: it carries on with the hand's speed
  // and settles on the nearest card. A drag is not a click on what it started over.
  useEffect(() => {
    const element = row.current;
    if (!element) return;
    let drag: { id: number; x: number; left: number; lastX: number; lastT: number; speed: number } | null = null;
    const down = (event: PointerEvent) => {
      if (event.pointerType !== 'mouse' || event.button !== 0) return;
      drag = { id: event.pointerId, x: event.clientX, left: element.scrollLeft, lastX: event.clientX, lastT: performance.now(), speed: 0 };
      dragged.current = false;
    };
    const move = (event: PointerEvent) => {
      if (!drag || event.pointerId !== drag.id) return;
      const dx = event.clientX - drag.x;
      if (!dragged.current && Math.abs(dx) < 5) return;
      if (!dragged.current) {
        dragged.current = true;
        element.setPointerCapture(event.pointerId);
        element.classList.add('is-dragging');
      }
      const now = performance.now();
      const dt = Math.max(1, now - drag.lastT);
      drag.speed = 0.8 * ((drag.lastX - event.clientX) / dt) + 0.2 * drag.speed;
      drag.lastX = event.clientX;
      drag.lastT = now;
      element.scrollLeft = drag.left - dx;
    };
    const up = (event: PointerEvent) => {
      if (!drag || event.pointerId !== drag.id) return;
      const fling = drag.speed;
      drag = null;
      if (!dragged.current) return;
      element.classList.remove('is-dragging');
      if (element.hasPointerCapture(event.pointerId)) element.releasePointerCapture(event.pointerId);
      // Where the fling would carry it, then the card nearest that.
      const card = element.children[0] as HTMLElement | undefined;
      const step = card ? card.offsetWidth + parseFloat(getComputedStyle(element).columnGap || '0') : 1;
      const ahead = Math.round((fling * 260) / step);
      const target = Math.max(0, Math.min(items.length - 1, activeRef.current + Math.max(-2, Math.min(2, ahead))));
      center(target);
      track('CTA', 'CLICK', 'RECS_DRAG');
    };
    const stopClick = (event: Event) => {
      if (!dragged.current) return;
      event.preventDefault();
      event.stopPropagation();
      dragged.current = false;
    };
    element.addEventListener('pointerdown', down);
    element.addEventListener('pointermove', move);
    element.addEventListener('pointerup', up);
    element.addEventListener('pointercancel', up);
    element.addEventListener('click', stopClick, true);
    return () => {
      element.removeEventListener('pointerdown', down);
      element.removeEventListener('pointermove', move);
      element.removeEventListener('pointerup', up);
      element.removeEventListener('pointercancel', up);
      element.removeEventListener('click', stopClick, true);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [items.length]);

  const step = (by: number, how: string) => {
    center(Math.max(0, Math.min(items.length - 1, activeRef.current + by)));
    track('CTA', 'CLICK', `RECS_${by > 0 ? 'NEXT' : 'PREV'}_${how}`);
  };

  return (
    <div className="recs" data-reveal>
      {/* Previous and next sit at the edges of the screen. */}
      <div className="recs-stage">
        <div
          ref={row}
          className="recs-row"
          role="region"
          aria-roledescription="carousel"
          aria-label="Recommendations"
          tabIndex={0}
          onKeyDown={(event) => {
            if (event.key === 'ArrowRight' || event.key === 'ArrowLeft') {
              event.preventDefault();
              step(event.key === 'ArrowRight' ? 1 : -1, 'KEY');
            }
          }}
        >
          {items.map((item, index) => {
            const long = item.quote.length > 300;
            const on = index === active;
            return (
              <figure
                key={item.name}
                className={`rec${on ? ' is-active' : ''}`}
                aria-roledescription="slide"
                aria-label={`${index + 1} of ${items.length}: ${item.name}`}
                onClick={() => !on && center(index)}
                onPointerMove={(event) => {
                  const box = event.currentTarget.getBoundingClientRect();
                  event.currentTarget.style.setProperty('--mx', `${event.clientX - box.left}px`);
                  event.currentTarget.style.setProperty('--my', `${event.clientY - box.top}px`);
                }}
              >
                <header className="rec-head">
                  <RecAuthor item={item} />
                  <LinkedInMark />
                </header>
                <blockquote className={`rec-quote${long ? ' is-cut' : ''}`}>
                  {paragraphs(item.quote).map((part, i) => (
                    <p key={i}>{part}</p>
                  ))}
                </blockquote>
                {long && (
                  <button
                    type="button"
                    className="rec-more"
                    tabIndex={on ? 0 : -1}
                    onClick={(event) => {
                      event.stopPropagation();
                      setOpen(index);
                      track('CTA', 'CLICK', `REC_OPEN:${item.name}`);
                    }}
                  >
                    …see more
                  </button>
                )}
              </figure>
            );
          })}
        </div>
        <EdgeControl direction={-1} target={items[active - 1]} onClick={() => step(-1, 'ARROW')} />
        <EdgeControl direction={1} target={items[active + 1]} hint={!moved} onClick={() => step(1, 'ARROW')} />
      </div>
      <div className="wrap recs-foot">
        <div className="recs-dots" role="group" aria-label="Choose a recommendation">
          {items.map((item, index) => (
            <button
              key={item.name}
              type="button"
              className={index === active ? 'is-on' : ''}
              aria-label={`Recommendation from ${item.name}`}
              aria-current={index === active}
              onClick={() => {
                center(index);
                track('CTA', 'CLICK', 'RECS_DOT');
              }}
            />
          ))}
        </div>
        <a className="btn btn-ghost recs-all" href={url} target="_blank" rel="noreferrer" onClick={() => track('SOCIAL', 'CLICK', 'LINKEDIN_RECOMMENDATIONS')}>
          <LinkedInMark size={16} />
          <span>
            All {all.length} <span className="recs-all-word">recommendations </span>on LinkedIn
          </span>
          <Icon name="arrow-up-right" size={16} />
        </a>
      </div>
      {open !== null && <RecommendationDialog items={items} index={open} onIndex={setOpen} onClose={() => setOpen(null)} />}
    </div>
  );
}

/* ----------------------------------------------------------------- page */



/** 605259 → "605K", 1250000 → "1.3M". */
function shortCount(value: number): string {
  if (value >= 1e6) return `${(value / 1e6).toFixed(1).replace(/\.0$/, '')}M`;
  if (value >= 1e3) return `${Math.round(value / 1e3)}K`;
  return String(value);
}

/**
 * The channel's three most watched videos and its totals, for the gaming card.
 * Fetched only when the section is near, so the first screen doesn't pay for it.
 */
function useGamingClips(section: RefObject<HTMLElement | null>) {
  const [clips, setClips] = useState<{ top: GamingVideo[]; count: number; views: number }>({ top: [], count: 0, views: 0 });
  useEffect(() => {
    const el = section.current;
    if (!el) return;
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (!entry.isIntersecting) return;
        observer.disconnect();
        loadGamingVideos()
          .then((data) => {
            const videos = data.pages.flatMap((page) => page.videos);
            setClips({
              top: [...videos].sort((a, b) => b.video_view_count - a.video_view_count).slice(0, 3),
              count: videos.length,
              views: videos.reduce((sum, video) => sum + video.video_view_count, 0),
            });
          })
          .catch(() => undefined);
      },
      { rootMargin: '900px 0px' },
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [section]);
  return clips;
}
export function HomePage() {
  const data = usePortfolio();
  const onResume = useResumeDownload('HERO');
  const root = useRef<HTMLElement>(null);
  const refs = {
    hero: useRef<HTMLElement>(null),
    thesis: useRef<HTMLElement>(null),
    numbers: useRef<HTMLDivElement>(null),
    focus: useRef<HTMLElement>(null),
    work: useRef<HTMLElement>(null),
    loop: useRef<HTMLElement>(null),
    career: useRef<HTMLElement>(null),
    recs: useRef<HTMLElement>(null),
    beyond: useRef<HTMLElement>(null),
    beyondBody: useRef<HTMLDivElement>(null),
    ask: useRef<HTMLElement>(null),
    contact: useRef<HTMLElement>(null),
  };
  const [arrived, setArrived] = useState(reducedMotion);
  const theme = useTheme();
  const { positioning: pos, person } = data;

  usePage(root, { title: `${person.display_name} · ${pos.roles.slice(0, 2).join(' & ')}`, page: 'HOME' });
  useScene(refs.hero, HERO, arrived);
  useScene(refs.thesis, THESIS);
  useScene(refs.numbers, NUMBERS);
  useScene(refs.recs, RECS, (data.testimonials ?? []).length > 0);
  useScene(refs.career, CAREER);
  useScene(refs.focus, FOCUS);
  useScene(refs.work, WORK);
  useScene(refs.loop, LOOP);
  useScene(refs.beyond, BEYOND);
  // Once the pictures come up the gamepad breaks into a loose halo round the
  // edges, so it never sits over the art or the gaming card.
  useScene(refs.beyondBody, BEYOND_HALO, true, 'top 70%');
  useScene(refs.ask, ASK);
  useScene(refs.contact, CONTACT);

  // Arrival: the particles gather into the mark, then make room for the words.
  useEffect(() => {
    // Re-mounted mid-page by a theme switch: the sections take it from here.
    if (window.scrollY > 300) {
      setArrived(true);
      return;
    }
    if (reducedMotion) {
      stage.go(HERO, 0);
      return;
    }
    const seen = sessionStorage.getItem('intro.seen');
    const hold = seen ? 900 : 2700;
    stage.go({ ...HERO, x: 0, y: 0.05, scale: seen ? 0.85 : 1.0, rotY: 0 }, seen ? 1500 : 2600);
    const timer = window.setTimeout(() => {
      sessionStorage.setItem('intro.seen', '1');
      stage.go(HERO, 1600);
      setArrived(true);
    }, hold);
    return () => window.clearTimeout(timer);
  }, []);

  // The hero's own entrance, once the mark has moved aside.
  useEffect(() => {
    const hero = refs.hero.current;
    if (!hero || !arrived) return;
    if (reducedMotion) {
      hero.classList.add('is-shown');
      return;
    }
    let split: SplitText | null = null;
    let alive = true;
    /*
     * The timeline is built once the fonts are in, so it is added to the
     * context then (ctx.add): built inside a promise, it would escape the
     * context, survive the clean-up, and a second run (React runs effects
     * twice in development) would take its half-played offsets as home,
     * leaving the buttons and lines stuck a few pixels low.
     */
    const ctx = gsap.context(() => undefined, hero);
    void document.fonts.ready.then(() => {
      if (!alive) return;
      ctx.add(() => {
        const title = hero.querySelector<HTMLElement>('.hero-title');
        if (!title) return;
        // split-line gives each masked line room below for descenders (g, y), per look (base.css, skins.css).
        split = SplitText.create(title, { type: 'lines,chars', mask: 'lines', linesClass: 'split-line', aria: 'auto' });
        const tl = gsap.timeline({ defaults: { ease: 'expo.out' } });
        // The tweens below hide everything first, so showing the block now cannot flash.
        // Both ends are given (fromTo), and the movement is cleared at the end: a
        // from() takes "where it is now" as home, and GSAP remembers an earlier
        // run's offset, which left the buttons stuck 14px low.
        const rise = (y: number) => [
          { autoAlpha: 0, y },
          { autoAlpha: 1, y: 0, clearProps: 'transform' },
        ] as const;
        const [rolesFrom, rolesTo] = rise(16);
        const [introFrom, introTo] = rise(18);
        const [actionsFrom, actionsTo] = rise(14);
        tl.from(split.chars, { yPercent: 118, rotate: 7, duration: 1.1, stagger: 0.016 })
          .fromTo(hero.querySelector('.hero-roles'), rolesFrom, { ...rolesTo, duration: 0.9 }, '-=0.7')
          .fromTo(hero.querySelector('.hero-intro'), introFrom, { ...introTo, duration: 1 }, '-=0.6')
          .fromTo(hero.querySelectorAll('.hero-actions > *'), actionsFrom, { ...actionsTo, stagger: 0.08, duration: 0.8 }, '-=0.6')
          .from(hero.querySelector('.scroll-cue'), { autoAlpha: 0, duration: 1 }, '-=0.3');
        hero.classList.add('is-shown');
      });
    });
    return () => {
      alive = false;
      ctx.revert();
      (split as SplitText | null)?.revert();
    };
  }, [arrived, refs.hero]);

  /*
   * The scroll cue shows only at the top of the page. Where the first screen
   * is too short to hold it (a phone with a tall hero) it waits until it has
   * scrolled into view, so it is always seen once before it goes.
   */
  const cue = useRef<HTMLButtonElement>(null);
  const [scrolled, setScrolled] = useState(false);
  useEffect(() => {
    // How far down the cue's lower edge is, less a screen: measured once and on
    // resize, so scrolling itself reads no layout.
    let below = 0;
    const measure = () => {
      const rect = cue.current?.getBoundingClientRect();
      below = rect ? rect.bottom + window.scrollY - window.innerHeight + 24 : 0;
    };
    const onScroll = () => setScrolled(window.scrollY > Math.max(8, below));
    const onResize = () => {
      measure();
      onScroll();
    };
    onResize();
    // The hero settles once the fonts are in.
    void document.fonts.ready.then(onResize);
    window.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('resize', onResize, { passive: true });
    return () => {
      window.removeEventListener('scroll', onScroll);
      window.removeEventListener('resize', onResize);
    };
  }, []);

  const [viewing, setViewing] = useState<number | null>(null);
  const clips = useGamingClips(refs.beyond);
  const picks = featured(data);
  const workAgents = data.work_agents ?? [];
  const art = data.art.items;
  const careerRoles = newestFirst(data.career);

  return (
    <main ref={root} className="home">
      {/* ------------------------------------------------------------- arrival */}
      <section ref={refs.hero} className={`hero${arrived ? ' is-arrived' : ''}`} data-track="HERO">
        <StageFrame show={FRAMES.hero} />
        <div className="wrap hero-inner">
          {/* On phones these sit on a pane of glass over the particles (mobile.css). */}
          <div className="hero-copy">
            <h1 className="hero-title">{pos.headline}</h1>
            <p className="hero-roles">
              <Roles roles={pos.roles} start={arrived} />
            </p>
            <p className="hero-intro">{pos.short_intro ?? pos.intro}</p>
          </div>
          <div className="hero-actions">
            {/* These two stay put: no pointer drift, so they always sit level. */}
            <Link to="/work" className="btn btn-solid" onClick={() => track('CTA', 'CLICK', 'HERO_WORK')}>
              {theme === 'classic' ? 'Read the work' : 'See the work'} <Icon name="arrow" size={16} />
            </Link>
            <a className="btn btn-ghost btn-download" href={`/${person.resume}`} download onClick={onResume}>
              Resume
              {/* Drawn in two parts so the arrow can drop into the tray on hover. */}
              <svg className="dl" width={18} height={18} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path className="dl-arrow" d="M12 4v11M7 10l5 5 5-5" />
                <path className="dl-tray" d="M5 20h14" />
              </svg>
            </a>
          </div>
        </div>
        {/*
          * The way down: three chevrons, widest on top, that breathe downward
          * in a moving gradient. It fades out once the page scrolls and comes back at the
          * top. A click takes you to the next part.
          */}
        <button
          ref={cue}
          type="button"
          className={`scroll-cue${scrolled ? ' is-gone' : ''}`}
          aria-label="Scroll down"
          tabIndex={scrolled ? -1 : 0}
          onClick={() => {
            track('CTA', 'CLICK', 'SCROLL_CUE');
            if (refs.thesis.current) scrollToElement(refs.thesis.current);
          }}
        >
          <span className="chevron" aria-hidden="true">
            <i />
            <i />
            <i />
          </span>
        </button>
      </section>

      {/* -------------------------------------------------------------- thesis */}
      <section ref={refs.thesis} className="scene thesis" data-track="THESIS">
        <div className="thesis-pin" data-scrub-zone>
          <div className="wrap">
            <p className="kicker" data-reveal>What I believe</p>
            <ThesisWords text={pos.thesis} highlights={pos.thesis_highlights} />
          </div>
        </div>
        <StageFrame show={FRAMES.thesis} label="From a sketch to a chip" wrap />
        <div ref={refs.numbers} className="wrap numbers" data-reveal="row">
          {data.numbers.map((item) => {
            const shown = numberShown(item);
            return (
              <div key={item.label} className="number">
                <b>
                  <span data-count={shown.value} data-decimals={shown.decimals || undefined}>
                    {shown.value.toFixed(shown.decimals)}
                  </span>
                  <em>{item.suffix}</em>
                </b>
                <span>{item.label}</span>
                {item.growth && <LiveTotal growth={item.growth} />}
              </div>
            );
          })}
        </div>
      </section>

      {/* ----------------------------------------------------- recommendations */}
      {data.testimonials?.length > 0 && (
        <section ref={refs.recs} id="recommendations" className="scene recs" data-track="RECOMMENDATIONS">
          <div className="wrap">
            <p className="kicker" data-reveal>What colleagues say</p>
            <h2 data-split="words">Recommended by the people I've built with.</h2>
          </div>
          <Recommendations all={data.testimonials} url={`${person.links.linkedin.replace(/\/+$/, '')}/details/recommendations/`} />
        </section>
      )}

      {/* -------------------------------------------------------------- career */}
      <section ref={refs.career} className="scene career" data-track="CAREER">
        <div className="wrap">
          <p className="kicker" data-reveal>Where I've worked</p>
          <h2 data-split="words">Five years of shipping, for others and for myself.</h2>
          <StageFrame show={FRAMES.career} label="Still climbing" />
          <ol className="timeline">
            {careerRoles.map((role) => (
              <li key={role.org} data-reveal>
                <span className={`timeline-when${isCurrent(role.period) ? ' is-current' : ' is-past'}`}>{formatPeriod(role.period)}</span>
                <div>
                  <h3>
                    {role.title} <span>· {role.org}</span>
                  </h3>
                  {role.line && <p>{role.line}</p>}
                </div>
              </li>
            ))}
          </ol>
          <Link to="/about" className="btn btn-ghost more" onClick={() => track('CTA', 'CLICK', 'ABOUT')}>
            More about me <Icon name="arrow" size={16} />
          </Link>
        </div>
      </section>

      {/* ----------------------------------------------- what I do, and how */}
      <section ref={refs.focus} id="approach" className="scene focus" data-track="FOCUS">
        <div className="wrap">
          <p className="kicker" data-reveal>What I do</p>
          <StageFrame show={FRAMES.focus} label="One step at a time" />
          <div className="focus-list">
            {data.focus.map((item, index) => (
              <article key={item.id} className="focus-item" data-reveal data-delay={index * 0.08}>
                <span className="focus-n">0{index + 1}</span>
                <h3>{item.title}</h3>
                <p>{item.line}</p>
              </article>
            ))}
          </div>
          <p className="kicker steps-kicker" data-reveal>{data.approach.title}</p>
          <ol className="steps" data-reveal="row">
            {data.approach.steps.map((step, index) => (
              <li key={step.id}>
                <span className="steps-n">0{index + 1}</span>
                <b>{step.title}</b>
                <span className="steps-text">{step.text}</span>
              </li>
            ))}
          </ol>
        </div>
      </section>

      {/* ---------------------------------------------------------------- work */}
      <section ref={refs.work} id="work" className="scene work" data-track="WORK">
        <WorkAgents agents={workAgents} sectionRef={refs.work} />
        <div className="wrap">
          <div className="section-head">
            <p className="kicker" data-reveal>Selected work</p>
            <h2 data-split="words">Things I designed end to end, and shipped.</h2>
          </div>
          <StageFrame show={FRAMES.work} label="Agents at work" />
          <ul className="rows">
            {picks.map((project, index) => (
              <li key={project.slug} data-reveal>
                <Link
                  to={`/work/${project.slug}`}
                  className="row"
                  onClick={() => track('PROJECT', 'CLICK', `HOME:${project.slug}`)}
                >
                  <span className="row-n">{String(index + 1).padStart(2, '0')}</span>
                  <span className="row-main">
                    <span className="row-name">{project.name}</span>
                    <span className="row-tag">{project.tagline}</span>
                  </span>
                  <span className="row-meta">
                    <span>{data.meta.groups[project.group].title}</span>
                    <span>{yearOf(project)}</span>
                  </span>
                  <Icon name="arrow-up-right" size={22} className="row-go" />
                </Link>
              </li>
            ))}
          </ul>
          <Link to="/work" className="btn btn-ghost more" onClick={() => track('CTA', 'CLICK', 'ALL_WORK')}>
            All {data.projects.length} projects <Icon name="arrow" size={16} />
          </Link>
        </div>
      </section>

      {/* ---------------------------------------------------------------- loop */}
      <section ref={refs.loop} className="scene loop" data-track="LOOP">
        <LoopRing loop={data.loop} sectionRef={refs.loop} />
      </section>

      {/* -------------------------------------------------------------- beyond */}
      <section ref={refs.beyond} id="hobbies" className="scene beyond" data-track="BEYOND">
        <div className="wrap">
          <p className="kicker" data-reveal>Beyond code</p>
          <h2 data-split="words">I draw, paint, take photos and play.</h2>
          <StageFrame show={FRAMES.beyond} label="Player one" />
        </div>
        <div ref={refs.beyondBody}>
          <div className="wrap beyond-art">
            <div className="beyond-wall" data-reveal="row">
              {art.slice(0, 8).map((item, index) => (
                <button
                  key={item.title}
                  type="button"
                  className="wall-item"
                  onClick={() => {
                    track('ART_ITEM', 'CLICK', `HOME:${item.title}`);
                    setViewing(index);
                  }}
                  aria-label={`View ${item.title}`}
                >
                  {(() => {
                    const full = picture(item.image);
                    const pic = full.width ? full : picture(item.thumb);
                    return <img src={pic.src} srcSet={pic.srcSet} sizes="(min-width: 900px) 25vw, 50vw" alt={item.title} loading="lazy" decoding="async" />;
                  })()}
                  <span>
                    {item.title}
                    <small>{item.medium}</small>
                  </span>
                </button>
              ))}
            </div>
            <div className="beyond-more">
              <Link to="/gallery" className="btn btn-ghost" onClick={() => track('CTA', 'CLICK', 'GALLERY')}>
                Open the gallery · {art.length} artworks <Icon name="arrow" size={16} />
              </Link>
            </div>
          </div>
          <div className="wrap">
            <div className="beyond-play" data-reveal>
              <div className="beyond-play-text">
                <p className="beyond-play-tag">
                  <Icon name="play" size={12} /> Gaming
                </p>
                <h3>{data.gaming.channel}</h3>
                <p className="beyond-play-line">{data.gaming.line}</p>
                <p className="beyond-play-stats">
                  <span>
                    <b>{clips.count || data.gaming.stats.videos}</b> videos
                  </span>
                  <span>
                    <b>{shortCount(clips.views || data.gaming.stats.views)}</b> views
                  </span>
                </p>
                <Link to="/gaming" className="btn btn-ghost" onClick={() => track('CTA', 'CLICK', 'GAMING')}>
                  All the gaming videos <Icon name="arrow" size={16} />
                </Link>
              </div>
              <div className="beyond-clips">
                {clips.top.map((video) => (
                  <a
                    key={video.video_url}
                    href={video.video_url}
                    target="_blank"
                    rel="noreferrer"
                    className="beyond-clip"
                    onClick={() => track('GAMING_VIDEO', 'CLICK', `HOME:${video.video_title}`)}
                  >
                    <span className="beyond-clip-thumb">
                      <img src={video.video_thumbnail} alt="" loading="lazy" />
                      <i>
                        <Icon name="play" size={14} />
                      </i>
                    </span>
                    <span className="beyond-clip-title">{video.video_title}</span>
                    <small>{shortCount(video.video_view_count)} views</small>
                  </a>
                ))}
              </div>
            </div>
          </div>
        </div>
        {viewing !== null && (
          <PhotoViewer
            photos={art.map((item) => ({ src: picture(item.image).full, thumb: (picture(item.image).width ? picture(item.image) : picture(item.thumb)).small, title: item.title, caption: item.medium }))}
            index={viewing}
            onIndex={setViewing}
            onClose={() => setViewing(null)}
          />
        )}
      </section>

      {/* ----------------------------------------------------------------- ask */}
      <section ref={refs.ask} className="scene ask side-right" data-track="ASK">
        <div className="wrap split">
          <div className="split-text">
            <p className="kicker" data-reveal>Ask my AI</p>
            <h2 data-split="words">Questions at 3am? SyncBot knows my work end to end.</h2>
            <StageFrame show={FRAMES.ask} label="Ask away" />
            <p className="lede" data-reveal>
              It answers about my projects and how I build, and helps with anything else: code, maths, writing, a live web search.
              Pick the model you like; the conversation follows you.
            </p>
            <div className="ask-chips" data-reveal="stagger">
              {data.syncbot.suggestions.map((question) => (
                <button
                  key={question}
                  type="button"
                  onClick={() => {
                    track('CTA', 'CLICK', `ASK_SUGGESTION:${question}`);
                    // Offered first, not sent: the visitor asks it, or something else.
                    openAgent('panel', { questions: [question, ...data.syncbot.suggestions.filter((other) => other !== question)] });
                  }}
                >
                  {question} <Icon name="arrow-up-right" size={14} />
                </button>
              ))}
            </div>
          </div>
        </div>
      </section>

      {/* ------------------------------------------------------------- contact */}
      <section ref={refs.contact} id="contact" className="scene contact" data-track="CONTACT">
        <div className="wrap contact-inner">
          <p className="kicker" data-reveal>{pos.availability.open ? 'Open to new work' : 'Say hello'}</p>
          <h2 className="contact-title" data-split="chars">
            {data.contact.headline}
          </h2>
          <StageFrame show={FRAMES.contact} label="On its way" />
          <p className="lede" data-reveal>
            {data.contact.line} {pos.availability.line}
          </p>
          <a className="contact-mail" href={`mailto:${data.contact.email}`} data-reveal onClick={() => track('SOCIAL', 'CLICK', 'EMAIL_BIG')}>
            {data.contact.email}
          </a>
          <ContactForm email={data.contact.email} />
        </div>
      </section>
    </main>
  );
}
