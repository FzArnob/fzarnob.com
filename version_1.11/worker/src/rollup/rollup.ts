/**
 * The summaries: every ROLLUP_EVERY_MINUTES (2 hours) a run reads the raw
 * batches that arrived since the last one, once, in order, and adds them to
 * the main database's counts. A run is done in steps (one a minute, or one
 * after another while the admin is open), each a few dozen batches, because a
 * Worker has 10 ms of CPU on the free plan.
 *
 * A step:
 *   1. reads its batches from the archive, groups actions by visit and SyncBot
 *      messages by conversation;
 *   2. loads what is known of those visits (their newest records in the
 *      archive's v_ tables), visitors (main.visitors) and conversations (A1);
 *   3. applies the actions (session.ts), and the messages;
 *   4. writes the visits it touched as one row in the archive, the changed
 *      conversations to A1, then everything main keeps in one transaction:
 *      the cursor, per-day counts, unique-visitor counters, visitors.
 *
 * Nothing is counted twice: the transaction moves the cursor only if it is
 * still where the step began (a CHECK fails it otherwise). Archive rows are
 * written first and carry the step's number: a step whose transaction failed
 * leaves rows with a number above the committed one, and those are ignored.
 * A step that dies (CPU, an error) leaves its "attempt" mark: the next reads
 * half as much, and after four tries at a single batch skips it.
 */

import type { Env } from '../env';
import { num, offsetMinutes } from '../env';
import { parseAgent, type Agent } from '../lib/agent';
import { addDays, clip, countryName, dayOf, gunzip, gzip, hash32, hash53, monthOf } from '../lib/util';
import * as U from '../lib/uniq';
import { archive, forgetParts, parts, tableOf, visitTables, writeVisits, type Part } from '../archive';
import type { StoredBatch } from '../collect';
import { apply, contribution, newState, seenBefore, summarize, type Ev, type St, type Who } from './session';
import { getVocab, screenClass, type Vocab } from './vocab';

const ID = /^[A-Za-z0-9_-]{8,24}$/;
const TAG = /^[A-Z0-9_]{1,40}$/;
const MAX_AGE_MS = 7 * 86_400_000;
const MAX_TEXT = 32_000;
const MAX_STEP_BATCHES = 60;
const MIN_STEP_BYTES = 1;
const MAX_STEP_BYTES = 60_000;
/** A step that has not finished after this long is taken to have died. */
const LEASE_MS = 25_000;
const MAX_REFS = 200;
/** A month goes on in a new part only once writes to the old one have surely stopped. */
const SWITCH_MS = 120_000;
/** Bytes of JSON per bound parameter (the database caps a statement's size). */
const PARAM_BYTES = 90_000;
/** Step sums one fold reads at most (bytes of JSON): keeps a fold's CPU small. */
const FOLD_BYTES = 250_000;

interface StateRow {
  cur_month: string;
  cur_part: number;
  cur_id: number;
  step_no: number;
  step_bytes: number;
  attempt_key: string;
  attempt_at: number;
  attempts: number;
  writes_day: string;
  writes: number;
  batches: number;
  skipped: number;
  last_step: number;
  run_cutoff: number;
  run_started: number;
  run_total: number;
  run_done: number;
  last_run_end: number;
  compacted: string;
  folded_id: number;
}

export interface RollupStatus {
  /** No run under way: the summaries are as new as the last run */
  ready: boolean;
  /** Batches this run still has to read */
  backlog: number;
  percent: number;
  rows_done: number;
  rows_total: number;
  /** Another step is running */
  busy: boolean;
  /** The day's write budget is used up: the rest waits for 00:00 UTC */
  paused: boolean;
  /** For admin.js (1.10's fields) */
  wiping: boolean;
  total: number;
  left: number;
  last_step: number;
  /** When the last run finished, and when the next one starts (unix ms) */
  last_run: number;
  next_run: number;
  /** What this call did */
  did: number;
}

/** A message from SyncBot's chat, checked. */
export interface Msg {
  id: string;
  chat: string;
  sid: string | null;
  title: string;
  role: 'user' | 'bot';
  text: string;
  kind: string | null;
  model: string;
  web: boolean;
  outcome: string;
  meta: Record<string, unknown> | null;
  at: number;
}

export interface BatchInfo {
  ref: string;
  fp: string;
  ip: string;
  agent: Agent;
  who: Who;
  bot: boolean;
  /** When the browser made its visitor id (unix ms; 1: before that was kept; null: not said) */
  fs: number | null;
}

export interface ChatMsg {
  id: string;
  r: 'user' | 'bot';
  t: string;
  k?: string;
  m?: string;
  w?: 1;
  o?: string;
  x?: Record<string, unknown>;
  at: number;
  /** The step that added it (a step that did not commit is ignored) */
  sp?: number;
}

export interface ChatRow {
  chat_id: string;
  fp: string;
  sid: string | null;
  /** Month of the visit record the chat links to */
  vm: string;
  day: string;
  title: string;
  started: number;
  last_at: number;
  country: string;
  city: string;
  device_type: string;
  browser: string;
  os: string;
  questions: number;
  answers: number;
  error: number;
  web: number;
  model: string;
  returning_visitor: number;
  channel: string;
  step: number;
  msgs: ChatMsg[];
}

/** A visit as the archive keeps it: the row the admin shows, the state, the raw batches. */
export interface VisitRecord {
  row: VisitRow;
  st: St;
  refs: string[];
}

export interface VisitRow {
  sid: string;
  day: string;
  started: number;
  fp: string;
  vkey: number;
  seconds: number;
  pages: number;
  events: number;
  entry_page: string;
  exit_page: string;
  path: string;
  channel: string;
  referrer_host: string;
  campaign: string;
  country: string;
  city: string;
  region: string;
  device_type: string;
  browser: string;
  os: string;
  is_returning: number;
  engaged: number;
  stage: number;
  outcome: string;
}

/* ----------------------------------------------------------------- state */

async function readState(env: Env): Promise<StateRow> {
  const row = await env.DB.prepare('SELECT * FROM rollup_state WHERE id = 1').first<StateRow>();
  if (!row) throw new Error('rollup_state is empty: apply migrations/main first.');
  return row;
}

function utcDay(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

function everyMs(env: Env): number {
  return Math.max(5, num(env.ROLLUP_EVERY_MINUTES, 120)) * 60_000;
}

function rawParts(list: Part[]): Part[] {
  return list.filter((p) => p.kind === 'raw').sort((a, b) => (a.month < b.month ? -1 : a.month > b.month ? 1 : a.part - b.part));
}

/** Batches between the cursor and $cutoff: one query per archive. */
async function pending(env: Env, state: StateRow, cutoff: number): Promise<number> {
  const list = rawParts((await parts(env, true)).parts).filter(
    (p) => state.cur_month === '' || p.month > state.cur_month || (p.month === state.cur_month && p.part >= state.cur_part),
  );
  const byDb = new Map<number, Part[]>();
  for (const p of list) {
    if (!byDb.has(p.db)) byDb.set(p.db, []);
    byDb.get(p.db)!.push(p);
  }
  let total = 0;
  for (const [n, mine] of byDb) {
    const db = archive(env, n);
    if (!db) continue;
    for (let i = 0; i < mine.length; i += 100) {
      const chunk = mine.slice(i, i + 100);
      const cols = chunk.map((p, j) => {
        const from = p.month === state.cur_month && p.part === state.cur_part ? state.cur_id : 0;
        return `(SELECT COUNT(*) FROM ${tableOf('raw', p.month)} WHERE id > ${Number(from)} AND rcv < ${Number(cutoff)}) AS c${j}`;
      });
      try {
        const row = await db.prepare('SELECT ' + cols.join(', ')).first<Record<string, number>>();
        for (let j = 0; j < chunk.length; j++) total += Number(row?.['c' + j] ?? 0);
      } catch {
        /* a table not made yet: nothing waits there */
      }
    }
  }
  return total;
}

export async function rollupStatus(env: Env, did = 0, busy = false): Promise<RollupStatus> {
  const state = await readState(env);
  const now = Date.now();
  const writes = state.writes_day === utcDay(now) ? state.writes : 0;
  const folding = await pendingSums(env);
  const running = state.run_cutoff !== 0 || folding > 0;
  const total = state.run_cutoff ? Math.max(state.run_total, state.run_done) : state.run_done;
  return {
    ready: !running,
    backlog: state.run_cutoff ? Math.max(0, total - state.run_done) : 0,
    // The run's steps are most of the work; folding what they left is the last bit.
    percent: !running ? 100 : state.run_cutoff ? Math.min(95, Math.floor((95 * state.run_done) / Math.max(1, total))) : 97,
    rows_done: running ? state.run_done : 0,
    rows_total: total,
    busy: busy || (state.attempt_at > state.last_step && now - state.attempt_at < LEASE_MS),
    paused: running && writes >= num(env.ROLLUP_DAILY_WRITES, 60_000),
    wiping: false,
    total: 0,
    left: 0,
    last_step: state.last_step,
    last_run: state.last_run_end,
    next_run: state.last_run_end ? state.last_run_end + everyMs(env) : now,
    did,
  };
}

/** Starts a run that reads everything that arrived before $cutoff. False when one is under way already. */
export async function startRun(env: Env, cutoff: number): Promise<boolean> {
  const state = await readState(env);
  if (state.run_cutoff) return false;
  const total = await pending(env, state, cutoff);
  const now = Date.now();
  if (!total) {
    await env.DB.prepare('UPDATE rollup_state SET last_run_end = ? WHERE id = 1 AND run_cutoff = 0').bind(now).run();
    return true;
  }
  const r = await env.DB.prepare('UPDATE rollup_state SET run_cutoff = ?, run_started = ?, run_total = ?, run_done = 0 WHERE id = 1 AND run_cutoff = 0').bind(cutoff, now, total).run();
  return (r.meta.changes ?? 0) > 0;
}

/**
 * The minute job's part: a step of the run under way; else a fold of what the
 * last run's steps left; else a new run when one is due.
 */
export async function tick(env: Env, now: number): Promise<string> {
  const state = await readState(env);
  if (!state.run_cutoff) {
    if (await pendingSums(env)) {
      const folded = await fold(env);
      return `folded ${folded} steps`;
    }
    if (now - state.last_run_end < everyMs(env)) return 'idle';
    await startRun(env, now - num(env.ROLLUP_LAG_MINUTES, 10) * 60_000);
  }
  const did = await rollupStep(env);
  return did === -1 ? 'busy' : `${did} batches`;
}

async function finishRun(env: Env, state: StateRow, now: number): Promise<void> {
  await env.DB.prepare('UPDATE rollup_state SET run_cutoff = 0, last_run_end = ?, last_step = ? WHERE id = 1 AND run_cutoff = ?').bind(now, now, state.run_cutoff).run();
}

/** Moves the cursor (and other state) if it is still where $state says; else nothing. */
async function guardedState(env: Env, state: StateRow, change: Partial<StateRow>): Promise<boolean> {
  const next = { ...state, ...change };
  try {
    await env.DB.prepare(
      `UPDATE rollup_state SET ok = CASE WHEN cur_month = ?1 AND cur_part = ?2 AND cur_id = ?3 THEN 1 ELSE 0 END,
         cur_month = ?4, cur_part = ?5, cur_id = ?6, run_done = ?7, skipped = ?8, step_bytes = ?9, attempts = ?10, last_step = ?11 WHERE id = 1`,
    )
      .bind(state.cur_month, state.cur_part, state.cur_id, next.cur_month, next.cur_part, next.cur_id, next.run_done, next.skipped, next.step_bytes, next.attempts, Date.now())
      .run();
    return true;
  } catch {
    return false;
  }
}

/**
 * One step of the run under way. Returns how many batches it summarised
 * (0 when the run just ended or there was none), -1 when another step is running.
 */
export async function rollupStep(env: Env): Promise<number> {
  for (let hop = 0; hop < 8; hop++) {
    const now = Date.now();
    const state = await readState(env);
    if (!state.run_cutoff) return 0;
    const today = utcDay(now);
    const writesToday = state.writes_day === today ? state.writes : 0;
    if (writesToday >= num(env.ROLLUP_DAILY_WRITES, 60_000)) return 0;
    const running = state.attempt_at > state.last_step;
    if (running && now - state.attempt_at < LEASE_MS) return -1;

    const list = rawParts((await parts(env, true)).parts);
    if (!list.length) {
      await finishRun(env, state, now);
      return 0;
    }
    let idx = state.cur_month === '' ? 0 : list.findIndex((p) => p.month === state.cur_month && p.part === state.cur_part);
    if (idx === -1) {
      // The cursor's part was let go: on to the first one after it.
      idx = list.findIndex((p) => p.month > state.cur_month || (p.month === state.cur_month && p.part > state.cur_part));
      if (idx === -1) {
        await finishRun(env, state, now);
        return 0;
      }
      await guardedState(env, state, { cur_month: list[idx].month, cur_part: list[idx].part, cur_id: 0 });
      continue;
    }
    const part = list[idx];
    const here = state.cur_month === part.month && state.cur_part === part.part;
    const fromId = here ? state.cur_id : 0;
    const db = archive(env, part.db);
    const table = tableOf('raw', part.month);
    let candidates: { id: number; rcv: number; n: number }[] = [];
    if (db) {
      try {
        candidates = (await db.prepare(`SELECT id, rcv, length(body) AS n FROM ${table} WHERE id > ? ORDER BY id LIMIT 400`).bind(fromId).all<{ id: number; rcv: number; n: number }>()).results;
      } catch (error) {
        if (!/no such table/i.test(String(error))) throw error;
      }
    }
    const newer = candidates.findIndex((c) => c.rcv >= state.run_cutoff);
    if (newer !== -1) candidates = candidates.slice(0, newer);

    if (!candidates.length) {
      const next = list[idx + 1];
      if (newer === -1 && next && next.created + SWITCH_MS < state.run_cutoff) {
        // This part is done: on to the next (a new month, or the month's next archive).
        await guardedState(env, state, { cur_month: next.month, cur_part: next.part, cur_id: 0 });
        continue;
      }
      if (!here && state.cur_month === '') await guardedState(env, state, { cur_month: part.month, cur_part: part.part, cur_id: 0 });
      await finishRun(env, state, now);
      return 0;
    }

    // How much this step reads, and whether the last step at this place died.
    const key = `${part.month}:${part.part}:${fromId}`;
    let stepBytes = Math.max(MIN_STEP_BYTES, state.step_bytes);
    let attempts = 0;
    if (running && state.attempt_key === key) {
      attempts = state.attempts + 1;
      stepBytes = Math.max(MIN_STEP_BYTES, Math.floor(stepBytes / 2));
    }
    let take = 0;
    let bytes = 0;
    for (const c of candidates) {
      if (take >= MAX_STEP_BATCHES || (take > 0 && bytes + c.n > stepBytes)) break;
      take++;
      bytes += c.n;
    }
    const lastId = candidates[take - 1].id;

    if (attempts >= 4 && take === 1) {
      // The same single batch failed four times: skip it, so the rest can go on.
      console.error('rollup: skipping batch', `${part.month}:${part.part}:${lastId}`);
      await guardedState(env, state, { cur_month: part.month, cur_part: part.part, cur_id: lastId, skipped: state.skipped + 1, step_bytes: stepBytes, attempts: 0, run_done: state.run_done + 1 });
      return 1;
    }
    await env.DB.prepare('UPDATE rollup_state SET attempt_key = ?, attempt_at = ?, attempts = ?, step_bytes = ? WHERE id = 1').bind(key, now, attempts, stepBytes).run();

    const rows = (await db!.prepare(`SELECT id, rcv, body FROM ${table} WHERE id > ? AND id <= ? ORDER BY id`).bind(fromId, lastId).all<{ id: number; rcv: number; body: ArrayBuffer | number[] }>()).results;
    const batches: { ref: string; b: StoredBatch }[] = [];
    for (const row of rows) {
      try {
        batches.push({ ref: `${part.month}:${part.part}:${row.id}`, b: JSON.parse(await gunzip(row.body)) as StoredBatch });
      } catch (error) {
        console.error('rollup: unreadable batch', `${part.month}:${part.part}:${row.id}`, String(error));
      }
    }

    const written = await summariseBatches(env, batches, state, {
      month: part.month,
      part: part.part,
      lastId,
      count: rows.length,
      // A step that went through reads a little more next time.
      stepBytes: attempts ? stepBytes : Math.min(MAX_STEP_BYTES, Math.max(stepBytes, Math.floor(stepBytes * 1.25))),
      writesToday,
      today,
      now,
    });
    return written === null ? -1 : rows.length;
  }
  return 0;
}

/* ------------------------------------------------------------ normalising */

function when(t: unknown, sent: number | null, rcv: number): number {
  let age = 0;
  if (sent !== null && typeof t === 'number' && Number.isFinite(t)) age = Math.max(0, Math.min(MAX_AGE_MS, sent - t));
  return rcv - age;
}

function normEvent(raw: unknown, b: StoredBatch, info: BatchInfo): Ev | null {
  if (!raw || typeof raw !== 'object') return null;
  const e = raw as Record<string, unknown>;
  if (typeof e.id !== 'string' || !ID.test(e.id)) return null;
  for (const tag of [e.pg, e.f, e.a]) if (typeof tag !== 'string' || !TAG.test(tag)) return null;
  if (typeof e.x !== 'string' && typeof e.x !== 'number') return null;
  const action = clip(String(e.x).trim(), 255);
  if (action === '') return null;
  let data: Record<string, unknown> | null = null;
  if (e.d && typeof e.d === 'object' && !Array.isArray(e.d)) {
    const json = JSON.stringify(e.d);
    if (json.length <= 2000) data = e.d as Record<string, unknown>;
  }
  const referrer = typeof e.r === 'string' && e.r !== '' ? e.r : typeof b.ctx.ref === 'string' && b.ctx.ref !== '' ? b.ctx.ref : 'direct';
  const sid = typeof e.sid === 'string' && ID.test(e.sid) ? e.sid : 'n' + hash32(info.fp) + b.rcv.toString(36);
  const v = typeof e.v === 'number' && Number.isFinite(e.v) ? Math.round(Math.max(-2147483648, Math.min(2147483647, e.v))) : null;
  return {
    id: e.id,
    at: when(e.t, b.sent, b.rcv),
    sid,
    pg: e.pg as string,
    f: e.f as string,
    a: e.a as string,
    x: action,
    path: typeof e.path === 'string' && e.path.startsWith('/') ? clip(e.path, 255) : '',
    v,
    d: data,
    r: clip(referrer, 500),
  };
}

export function normMessage(raw: unknown, b: StoredBatch): Msg | null {
  if (!raw || typeof raw !== 'object') return null;
  const m = raw as Record<string, unknown>;
  if (typeof m.id !== 'string' || !ID.test(m.id)) return null;
  if (typeof m.chat !== 'string' || !ID.test(m.chat)) return null;
  if (m.role !== 'user' && m.role !== 'bot') return null;
  if (typeof m.text !== 'string' || m.text.trim() === '') return null;
  const meta: Record<string, unknown> = {};
  if (Array.isArray(m.src)) {
    const sources: { title: string; url: string }[] = [];
    for (const s of m.src.slice(0, 10)) {
      const url = s && typeof s === 'object' && typeof (s as { url?: unknown }).url === 'string' ? (s as { url: string }).url : '';
      if (!/^https?:\/\//i.test(url)) continue;
      const title = (s as { title?: unknown }).title;
      sources.push({ title: clip(typeof title === 'string' ? title : url, 200), url: clip(url, 500) });
    }
    if (sources.length) meta.sources = sources;
  }
  if (Array.isArray(m.fu)) {
    const followups = m.fu.filter((f): f is string => typeof f === 'string' && f.trim() !== '').slice(0, 5).map((f) => clip(f.trim(), 200));
    if (followups.length) meta.followups = followups;
  }
  const kind = m.kind;
  return {
    id: m.id,
    chat: m.chat,
    sid: typeof m.sid === 'string' && ID.test(m.sid) ? m.sid : null,
    title: typeof m.title === 'string' ? clip(m.title.replace(/\s+/g, ' ').trim(), 255) : '',
    role: m.role,
    text: clip(m.text, MAX_TEXT),
    kind: m.role === 'user' && (kind === 'ASK' || kind === 'WEB' || kind === 'FOLLOWUP') ? kind : null,
    model: m.role === 'bot' && typeof m.model === 'string' ? clip(m.model, 100) : '',
    web: !!m.web,
    outcome: m.role === 'bot' ? (m.err ? 'error' : m.stop ? 'stopped' : 'ok') : '',
    meta: Object.keys(meta).length ? meta : null,
    at: when(m.t, b.sent, b.rcv),
  };
}

export function infoOf(ref: string, b: StoredBatch): BatchInfo {
  const vid = typeof b.vid === 'string' && /^[A-Za-z0-9-]{16,64}$/.test(b.vid) ? b.vid.toLowerCase() : '';
  const fp = vid || 'anon-' + hash32(b.ip + '|' + b.ua);
  const agent: Agent = b.ag ? { ...b.ag, bot: b.ag.device === 'Bot' } : parseAgent(b.ua || '');
  const ctx = b.ctx ?? {};
  const env = (ctx.env && typeof ctx.env === 'object' ? ctx.env : {}) as Record<string, unknown>;
  const geo = (b.geo ?? {}) as Record<string, unknown>;
  const sr = typeof ctx.sr === 'string' && /^\d{1,5}x\d{1,5}$/.test(ctx.sr) ? ctx.sr : '';
  const lang = typeof ctx.lang === 'string' ? ctx.lang.replace(/[^A-Za-z0-9-]/g, '').slice(0, 10) : '';
  const la = typeof geo.la === 'number' && Number.isFinite(geo.la) ? geo.la : null;
  const lo = typeof geo.lo === 'number' && Number.isFinite(geo.lo) ? geo.lo : null;
  return {
    ref,
    fp,
    ip: b.ip,
    agent,
    bot: agent.bot || env.wd === true,
    fs: typeof ctx.fs === 'number' && Number.isFinite(ctx.fs) && ctx.fs > 0 ? ctx.fs : null,
    who: {
      co: clip(typeof geo.co === 'string' ? countryName(geo.co) : '', 100),
      ci: clip(typeof geo.ci === 'string' ? geo.ci : '', 100),
      dv: clip(agent.device, 40),
      br: clip(agent.browser, 60),
      os: clip(agent.os, 60),
      tzo: typeof ctx.tzo === 'number' ? Math.max(-900, Math.min(900, Math.round(ctx.tzo))) : 0,
      lang,
      net: clip(typeof geo.org === 'string' ? geo.org : '', 100),
      scr: sr ? screenClass(sr) : 'Unknown',
      rg: clip(typeof geo.rg === 'string' ? geo.rg : '', 100),
      po: clip(typeof geo.po === 'string' ? geo.po : '', 20),
      ll: la !== null && lo !== null ? la.toFixed(2) + ',' + lo.toFixed(2) : '',
      tzn: clip(typeof geo.tz === 'string' ? geo.tz : typeof ctx.tz === 'string' ? ctx.tz : '', 60),
      asn: typeof geo.asn === 'number' && Number.isFinite(geo.asn) ? geo.asn : 0,
    },
  };
}

/**
 * The unique-visitor counters a new visit adds to: [metric, dim]. Only groups
 * with few values: each value is a row, written once a run.
 */
function uniqDims(w: Who, channel: string, isNew: boolean): [string, string][] {
  const out: [string, string][] = [
    ['all', ''],
    ['ch', channel],
    ['dv', w.dv || 'Unknown'],
    ['co', w.co || 'Unknown'],
    ['br', w.br || 'Unknown'],
    ['os', w.os || 'Unknown'],
    ['scr', w.scr || 'Unknown'],
    ['lang', w.lang || 'Unknown'],
  ];
  if (isNew) out.push(['new', '']);
  return out.map(([m, d]) => [m, clip(d, 191)]);
}

/** Where a visit was, in detail: [group, value]. Counted as visits, a day's group in one row. */
export const DETAIL_GROUPS = ['rg', 'ci', 'po', 'll', 'tz', 'net'] as const;
function detailDims(w: Who): [string, string][] {
  const place = (...bits: string[]) => bits.filter(Boolean).join(', ');
  return (
    [
      ['rg', w.rg ? place(w.rg, w.co) : 'Unknown'],
      ['ci', w.ci ? place(w.ci, w.co) : 'Unknown'],
      ['po', w.po ? w.po + ' · ' + place(w.ci, w.co) : 'Unknown'],
      ['ll', w.ll ? w.ll + '|' + place(w.ci, w.rg, w.co) : 'Unknown'],
      ['tz', w.tzn || 'Unknown'],
      ['net', w.net ? w.net + (w.asn ? ' · AS' + w.asn : '') : 'Unknown'],
    ] as [string, string][]
  ).map(([g, v]) => [g, clip(v, 191)]);
}

/* ----------------------------------------------------------- conversations */

/** Recounts a conversation's totals from its messages. */
export function chatTotals(c: ChatRow): void {
  c.msgs.sort((a, b) => a.at - b.at);
  c.questions = 0;
  c.answers = 0;
  c.error = 0;
  c.web = 0;
  for (const m of c.msgs) {
    if (m.r === 'user') c.questions++;
    else c.answers++;
    if (m.o === 'error') c.error = 1;
    if (m.w) c.web = 1;
    if (m.r === 'bot' && m.m) c.model = m.m;
  }
  if (c.msgs.length) {
    c.started = Math.min(c.started, c.msgs[0].at);
    c.last_at = Math.max(...c.msgs.map((m) => m.at));
  }
  if (c.title === '') {
    const first = c.msgs.find((m) => m.r === 'user');
    if (first) c.title = clip(first.t.replace(/\s+/g, ' ').trim(), 60);
  }
}

/**
 * Adds messages to a conversation (made when new). Only the device that began
 * it can add to it. $count gets each message that is new to it.
 */
export function addMessages(
  chat: ChatRow | undefined,
  chatId: string,
  items: { msg: Msg; info: BatchInfo }[],
  offset: number,
  step: number,
  count?: (msg: Msg) => void,
): { chat: ChatRow | undefined; changed: boolean; created: boolean } {
  items.sort((a, b) => a.msg.at - b.msg.at);
  const owner = chat ? chat.fp : items[0]?.info.fp;
  const mine = items.filter((item) => item.info.fp === owner);
  if (!mine.length) return { chat, changed: false, created: false };
  let created = false;
  if (!chat) {
    const first = mine[0];
    const w = first.info.who;
    chat = {
      chat_id: chatId,
      fp: owner!,
      sid: first.msg.sid,
      vm: '',
      day: dayOf(first.msg.at, offset),
      title: '',
      started: first.msg.at,
      last_at: first.msg.at,
      country: w.co,
      city: w.ci,
      device_type: w.dv,
      browser: w.br,
      os: w.os,
      questions: 0,
      answers: 0,
      error: 0,
      web: 0,
      model: '',
      returning_visitor: 0,
      channel: '',
      step,
      msgs: [],
    };
    created = true;
  }
  const have = new Set(chat.msgs.map((m) => m.id));
  let changed = false;
  for (const { msg } of mine) {
    if (have.has(msg.id)) continue;
    have.add(msg.id);
    changed = true;
    chat.msgs.push({
      id: msg.id,
      r: msg.role,
      t: msg.text,
      ...(msg.kind ? { k: msg.kind } : {}),
      ...(msg.model ? { m: msg.model } : {}),
      ...(msg.web ? { w: 1 as const } : {}),
      ...(msg.outcome ? { o: msg.outcome } : {}),
      ...(msg.meta ? { x: msg.meta } : {}),
      at: msg.at,
      sp: step,
    });
    if (chat.title === '' && msg.title !== '') chat.title = msg.title;
    if (!chat.sid && msg.sid) chat.sid = msg.sid;
    count?.(msg);
  }
  if (changed) chatTotals(chat);
  return { chat, changed, created };
}

/** A conversation as A1 keeps it, with messages of steps that did not commit taken out. */
export function chatFromRow(row: Record<string, any>, committed: number): ChatRow {
  let msgs: ChatMsg[] = [];
  try {
    msgs = JSON.parse(row.msgs);
  } catch {
    msgs = [];
  }
  const chat = { ...(row as ChatRow), msgs: msgs.filter((m) => (m.sp ?? 0) <= committed) };
  if (chat.msgs.length !== msgs.length) chatTotals(chat);
  return chat;
}

/* ------------------------------------------------------------ the records */

/** Visit records by id, from the newest committed rows holding them. */
async function loadVisits(env: Env, sids: string[], since: number, committed: number, now: number): Promise<Map<string, { rec: VisitRecord; step: number; month: string }>> {
  const out = new Map<string, { rec: VisitRecord; step: number; month: string }>();
  if (!sids.length) return out;
  const month = monthOf(now);
  const months = [...new Set([monthOf(Math.max(0, since)), month])].sort();
  const wanted = new Set(sids);
  for (const t of await visitTables(env, months)) {
    for (let i = 0; i < sids.length; i += 200) {
      let rows: { step: number; body: ArrayBuffer | number[] }[] = [];
      try {
        rows = (
          await t.db
            .prepare(
              `SELECT step, body FROM ${tableOf('visits', t.month)} WHERE last >= ?1 AND step <= ?2
                 AND EXISTS (SELECT 1 FROM json_each(?3) j WHERE instr(sids, ',' || j.value || ',') > 0) ORDER BY id`,
            )
            .bind(since, committed, JSON.stringify(sids.slice(i, i + 200)))
            .all<{ step: number; body: ArrayBuffer | number[] }>()
        ).results;
      } catch (error) {
        if (!/no such table/i.test(String(error))) throw error;
      }
      for (const row of rows) {
        for (const line of (await gunzip(row.body)).split('\n')) {
          if (!line) continue;
          let rec: VisitRecord;
          try {
            rec = JSON.parse(line);
          } catch {
            continue;
          }
          const sid = rec.row?.sid;
          if (!wanted.has(sid)) continue;
          const have = out.get(sid);
          if (!have || row.step >= have.step) out.set(sid, { rec, step: row.step, month: t.month });
        }
      }
    }
  }
  return out;
}

/* ---------------------------------------------------------------- the work */

interface StepPlan {
  month: string;
  part: number;
  lastId: number;
  count: number;
  stepBytes: number;
  writesToday: number;
  today: string;
  now: number;
}

/** Splits rows into JSON parameters of at most PARAM_BYTES. */
function jsonChunks(rows: unknown[]): string[] {
  const out: string[] = [];
  let cur: string[] = [];
  let size = 2;
  for (const row of rows) {
    const s = JSON.stringify(row);
    if (cur.length && size + s.length + 1 > PARAM_BYTES) {
      out.push('[' + cur.join(',') + ']');
      cur = [];
      size = 2;
    }
    cur.push(s);
    size += s.length + 1;
  }
  if (cur.length) out.push('[' + cur.join(',') + ']');
  return out;
}

/** Rows WHERE x IN (a JSON list): one bound parameter however long the list. */
async function inJson<T>(db: SqlDatabase, sql: string, list: unknown[]): Promise<T[]> {
  if (!list.length) return [];
  const out: T[] = [];
  for (let i = 0; i < list.length; i += 400) {
    out.push(...(await db.prepare(sql).bind(JSON.stringify(list.slice(i, i + 400))).all<T>()).results);
  }
  return out;
}

function visitRow(sid: string, day: string, fp: string, st: St, base: string): VisitRow {
  const m = summarize(st, base);
  return {
    sid,
    day,
    started: st.first,
    fp,
    vkey: hash53(fp),
    seconds: m.seconds,
    pages: m.pages,
    events: m.events,
    entry_page: m.entry,
    exit_page: m.exit,
    path: m.path,
    channel: m.channel,
    referrer_host: m.host,
    campaign: m.campaign,
    country: st.co,
    city: st.ci,
    region: st.rg ?? '',
    device_type: st.dv,
    browser: st.br,
    os: st.os,
    is_returning: st.ret,
    engaged: m.engaged ? 1 : 0,
    stage: m.stage,
    outcome: m.outcome,
  };
}

/**
 * Adds $batches to the summaries and moves the cursor.
 * Returns the rows written, or null when another step moved the cursor first.
 */
async function summariseBatches(env: Env, batches: { ref: string; b: StoredBatch }[], state: StateRow, plan: StepPlan): Promise<number | null> {
  const offset = offsetMinutes(env);
  const vocab: Vocab = await getVocab(env);
  const step = state.step_no + 1;
  const timeout = num(env.VISIT_TIMEOUT_MINUTES, 30) * 60_000;

  /* ---- 1. the batches' actions by visit, and messages by chat */
  const bySession = new Map<string, { events: Ev[]; info: BatchInfo; refs: Set<string> }>();
  const byChat = new Map<string, { msg: Msg; info: BatchInfo }[]>();
  const seenIds = new Set<string>();
  for (const { ref, b } of batches) {
    if (!b || b.v !== 1) continue;
    const info = infoOf(ref, b);
    if (!info.bot) {
      for (const raw of Array.isArray(b.e) ? b.e : []) {
        const ev = normEvent(raw, b, info);
        if (!ev || seenIds.has(ev.id)) continue;
        seenIds.add(ev.id);
        let group = bySession.get(ev.sid);
        if (!group) bySession.set(ev.sid, (group = { events: [], info, refs: new Set() }));
        group.events.push(ev);
        group.refs.add(ref);
      }
    }
    for (const raw of Array.isArray(b.m) ? b.m : []) {
      const msg = normMessage(raw, b);
      if (!msg) continue;
      if (!byChat.has(msg.chat)) byChat.set(msg.chat, []);
      byChat.get(msg.chat)!.push({ msg, info });
    }
  }
  for (const group of bySession.values()) group.events.sort((a, b) => a.at - b.at);

  /* ---- 2. what is known of these visits, visitors and chats */
  const sids = [...bySession.keys()];
  const earliest = Math.min(...sids.map((sid) => bySession.get(sid)!.events[0].at), plan.now);
  const known = await loadVisits(env, sids, earliest - timeout, state.step_no, plan.now);
  // A visit carries on if its new actions come within the timeout of its last one.
  const carried = new Map<string, VisitRecord>();
  for (const sid of sids) {
    const k = known.get(sid);
    if (k && bySession.get(sid)!.events[0].at <= k.rec.st.last + timeout) carried.set(sid, k.rec);
  }
  const newSids = sids.filter((sid) => !carried.has(sid));
  newSids.sort((a, b) => bySession.get(a)!.events[0].at - bySession.get(b)!.events[0].at);

  // New or returning: the browser says when it first saw this visitor; only
  // batches that don't (history, old pages) look the visitor up, and are written down.
  const vkeys = [...new Set(newSids.filter((sid) => bySession.get(sid)!.info.fs === null).map((sid) => hash53(bySession.get(sid)!.info.fp)))];
  const visitors = new Map<number, { first_day: string; last_day: string; sessions: number }>();
  for (const row of await inJson<{ vkey: number; first_day: string; last_day: string; sessions: number }>(
    env.DB,
    'SELECT vkey, first_day, last_day, sessions FROM visitors WHERE vkey IN (SELECT value FROM json_each(?))',
    vkeys,
  )) {
    visitors.set(Number(row.vkey), row);
  }
  const chats = new Map<string, ChatRow>();
  for (const row of await inJson<Record<string, any>>(env.A1, 'SELECT * FROM chats WHERE chat_id IN (SELECT value FROM json_each(?))', [...byChat.keys()])) {
    chats.set(row.chat_id, chatFromRow(row, state.step_no));
  }

  /* ---- 3. apply */
  const counts = new Map<string, number>();
  const add = (metric: string, day: string, dim: string, n = 1) => {
    if (!n) return;
    const key = metric + '\u0001' + day + '\u0001' + clip(dim.trim(), 191);
    counts.set(key, (counts.get(key) ?? 0) + n);
  };
  /** New visitors for each unique counter: "metric\u0001period\u0001dim" => hashes */
  const uniqAdds = new Map<string, number[]>();
  /** Visits by place in detail: "group\u0001day" => value => n */
  const details = new Map<string, Record<string, number>>();
  const records: VisitRecord[] = [];
  const visitorRows = new Map<number, { vkey: number; first_day: string; last_day: string; sessions: number }>();

  for (const sid of [...newSids, ...sids.filter((s) => carried.has(s))]) {
    const group = bySession.get(sid)!;
    const old = carried.get(sid);
    let st: St;
    let day: string;
    let fp: string;
    const refs = old ? old.refs.slice() : [];
    let isNewVisitor = false;
    if (old) {
      st = old.st;
      day = old.row.day;
      fp = old.row.fp;
      for (const [metric, dim, n] of contribution(st, vocab.base, offset)) add(metric, day, dim, -n);
    } else {
      fp = group.info.fp;
      const first = group.events[0];
      day = dayOf(first.at, offset);
      const fs = group.info.fs;
      if (fs !== null) {
        // Seen before this visit (its id is older than the visit's start, give or take the timeout).
        st = newState(first, group.info.who, fs === 1 || first.at - fs > timeout);
        isNewVisitor = fs !== 1 && dayOf(fs, offset) >= day;
      } else {
        const vkey = hash53(fp);
        const knownVisitor = visitors.get(vkey);
        st = newState(first, group.info.who, !!knownVisitor);
        const v = visitorRows.get(vkey) ?? { vkey, first_day: knownVisitor?.first_day ?? day, last_day: day, sessions: 0 };
        v.sessions++;
        if (day < v.first_day) v.first_day = day;
        if (day > v.last_day) v.last_day = day;
        visitorRows.set(vkey, v);
        visitors.set(vkey, { first_day: v.first_day, last_day: v.last_day, sessions: (knownVisitor?.sessions ?? 0) + v.sessions });
        isNewVisitor = !knownVisitor || knownVisitor.first_day >= day;
      }
    }
    // Fill in what a first batch could not say.
    for (const key of ['co', 'ci', 'lang', 'net', 'rg', 'po', 'll', 'tzn'] as const) if (!st[key] && group.info.who[key]) st[key] = group.info.who[key];
    if (!st.asn && group.info.who.asn) st.asn = group.info.who.asn;
    for (const ev of group.events) {
      if (seenBefore(st, ev.id)) continue;
      apply(st, ev, vocab, offset, add);
    }
    for (const [metric, dim, n] of contribution(st, vocab.base, offset)) add(metric, day, dim, n);
    for (const ref of group.refs) if (!refs.includes(ref) && refs.length < MAX_REFS) refs.push(ref);
    const row = visitRow(sid, day, fp, st, vocab.base);
    records.push({ row, st, refs });
    if (!old) {
      const h = U.visitorHash(row.vkey);
      for (const [metric, dim] of uniqDims(st, row.channel, isNewVisitor)) {
        const key = metric + '\u0001' + day + '\u0001' + dim;
        if (!uniqAdds.has(key)) uniqAdds.set(key, []);
        uniqAdds.get(key)!.push(h);
      }
      for (const [group, value] of detailDims(st)) {
        const key = group + '\u0001' + day;
        const map = details.get(key) ?? {};
        map[value] = (map[value] ?? 0) + 1;
        details.set(key, map);
      }
    }
  }

  // Conversations, and what the visits of this step say about them.
  const bySid = new Map(records.map((r) => [r.row.sid, r]));
  const visitMonth = monthOf(plan.now);
  const chatRows: ChatRow[] = [];
  for (const [chatId, items] of byChat) {
    const { chat, changed, created } = addMessages(chats.get(chatId), chatId, items, offset, step, (msg) => {
      const day = dayOf(msg.at, offset);
      if (msg.role === 'user') add('bot_user', day, '');
      else {
        add('bot_answer', day, msg.outcome);
        if (msg.outcome === 'ok' && msg.model) add('bot_model', day, msg.model);
      }
      if (msg.web && msg.role === 'bot') add('bot_web', day, '');
    });
    if (!chat) continue;
    if (created) add('bot_chat', chat.day, '');
    const visit = chat.sid ? bySid.get(chat.sid) : undefined;
    let linked = false;
    if (visit) {
      linked = chat.vm !== visitMonth || chat.channel !== visit.row.channel;
      chat.vm = visitMonth;
      chat.channel = visit.row.channel;
      chat.returning_visitor = visit.row.is_returning;
    }
    if (!changed && !linked) continue;
    chat.step = step;
    chatRows.push(chat);
  }

  /* ---- 5. write: the archive first (rows of this step number), then main in one transaction */
  const sidsDone = records.map((r) => r.row.sid);
  if (records.length) {
    await writeVisits(env, plan.now, {
      step,
      first: Math.min(...records.map((r) => r.st.first)),
      last: Math.max(...records.map((r) => r.st.last)),
      sids: sidsDone,
      body: await gzip(records.map((r) => JSON.stringify(r)).join('\n') + '\n'),
    });
  }
  if (chatRows.length) {
    const statements = jsonChunks(chatRows.map((c) => ({ ...c, msgs: JSON.stringify(c.msgs) }))).map((json) =>
      env.A1.prepare(
        `INSERT INTO chats (chat_id, fp, sid, vm, day, title, started, last_at, country, city, device_type, browser, os, questions, answers, error, web, model, returning_visitor, channel, step, msgs)
         SELECT j.value ->> '$.chat_id', j.value ->> '$.fp', j.value ->> '$.sid', j.value ->> '$.vm', j.value ->> '$.day', j.value ->> '$.title', j.value ->> '$.started',
           j.value ->> '$.last_at', j.value ->> '$.country', j.value ->> '$.city', j.value ->> '$.device_type', j.value ->> '$.browser', j.value ->> '$.os',
           j.value ->> '$.questions', j.value ->> '$.answers', j.value ->> '$.error', j.value ->> '$.web', j.value ->> '$.model', j.value ->> '$.returning_visitor',
           j.value ->> '$.channel', j.value ->> '$.step', j.value ->> '$.msgs'
         FROM json_each(?) j WHERE 1
         ON CONFLICT (chat_id) DO UPDATE SET sid = excluded.sid, vm = excluded.vm, title = excluded.title, started = excluded.started, last_at = excluded.last_at,
           questions = excluded.questions, answers = excluded.answers, error = excluded.error, web = excluded.web, model = excluded.model,
           returning_visitor = excluded.returning_visitor, channel = excluded.channel, step = excluded.step, msgs = excluded.msgs`,
      ).bind(json),
    );
    await env.A1.batch(statements);
  }

  // The step's counts as one row (or a few, if large): the fold adds them to the
  // summaries once per run, so a count shared by many steps is written once.
  const sums = {
    s: [...counts].filter(([, n]) => n !== 0).map(([key, n]) => [...key.split('\u0001'), n]),
    u: [...uniqAdds].map(([key, hashes]) => [...key.split('\u0001'), hashes]),
    d: [...details].map(([key, counts]) => [...key.split('\u0001'), counts]),
  };
  const sumParts = jsonChunks([...sums.s.map((r) => ['s', r]), ...sums.u.map((r) => ['u', r]), ...sums.d.map((r) => ['d', r])]);
  const visitorList = [...visitorRows.values()];
  // Rows written, as the database counts them: each row, and each index entry it touches.
  const estimate = 1 + sumParts.length + visitorList.length + (records.length ? 2 : 0) + chatRows.length * 3;
  const statements: SqlStatement[] = [
    env.DB.prepare(
      `UPDATE rollup_state SET ok = CASE WHEN cur_month = ?1 AND cur_part = ?2 AND cur_id = ?3 THEN 1 ELSE 0 END,
         cur_month = ?4, cur_part = ?5, cur_id = ?6, step_no = ?7, step_bytes = ?8, attempts = 0, last_step = ?9, writes_day = ?10, writes = ?11,
         batches = batches + ?12, run_done = run_done + ?12 WHERE id = 1`,
    ).bind(state.cur_month, state.cur_part, state.cur_id, plan.month, plan.part, plan.lastId, step, plan.stepBytes, plan.now, plan.today, plan.writesToday + estimate, plan.count),
    ...sumParts.map((json) => env.DB.prepare('INSERT INTO step_sums (step, body) VALUES (?, ?)').bind(step, json)),
  ];
  for (const json of jsonChunks(visitorList)) {
    statements.push(
      env.DB.prepare(
        `INSERT INTO visitors (vkey, first_day, last_day, sessions)
         SELECT j.value ->> '$.vkey', j.value ->> '$.first_day', j.value ->> '$.last_day', j.value ->> '$.sessions' FROM json_each(?) j WHERE 1
         ON CONFLICT (vkey) DO UPDATE SET first_day = MIN(first_day, excluded.first_day), last_day = MAX(last_day, excluded.last_day), sessions = sessions + excluded.sessions`,
      ).bind(json),
    );
  }
  try {
    await env.DB.batch(statements);
  } catch (error) {
    if (/CHECK constraint failed/i.test(String(error))) return null; // another step got there first
    throw error;
  }
  return estimate;
}

/* -------------------------------------------------------------------- fold */

/** Step sums waiting to be folded into the summaries. */
export async function pendingSums(env: Env): Promise<number> {
  return (await env.DB.prepare('SELECT COUNT(*) AS n FROM step_sums').first<{ n: number }>())?.n ?? 0;
}

/**
 * Adds the waiting step sums to the summaries: per-day counts, unique-visitor
 * counters (merged with the stored ones), the days' visitor totals. Each count
 * is written once however many steps touched it. In one transaction that also
 * deletes the sums it read, guarded like a step, so nothing is added twice.
 * Returns the steps folded (0: nothing waiting, -1: another fold got there first).
 */
export async function fold(env: Env): Promise<number> {
  const state = await readState(env);
  const now = Date.now();
  const today = utcDay(now);
  const writesToday = state.writes_day === today ? state.writes : 0;
  if (writesToday >= num(env.ROLLUP_DAILY_WRITES, 60_000)) return 0;
  const rows = (await env.DB.prepare('SELECT id, step, length(body) AS n FROM step_sums ORDER BY id LIMIT 500').all<{ id: number; step: number; n: number }>()).results;
  if (!rows.length) return 0;
  // Whole steps only, up to FOLD_BYTES (always at least one step).
  let bytes = 0;
  let lastStep = rows[0].step;
  for (const r of rows) {
    if (r.step !== lastStep && bytes + r.n > FOLD_BYTES) break;
    bytes += r.n;
    lastStep = r.step;
  }
  const picked = (await env.DB.prepare('SELECT id, body FROM step_sums WHERE step <= ? ORDER BY id').bind(lastStep).all<{ id: number; body: string }>()).results;
  const lastId = picked[picked.length - 1].id;

  const counts = new Map<string, number>();
  const adds = new Map<string, number[]>();
  /** "group\u0001period" => value => n */
  const detail = new Map<string, Record<string, number>>();
  const addDetail = (key: string, more: Record<string, number>) => {
    const map = detail.get(key) ?? {};
    for (const [v, n] of Object.entries(more)) map[v] = (map[v] ?? 0) + Number(n);
    detail.set(key, map);
  };
  for (const r of picked) {
    let list: ['s' | 'u' | 'd', unknown[]][] = [];
    try {
      list = JSON.parse(r.body);
    } catch {
      continue;
    }
    for (const [kind, v] of list) {
      if (kind === 'd') {
        const [group, day, more] = v as [string, string, Record<string, number>];
        addDetail(group + '\u0001' + day, more);
        if (state.compacted && day <= state.compacted) addDetail(group + '\u0001' + day.slice(0, 7), more);
      } else if (kind === 's') {
        const [metric, day, dim, n] = v as [string, string, string, number];
        const key = metric + '\u0001' + day + '\u0001' + dim;
        counts.set(key, (counts.get(key) ?? 0) + Number(n));
      } else {
        const [metric, day, dim, hashes] = v as [string, string, string, number[]];
        const key = metric + '\u0001' + day + '\u0001' + dim;
        if (!adds.has(key)) adds.set(key, []);
        adds.get(key)!.push(...hashes);
        // A day already folded into its month: the month's counter takes them too.
        if (state.compacted && day <= state.compacted) {
          const mkey = metric + '\u0001' + day.slice(0, 7) + '\u0001' + dim;
          if (!adds.has(mkey)) adds.set(mkey, []);
          adds.get(mkey)!.push(...hashes);
        }
      }
    }
  }

  const keys = [...adds.keys()].map((k) => {
    const [metric, period, dim] = k.split('\u0001');
    return [period, metric, dim];
  });
  const stored = new Map<string, U.Sk>();
  for (const row of await inJson<{ period: string; metric: string; dim: string; sk: string }>(
    env.DB,
    'SELECT period, metric, dim, sk FROM uniq WHERE (period, metric, dim) IN (SELECT value ->> 0, value ->> 1, value ->> 2 FROM json_each(?))',
    keys,
  )) {
    stored.set(row.metric + '\u0001' + row.period + '\u0001' + row.dim, U.fromText(row.sk));
  }
  const uniqRows: [string, string, string, string][] = [];
  const dayTotals: [string, string, number][] = [];
  for (const [key, hashes] of adds) {
    const [metric, period, dim] = key.split('\u0001');
    const sk = stored.get(key) ?? U.empty();
    for (const h of hashes) U.add(sk, h);
    uniqRows.push([period, metric, dim, U.toText(sk)]);
    if (period.length === 10 && dim === '' && (metric === 'all' || metric === 'new')) dayTotals.push([metric === 'all' ? 'visitors' : 'new_visitors', period, U.count(sk)]);
  }
  const daily = [...counts].filter(([, n]) => n !== 0).map(([key, n]) => [...key.split('\u0001'), n]);
  // The detail rows, added to what is stored.
  const detailKeys = [...detail.keys()].map((k) => k.split('\u0001'));
  for (const row of await inJson<{ grp: string; period: string; counts: string }>(
    env.DB,
    'SELECT grp, period, counts FROM detail_daily WHERE (grp, period) IN (SELECT value ->> 0, value ->> 1 FROM json_each(?))',
    detailKeys,
  )) {
    try {
      addDetail(row.grp + '\u0001' + row.period, JSON.parse(row.counts));
    } catch {
      /* unreadable: the new counts stand */
    }
  }
  const estimate = 1 + daily.length + uniqRows.length + dayTotals.length + picked.length + detail.size * 2;

  const statements: SqlStatement[] = [
    env.DB.prepare(
      `UPDATE rollup_state SET ok = CASE WHEN folded_id = ?1 THEN 1 ELSE 0 END, folded_id = ?2, writes_day = ?3, writes = ?4, last_step = ?5 WHERE id = 1`,
    ).bind(state.folded_id, lastId, today, writesToday + estimate, now),
  ];
  for (const json of jsonChunks(daily)) {
    statements.push(
      env.DB.prepare(
        `INSERT INTO stats_daily (metric, day, dim, value)
         SELECT value ->> 0, value ->> 1, value ->> 2, MAX(0, value ->> 3) FROM json_each(?) WHERE 1
         ON CONFLICT (metric, day, dim) DO UPDATE SET value = MAX(0, value + excluded.value)`,
      ).bind(json),
    );
  }
  for (const json of jsonChunks(uniqRows)) {
    statements.push(
      env.DB.prepare(
        `INSERT INTO uniq (period, metric, dim, sk) SELECT value ->> 0, value ->> 1, value ->> 2, value ->> 3 FROM json_each(?) WHERE 1
         ON CONFLICT (period, metric, dim) DO UPDATE SET sk = excluded.sk`,
      ).bind(json),
    );
  }
  for (const json of jsonChunks(dayTotals)) {
    statements.push(
      env.DB.prepare(
        `INSERT INTO stats_daily (metric, day, dim, value) SELECT value ->> 0, value ->> 1, '', value ->> 2 FROM json_each(?) WHERE 1
         ON CONFLICT (metric, day, dim) DO UPDATE SET value = excluded.value`,
      ).bind(json),
    );
  }
  for (const [key, map] of detail) {
    const [grp, period] = key.split('\u0001');
    statements.push(
      env.DB.prepare('INSERT INTO detail_daily (grp, period, counts) VALUES (?, ?, ?) ON CONFLICT (grp, period) DO UPDATE SET counts = excluded.counts').bind(grp, period, JSON.stringify(map)),
    );
  }
  statements.push(env.DB.prepare('DELETE FROM step_sums WHERE id <= ?').bind(lastId));
  try {
    await env.DB.batch(statements);
  } catch (error) {
    if (/CHECK constraint failed/i.test(String(error))) return -1;
    throw error;
  }
  return new Set(rows.filter((r) => r.id <= lastId).map((r) => r.step)).size;
}

/** One piece of summary work: a step of the run under way, else a fold of what the steps left. */
export async function rollupWork(env: Env): Promise<number> {
  const state = await readState(env);
  if (state.run_cutoff) return rollupStep(env);
  return fold(env);
}

/* -------------------------------------------------------------- compaction */

/**
 * Folds one finished day's unique counters into its month's, so long periods
 * read a dozen month rows instead of every day. A day is folded two days after
 * it ends (late batches are rare after that; any that come are added to both).
 * Returns the day folded, or null when there is nothing to do.
 */
export async function compactDay(env: Env, now: number): Promise<string | null> {
  const state = await readState(env);
  if (state.run_cutoff || (await pendingSums(env))) return null;
  const through = addDays(dayOf(now, offsetMinutes(env)), -2);
  let day: string;
  if (state.compacted === '') {
    const first = await env.DB.prepare("SELECT MIN(period) AS d FROM uniq WHERE length(period) = 10").first<{ d: string | null }>();
    if (!first?.d) return null;
    day = first.d;
  } else day = addDays(state.compacted, 1);
  if (day > through) return null;
  const rows = (await env.DB.prepare('SELECT metric, dim, sk FROM uniq WHERE period = ?').bind(day).all<{ metric: string; dim: string; sk: string }>()).results;
  const month = day.slice(0, 7);
  const monthRows = new Map<string, U.Sk>();
  for (const row of await inJson<{ metric: string; dim: string; sk: string }>(
    env.DB,
    `SELECT metric, dim, sk FROM uniq WHERE period = '${month}' AND (metric, dim) IN (SELECT value ->> 0, value ->> 1 FROM json_each(?))`,
    rows.map((r) => [r.metric, r.dim]),
  )) {
    monthRows.set(row.metric + '\u0001' + row.dim, U.fromText(row.sk));
  }
  const out: [string, string, string, string][] = [];
  const detailMonth: [string, string, string][] = [];
  for (const r of rows) {
    const sk = monthRows.get(r.metric + '\u0001' + r.dim) ?? U.empty();
    U.merge(sk, U.fromText(r.sk));
    out.push([month, r.metric, r.dim, U.toText(sk)]);
  }
  // The day's detail rows, added to the month's.
  for (const d of (await env.DB.prepare('SELECT grp, counts FROM detail_daily WHERE period = ?').bind(day).all<{ grp: string; counts: string }>()).results) {
    const m = await env.DB.prepare('SELECT counts FROM detail_daily WHERE grp = ? AND period = ?').bind(d.grp, month).first<{ counts: string }>();
    const map: Record<string, number> = m ? JSON.parse(m.counts) : {};
    for (const [v, n] of Object.entries(JSON.parse(d.counts) as Record<string, number>)) map[v] = (map[v] ?? 0) + n;
    detailMonth.push([d.grp, month, JSON.stringify(map)]);
  }
  const statements: SqlStatement[] = jsonChunks(out).map((json) =>
    env.DB.prepare(
      `INSERT INTO uniq (period, metric, dim, sk) SELECT value ->> 0, value ->> 1, value ->> 2, value ->> 3 FROM json_each(?) WHERE 1
       ON CONFLICT (period, metric, dim) DO UPDATE SET sk = excluded.sk`,
    ).bind(json),
  );
  for (const [grp, period, counts] of detailMonth) {
    statements.push(env.DB.prepare('INSERT INTO detail_daily (grp, period, counts) VALUES (?, ?, ?) ON CONFLICT (grp, period) DO UPDATE SET counts = excluded.counts').bind(grp, period, counts));
  }
  statements.push(env.DB.prepare("UPDATE rollup_state SET compacted = ? WHERE id = 1 AND run_cutoff = 0 AND compacted = ?").bind(day, state.compacted));
  await env.DB.batch(statements);
  return day;
}

/* ----------------------------------------------------------------- rebuild */

/**
 * Forgets every summary and starts again from the first raw batch kept: main's
 * tables and the visit records are dropped and made again (no row writes), the
 * conversations cleared, and a run started over the whole history. Months
 * already let go cannot be summarised again: their visits are lost to a rebuild.
 */
export async function rebuild(env: Env): Promise<void> {
  const { parts: all } = await parts(env, true);
  for (const p of all.filter((x) => x.kind === 'visits')) {
    const db = archive(env, p.db);
    if (db) await db.prepare(`DROP TABLE IF EXISTS ${tableOf('visits', p.month)}`).run();
  }
  await env.A1.batch([env.A1.prepare('DROP TABLE IF EXISTS chats'), ...CHAT_TABLES.map((sql) => env.A1.prepare(sql))]);
  await env.DB.batch([
    env.DB.prepare('DROP TABLE IF EXISTS stats_daily'),
    env.DB.prepare('DROP TABLE IF EXISTS uniq'),
    env.DB.prepare('DROP TABLE IF EXISTS visitors'),
    env.DB.prepare('DROP TABLE IF EXISTS step_sums'),
    env.DB.prepare('DROP TABLE IF EXISTS detail_daily'),
    ...SUMMARY_TABLES.map((sql) => env.DB.prepare(sql)),
    env.DB.prepare("DELETE FROM archive_tables WHERE kind = 'visits'"),
    env.DB.prepare(
      `UPDATE rollup_state SET cur_month = '', cur_part = 1, cur_id = 0, step_no = 0, attempt_key = '', attempt_at = 0, attempts = 0, run_done = 0, run_total = 0,
         run_cutoff = 0, batches = 0, skipped = 0, last_step = 0, last_run_end = 0, compacted = '', folded_id = 0, ok = 1 WHERE id = 1`,
    ),
  ]);
  // The contact count per day is kept with the messages themselves: put it back.
  const offset = offsetMinutes(env);
  const contact = (await env.A1.prepare("SELECT strftime('%Y-%m-%d', created / 1000 + ?, 'unixepoch') AS day, COUNT(*) AS n FROM messages GROUP BY 1").bind(offset * 60).all<{ day: string; n: number }>()).results;
  for (const json of jsonChunks(contact.map((r) => ['contact', r.day, r.n]))) {
    await env.DB.prepare(
      `INSERT INTO stats_daily (metric, day, dim, value) SELECT value ->> 0, value ->> 1, '', value ->> 2 FROM json_each(?) WHERE 1
       ON CONFLICT (metric, day, dim) DO UPDATE SET value = excluded.value`,
    )
      .bind(json)
      .run();
  }
  forgetParts();
  await startRun(env, Date.now());
}

/** The summary tables as migrations/main/0002 and 0003 make them (keep them in step). */
const SUMMARY_TABLES = [
  `CREATE TABLE stats_daily (metric TEXT NOT NULL, day TEXT NOT NULL, dim TEXT NOT NULL DEFAULT '', value INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (metric, day, dim)) WITHOUT ROWID`,
  `CREATE TABLE uniq (period TEXT NOT NULL, metric TEXT NOT NULL, dim TEXT NOT NULL DEFAULT '', sk TEXT NOT NULL, PRIMARY KEY (period, metric, dim)) WITHOUT ROWID`,
  `CREATE TABLE visitors (vkey INTEGER PRIMARY KEY, first_day TEXT NOT NULL, last_day TEXT NOT NULL, sessions INTEGER NOT NULL DEFAULT 0)`,
  `CREATE TABLE step_sums (id INTEGER PRIMARY KEY, step INTEGER NOT NULL, body TEXT NOT NULL)`,
  `CREATE TABLE detail_daily (grp TEXT NOT NULL, period TEXT NOT NULL, counts TEXT NOT NULL, PRIMARY KEY (grp, period))`,
];

/** A1's conversations table as migrations/raw/0002 makes it. */
export const CHAT_TABLES = [
  `CREATE TABLE IF NOT EXISTS chats (chat_id TEXT PRIMARY KEY, fp TEXT NOT NULL, sid TEXT, vm TEXT NOT NULL DEFAULT '', day TEXT NOT NULL, title TEXT NOT NULL DEFAULT '',
    started INTEGER NOT NULL, last_at INTEGER NOT NULL, country TEXT NOT NULL DEFAULT '', city TEXT NOT NULL DEFAULT '', device_type TEXT NOT NULL DEFAULT '',
    browser TEXT NOT NULL DEFAULT '', os TEXT NOT NULL DEFAULT '', questions INTEGER NOT NULL DEFAULT 0, answers INTEGER NOT NULL DEFAULT 0,
    error INTEGER NOT NULL DEFAULT 0, web INTEGER NOT NULL DEFAULT 0, model TEXT NOT NULL DEFAULT '', returning_visitor INTEGER NOT NULL DEFAULT 0,
    channel TEXT NOT NULL DEFAULT '', step INTEGER NOT NULL DEFAULT 0, msgs TEXT NOT NULL DEFAULT '[]')`,
  `CREATE INDEX IF NOT EXISTS chats_last ON chats (last_at)`,
  `CREATE INDEX IF NOT EXISTS chats_sid ON chats (sid)`,
];

