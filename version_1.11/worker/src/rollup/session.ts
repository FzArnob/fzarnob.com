/**
 * One visit (session) as the summaries see it: its state, how each action
 * changes it, and what it adds to the per-day counts.
 *
 * The rules are 1.10's (admin/lib/Rollup.php, buildDay and sessionRow), made
 * incremental: a visit's state is kept in its record in the archive (v_YYYYMM),
 * a later batch carries on from it, and the visit's share of the day's counts
 * is taken away and added again as it changes (contribution before and after).
 */

import { clip, dayOf, hash32, hourOf } from '../lib/util';
import { caseSlug, channel, heatCell, legacySeconds, pageLabel, topic, vitalBucket, VITALS, type Vocab } from './vocab';

export const MAX_PAGE_SECONDS = 1800;
export const MAX_SESSION_SECONDS = 7200;
const MAX_PATH = 16;
const MAX_PV = 60;
const KEEP_HASHES = 128;

/** A visitor action, checked (see normEvent in rollup.ts). */
export interface Ev {
  id: string;
  at: number;
  sid: string;
  pg: string;
  f: string;
  a: string;
  x: string;
  path: string;
  v: number | null;
  d: Record<string, unknown> | null;
  r: string;
}

/** Flags in St.f */
export const F = {
  READ_ON: 1,
  SCROLLED: 2,
  CASE: 4,
  CASE_END: 8,
  PROJECT: 16,
  ASKED: 32,
  DEMO: 64,
  RESUME: 128,
  SOCIAL: 256,
  FORM: 512,
} as const;

/** What a visit carries from one batch to the next (its archive record's "st"). */
export interface St {
  first: number;
  last: number;
  ev: number;
  pg: number;
  ck: number;
  lv: number;
  en: string;
  ex: string;
  path: string[];
  gl: string[];
  ref: string;
  us: string;
  uc: string;
  co: string;
  ci: string;
  dv: string;
  br: string;
  os: string;
  tzo: number;
  lang: string;
  net: string;
  scr: string;
  /** Region, postal code, "lat,lon", time zone name, network number (from the request's location) */
  rg: string;
  po: string;
  ll: string;
  tzn: string;
  asn: number;
  f: number;
  /** page view id => [page tag, case slug or '', longest seconds, day counted on] */
  pv: Record<string, [string, string, number, string]>;
  /** Hashes of the newest action ids, 7 characters each: an action sent twice counts once */
  h: string;
  ret: 0 | 1;
}

export interface Who {
  co: string;
  ci: string;
  dv: string;
  br: string;
  os: string;
  tzo: number;
  lang: string;
  net: string;
  scr: string;
  rg: string;
  po: string;
  ll: string;
  tzn: string;
  asn: number;
}

export function newState(first: Ev, who: Who, returning: boolean): St {
  return {
    first: first.at,
    last: first.at,
    ev: 0,
    pg: 0,
    ck: 0,
    lv: 0,
    en: first.pg,
    ex: first.pg,
    path: [],
    gl: [],
    ref: first.r,
    us: '',
    uc: '',
    ...who,
    f: 0,
    pv: {},
    h: '',
    ret: returning ? 1 : 0,
  };
}

/** Whether this action was counted before; remembers it if not. */
export function seenBefore(s: St, id: string): boolean {
  const mark = hash32(id);
  for (let i = 0; i < s.h.length; i += 7) {
    if (s.h.startsWith(mark, i)) return true;
  }
  s.h += mark;
  if (s.h.length > KEEP_HASHES * 7) s.h = s.h.slice(s.h.length - KEEP_HASHES * 7);
  return false;
}

/** Adds n to a per-day count. */
export type Add = (metric: string, day: string, dim: string, n?: number) => void;

function goal(s: St, kind: string, label: string): void {
  if (!s.gl.includes(kind)) {
    s.gl.push(kind);
    s.path.push(label);
  }
}

/**
 * Applies one action to a visit, and counts what belongs to the action's own
 * day (page views, sections, scrolls, time, questions, links...).
 */
export function apply(s: St, e: Ev, vocab: Vocab, offset: number, add: Add): void {
  if (e.at > s.last) s.last = e.at;
  if (e.at < s.first) s.first = e.at;
  s.ev++;
  const { pg: page, f: feature, a: activity, x: action, d: data, v: value } = e;
  const day = dayOf(e.at, offset);

  // A page view is FULL_PAGE's: the 1.07 SyncBot console also logged PAGE_VIEW for its own states.
  if (activity === 'PAGE_VIEW' && (feature === 'FULL_PAGE' || feature === '')) {
    const slug = caseSlug(vocab, page, action, e.path);
    const label = slug !== null ? (vocab.names[slug] ?? slug) : pageLabel(page);
    if (s.pg === 0) {
      s.en = page;
      s.ref = e.r;
      if (data) {
        s.us = typeof data.utm_source === 'string' ? clip(data.utm_source, 100) : '';
        s.uc = typeof data.utm_campaign === 'string' ? clip(data.utm_campaign, 100) : '';
      }
    }
    s.pg++;
    s.ex = page;
    if (slug !== null) s.f |= F.CASE;
    if (s.path[s.path.length - 1] !== label) s.path.push(label);
    add('views', day, page);
    if (slug !== null) add('case_view', day, slug);
    add('hour_views', day, String(hourOf(e.at, offset)));
  } else if (activity === 'VIEW' && feature === 'SECTION') {
    if (action !== 'HERO' && action !== 'TOP' && action !== 'HEAD') s.f |= F.READ_ON;
    if (page === 'HOME') add('section', day, action);
  } else if (activity === 'SCROLL') {
    const mark = value ?? Number(action.replace(/\D+/g, '') || 0);
    if (mark >= 25) s.f |= F.READ_ON;
    if (mark >= 50) s.f |= F.SCROLLED;
    if (mark >= 100) {
      const slug = caseSlug(vocab, page, '', e.path);
      if (slug !== null) s.f |= F.CASE_END;
      add('read_end', day, page);
      if (slug !== null) add('case_end', day, slug);
    }
  } else if (activity === 'LEAVE') {
    const seconds = Math.min(MAX_PAGE_SECONDS, Math.max(0, value ?? legacySeconds(action)));
    s.lv = Math.max(s.lv, seconds);
    const slug = caseSlug(vocab, page, '', e.path);
    const pv = data && typeof data.pv === 'string' ? data.pv.slice(0, 24) : null;
    if (pv !== null) {
      // The page reports again each time it is hidden: its longest report counts.
      const before = s.pv[pv];
      if (!before) {
        s.pv[pv] = [page, slug ?? '', seconds, day];
        add('time_sum', day, page, seconds);
        add('time_n', day, page);
        if (slug !== null) {
          add('case_time_sum', day, slug, seconds);
          add('case_time_n', day, slug);
        }
        const keys = Object.keys(s.pv);
        if (keys.length > MAX_PV) delete s.pv[keys[0]];
      } else if (seconds > before[2]) {
        const more = seconds - before[2];
        before[2] = seconds;
        add('time_sum', before[3], before[0], more);
        if (before[1]) add('case_time_sum', before[3], before[1], more);
      }
    } else {
      add('time_sum', day, page, seconds);
      add('time_n', day, page);
      if (slug !== null) {
        add('case_time_sum', day, slug, seconds);
        add('case_time_n', day, slug);
      }
    }
  } else if (activity === 'ASK' || (feature === 'SYNCBOT_CONSOLE' && activity === 'SUBMIT')) {
    s.f |= F.ASKED;
    s.ck++;
    goal(s, 'ask', '#Asked SyncBot');
    const colon = action.indexOf(':');
    const head = colon === -1 ? action : action.slice(0, colon);
    const kind = head === 'ASK' || head === 'WEB' || head === 'FOLLOWUP' ? head : 'ASK';
    add('bot_ask', day, kind);
    const question = colon === -1 ? '' : action.slice(colon + 1).replace(/\s+/g, ' ').trim();
    if (question !== '') {
      add('bot_q', day, question);
      add('bot_topic', day, topic(vocab, question));
    }
  } else if (feature === 'PERFORMANCE') {
    // Web Vitals of a page view: one histogram per measure and day.
    if (data) {
      for (const name of Object.keys(VITALS)) {
        const n = data[name];
        if (typeof n !== 'number') continue;
        const bucket = vitalBucket(name, n);
        if (bucket !== null) add('v_' + name, day, bucket);
      }
    }
  } else if (feature === 'ERROR') {
    add('js_error', day, clip(action, 150));
  } else if (feature === 'OUTBOUND') {
    add('outbound', day, clip(action.replace(/^https?:\/\//, '').replace(/^www\./, '').split(/[/?#]/)[0], 100));
  } else if (activity === 'CLICK' || activity === 'SUBMIT' || activity === 'COPY') {
    s.ck++;
    if (feature === 'PROJECT_LINK') {
      s.f |= F.DEMO;
      const kind = action.slice(action.lastIndexOf(':') + 1);
      goal(s, 'demo', kind === 'source' ? '#Source code' : '#Opened demo');
      add('case_link', day, action.split(':')[0]);
    } else if (feature === 'PROJECT' || feature === 'WORKS_CARD') {
      s.f |= F.PROJECT;
    } else if (feature === 'RESUME' || feature === 'RESUME_BUTTON') {
      s.f |= F.RESUME;
      goal(s, 'resume', '#Resume');
    } else if (feature === 'SOCIAL' || feature === 'SOCIAL_LINKS' || feature === 'CONTACT_DETAILS') {
      s.f |= F.SOCIAL;
      goal(s, 'social', '#Email or social');
    } else if ((feature === 'CONTACT_FORM' && action === 'SENT') || feature === 'DIRECT_MESSAGE_FORM') {
      s.f |= F.FORM;
      goal(s, 'form', '#Contact form');
    } else if (feature === 'THEME') {
      const arrow = action.lastIndexOf('>');
      add('theme', day, arrow === -1 ? action : action.slice(arrow + 1));
    }
  }
}

/** The visit as one row: what the Overview and the recent list read. */
export interface Summary {
  seconds: number;
  pages: number;
  events: number;
  entry: string;
  exit: string;
  path: string;
  channel: string;
  host: string;
  campaign: string;
  engaged: boolean;
  stage: number;
  outcome: string;
}

export function summarize(s: St, base: string): Summary {
  const has = (flag: number) => (s.f & flag) !== 0;
  const seconds = Math.min(MAX_SESSION_SECONDS, Math.max(Math.round((s.last - s.first) / 1000), s.lv));
  const explored = s.pg >= 2 || has(F.CASE) || has(F.PROJECT);
  const deep = has(F.ASKED) || has(F.CASE_END);
  const reached = has(F.FORM) || has(F.SOCIAL) || has(F.RESUME);
  const readOn = has(F.READ_ON) || explored;
  const stage = reached ? 4 : deep ? 3 : explored ? 2 : readOn ? 1 : 0;
  const engaged = seconds >= 10 || s.pg >= 2 || s.ck > 0 || has(F.SCROLLED);
  const outcome = has(F.FORM)
    ? 'Contacted'
    : has(F.SOCIAL)
      ? 'Email or social'
      : has(F.RESUME)
        ? 'Resume'
        : has(F.DEMO)
          ? 'Opened a demo'
          : has(F.ASKED)
            ? 'Asked SyncBot'
            : has(F.CASE_END)
              ? 'Read a case study'
              : explored
                ? 'Explored'
                : readOn
                  ? 'Read on'
                  : engaged
                    ? 'Glanced'
                    : 'Bounced';
  const [ch, host] = channel(s.ref, s.us, base);
  let path = s.path.length ? s.path.slice() : [pageLabel(s.en)];
  if (path.length > MAX_PATH) path = [...path.slice(0, MAX_PATH - 2), '…', path[path.length - 1]];
  let json = JSON.stringify(path);
  while (json.length > 1000 && path.length > 2) {
    path.splice(path.length - 2, 1);
    json = JSON.stringify(path);
  }
  return {
    seconds,
    pages: s.pg,
    events: s.ev,
    entry: clip(s.en, 40),
    exit: clip(s.ex, 40),
    path: json,
    channel: ch,
    host: clip(host, 120),
    campaign: clip(s.uc !== '' ? s.uc : s.us, 120),
    engaged,
    stage,
    outcome,
  };
}

/** The visit's share of its first day's counts: [metric, dim, n]. */
export function contribution(s: St, base: string, offset: number): [string, string, number][] {
  const m = summarize(s, base);
  const out: [string, string, number][] = [];
  const ch = m.channel;
  out.push(['sessions', '', 1], ['ch_sessions', ch, 1], ['ch_pages', ch, m.pages], ['exit', m.exit, 1]);
  if (m.engaged) out.push(['engaged', '', 1], ['engaged_sec', '', m.seconds], ['ch_engaged', ch, 1], ['ch_sec', ch, m.seconds]);
  for (let k = 1; k <= m.stage; k++) out.push(['stage', String(k), 1]);
  if (m.stage === 4) out.push(['ch_reached', ch, 1]);
  const flags: [string, number][] = [
    ['asked', F.ASKED],
    ['demo', F.DEMO],
    ['resume', F.RESUME],
    ['social', F.SOCIAL],
    ['form', F.FORM],
  ];
  for (const [name, flag] of flags) if (s.f & flag) out.push(['goal', name, 1]);
  const source = ch === 'Campaigns' ? m.campaign : m.host;
  if (source !== '') out.push(['host', ch + '|' + source, 1]);
  out.push(['heat', heatCell(s.first, s.tzo), 1], ['hour', String(hourOf(s.first, offset)), 1]);
  return out;
}
