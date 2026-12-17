/**
 * The summaries: reads the raw batches once, in the order they arrived, and
 * adds them to stats_daily, sessions, visitors, visitor_days and chats.
 *
 * One step reads a few dozen batches (up to step_bytes compressed) and writes
 * everything they change in one SQLite transaction, with the new cursor:
 *   - nothing is counted twice: the first statement moves the cursor only if
 *     it is still where the step began (a CHECK fails the whole transaction
 *     otherwise), so two steps running at once cannot both add a batch;
 *   - a step that dies (CPU limit, an error) leaves no trace but its "attempt"
 *     mark: the next step sees it, reads half as much, and after four tries
 *     at a single batch skips that one batch;
 *   - rows written are counted against ROLLUP_DAILY_WRITES, so the summaries
 *     can never use up the writes incoming batches need; a backlog waits;
 *   - the minute job leaves batches younger than ROLLUP_LAG_MINUTES alone, so
 *     most visits are whole when summarised and their row is written once;
 *     the admin summarises everything there is when it is opened.
 *
 * Writes are cheap by design: many rows go in one statement as one JSON
 * parameter (SQLite allows 100 bound parameters a statement), and the tables are
 * WITHOUT ROWID with at most one secondary index.
 */

import type { Env } from '../env';
import { num, offsetMinutes } from '../env';
import { parseAgent, type Agent } from '../lib/agent';
import { clip, countryName, dayOf, gunzip, hash32, hash53 } from '../lib/util';
import { months, table } from '../raw';
import type { StoredBatch } from '../collect';
import { apply, contribution, newState, seenBefore, summarize, type Ev, type St, type Who } from './session';
import { getVocab, screenClass, type Vocab } from './vocab';

const ID = /^[A-Za-z0-9_-]{8,24}$/;
const TAG = /^[A-Z0-9_]{1,40}$/;
const MAX_AGE_MS = 7 * 86_400_000;
const MAX_TEXT = 32_000;
const MAX_STEP_BATCHES = 250;
const MIN_STEP_BYTES = 1;
const MAX_STEP_BYTES = 400_000;
/** A step that has not finished after this long is taken to have died. */
const LEASE_MS = 25_000;
const MAX_REFS = 200;

interface StateRow {
  cur_month: string;
  cur_id: number;
  step_bytes: number;
  attempt_month: string;
  attempt_id: number;
  attempt_at: number;
  attempts: number;
  writes_day: string;
  writes: number;
  run_done: number;
  batches: number;
  skipped: number;
  last_step: number;
}

export interface RollupStatus {
  /** Nothing left to summarise */
  ready: boolean;
  /** Batches waiting */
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
  /** What this call did */
  did: number;
}

/** A message from SyncBot's chat, checked. */
interface Msg {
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

interface BatchInfo {
  ref: string;
  fp: string;
  ip: string;
  agent: Agent;
  who: Who;
  bot: boolean;
}

interface ChatRow {
  chat_id: string;
  fp: string;
  sid: string | null;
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
  msgs: { id: string; r: string; t: string; k?: string; m?: string; w?: 1; o?: string; x?: Record<string, unknown>; at: number }[];
}

async function readState(env: Env): Promise<StateRow> {
  const row = await env.DB.prepare('SELECT * FROM rollup_state WHERE id = 1').first<StateRow>();
  if (!row) throw new Error('rollup_state is empty: apply migrations/main first.');
  return row;
}

/** Batches waiting: what is past the cursor in its month, and every later month. */
async function backlog(env: Env, state: StateRow, all?: string[]): Promise<number> {
  all ??= await months(env);
  const waiting = all.filter((month) => state.cur_month === '' || month >= state.cur_month);
  if (!waiting.length) return 0;
  // One query for every month (a Worker may run only 50 queries on the free plan;
  // SQLite also caps UNION terms, so each month is a scalar subquery of one SELECT).
  let total = 0;
  for (let i = 0; i < waiting.length; i += 200) {
    const part = waiting.slice(i, i + 200);
    const row = await env.RAW.prepare('SELECT ' + part.map((month) => `(SELECT COALESCE(MAX(id), 0) FROM ${table(month)}) AS m${month}`).join(', ')).first<Record<string, number>>();
    for (const month of part) {
      const max = Number(row?.['m' + month] ?? 0);
      total += month === state.cur_month ? Math.max(0, max - state.cur_id) : max;
    }
  }
  return total;
}

function utcDay(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

export async function rollupStatus(env: Env, did = 0, busy = false): Promise<RollupStatus> {
  const state = await readState(env);
  const waiting = await backlog(env, state);
  const now = Date.now();
  const writes = state.writes_day === utcDay(now) ? state.writes : 0;
  const total = state.run_done + waiting;
  return {
    ready: waiting === 0,
    backlog: waiting,
    percent: waiting === 0 ? 100 : Math.floor((100 * state.run_done) / Math.max(1, total)),
    rows_done: state.run_done,
    rows_total: total,
    busy: busy || (state.attempt_at > state.last_step && now - state.attempt_at < LEASE_MS),
    paused: writes >= num(env.ROLLUP_DAILY_WRITES, 60_000),
    wiping: false,
    total: 0,
    left: 0,
    last_step: state.last_step,
    did,
  };
}

/**
 * One step. $force: summarise whatever is there (the admin); otherwise only
 * batches older than the lag, unless a lot is waiting (the minute job).
 * Returns how many batches it summarised; -1 when another step is running.
 */
export async function rollupStep(env: Env, force: boolean): Promise<number> {
  const now = Date.now();
  const state = await readState(env);
  const today = utcDay(now);
  const writesToday = state.writes_day === today ? state.writes : 0;
  if (writesToday >= num(env.ROLLUP_DAILY_WRITES, 60_000)) return 0;
  const running = state.attempt_at > state.last_step;
  if (running && now - state.attempt_at < LEASE_MS) return -1;

  const all = await months(env);
  let month = state.cur_month;
  if (month === '') {
    if (!all.length) return 0;
    month = all[0];
  }

  const candidates = all.includes(month)
    ? (await env.RAW.prepare(`SELECT id, rcv, length(body) AS n FROM ${table(month)} WHERE id > ? ORDER BY id LIMIT 400`).bind(month === state.cur_month ? state.cur_id : 0).all<{ id: number; rcv: number; n: number }>()).results
    : [];
  const fromId = month === state.cur_month ? state.cur_id : 0;

  if (!candidates.length) {
    const later = all.find((m) => m > month);
    if (later) {
      // This month is done: on to the next one.
      await guardedState(env, state, { cur_month: later, cur_id: 0 });
      return 0;
    }
    if (state.run_done !== 0 || state.cur_month !== month) await guardedState(env, state, { cur_month: month, cur_id: fromId, run_done: 0 });
    return 0;
  }
  if (!force) {
    const lag = num(env.ROLLUP_LAG_MINUTES, 10) * 60_000;
    const later = all.some((m) => m > month);
    if (candidates[0].rcv > now - lag && candidates.length < 300 && !later) return 0;
  }

  // How much this step reads, and whether the last step at this place died.
  let stepBytes = Math.max(MIN_STEP_BYTES, state.step_bytes);
  let attempts = 0;
  if (running && state.attempt_month === month && state.attempt_id === fromId) {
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
    console.error('rollup: skipping batch', month + ':' + lastId);
    await guardedState(env, state, { cur_month: month, cur_id: lastId, skipped: state.skipped + 1, step_bytes: stepBytes, attempts: 0 });
    return 1;
  }
  await env.DB.prepare('UPDATE rollup_state SET attempt_month = ?, attempt_id = ?, attempt_at = ?, attempts = ?, step_bytes = ? WHERE id = 1').bind(month, fromId, now, attempts, stepBytes).run();

  const rows = (await env.RAW.prepare(`SELECT id, rcv, body FROM ${table(month)} WHERE id > ? AND id <= ? ORDER BY id`).bind(fromId, lastId).all<{ id: number; rcv: number; body: ArrayBuffer | number[] }>()).results;
  const batches: { ref: string; b: StoredBatch }[] = [];
  for (const row of rows) {
    try {
      batches.push({ ref: month + ':' + row.id, b: JSON.parse(await gunzip(row.body)) as StoredBatch });
    } catch (error) {
      console.error('rollup: unreadable batch', month + ':' + row.id, String(error));
    }
  }

  const written = await summariseBatches(env, batches, state, {
    month,
    fromId,
    lastId,
    bytes,
    // A step that went through reads a little more next time.
    stepBytes: attempts ? stepBytes : Math.min(MAX_STEP_BYTES, Math.max(stepBytes, Math.floor(stepBytes * 1.25))),
    writesToday,
    today,
    now,
  });
  return written === null ? -1 : rows.length;
}

/** Moves the cursor (and other state) if it is still where $state says; else nothing. */
async function guardedState(env: Env, state: StateRow, change: Partial<StateRow>): Promise<boolean> {
  const next = { ...state, ...change };
  try {
    await env.DB.prepare(
      `UPDATE rollup_state SET ok = CASE WHEN cur_month = ?1 AND cur_id = ?2 THEN 1 ELSE 0 END,
         cur_month = ?3, cur_id = ?4, run_done = ?5, skipped = ?6, step_bytes = ?7, attempts = ?8, last_step = ?9 WHERE id = 1`,
    )
      .bind(state.cur_month, state.cur_id, next.cur_month, next.cur_id, next.run_done, next.skipped, next.step_bytes, next.attempts, Date.now())
      .run();
    return true;
  } catch {
    return false;
  }
}

/* ------------------------------------------------------------ the work */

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

function normMessage(raw: unknown, b: StoredBatch): Msg | null {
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

function infoOf(ref: string, b: StoredBatch): BatchInfo {
  const vid = typeof b.vid === 'string' && /^[A-Za-z0-9-]{16,64}$/.test(b.vid) ? b.vid.toLowerCase() : '';
  const fp = vid || 'anon-' + hash32(b.ip + '|' + b.ua);
  const agent: Agent = b.ag ? { ...b.ag, bot: b.ag.device === 'Bot' } : parseAgent(b.ua || '');
  const ctx = b.ctx ?? {};
  const env = (ctx.env && typeof ctx.env === 'object' ? ctx.env : {}) as Record<string, unknown>;
  const geo = (b.geo ?? {}) as Record<string, unknown>;
  const sr = typeof ctx.sr === 'string' && /^\d{1,5}x\d{1,5}$/.test(ctx.sr) ? ctx.sr : '';
  const lang = typeof ctx.lang === 'string' ? ctx.lang.replace(/[^A-Za-z0-9-]/g, '').slice(0, 10) : '';
  return {
    ref,
    fp,
    ip: b.ip,
    agent,
    bot: agent.bot || env.wd === true,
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
    },
  };
}

interface StepPlan {
  month: string;
  fromId: number;
  lastId: number;
  bytes: number;
  stepBytes: number;
  writesToday: number;
  today: string;
  now: number;
}

/**
 * Adds $batches to the summaries and moves the cursor, in one transaction.
 * Returns the rows written, or null when another step moved the cursor first.
 */
async function summariseBatches(env: Env, batches: { ref: string; b: StoredBatch }[], state: StateRow, plan: StepPlan): Promise<number | null> {
  const offset = offsetMinutes(env);
  const vocab: Vocab = await getVocab(env);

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

  /* ---- 2. what the summaries already know of these visits, visitors and chats */
  const sids = [...bySession.keys()];
  const loaded = new Map<string, { day: string; st: St; b: string[] }>();
  for (const row of await inJson<{ sid: string; day: string; st: string; b: string }>(env, 'SELECT sid, day, st, b FROM sessions WHERE sid IN (SELECT value FROM json_each(?))', sids)) {
    try {
      loaded.set(row.sid, { day: row.day, st: JSON.parse(row.st) as St, b: JSON.parse(row.b) as string[] });
    } catch {
      /* unreadable state: the visit starts over */
    }
  }
  const newSids = sids.filter((sid) => !loaded.has(sid));
  for (const group of bySession.values()) group.events.sort((a, b) => a.at - b.at);
  newSids.sort((a, b) => bySession.get(a)!.events[0].at - bySession.get(b)!.events[0].at);

  const fps = [...new Set(newSids.map((sid) => bySession.get(sid)!.info.fp))];
  const visitors = new Map<string, { first_day: string; last_day: string; sessions: number }>();
  for (const row of await inJson<{ fp: string; first_day: string; last_day: string; sessions: number }>(env, 'SELECT fp, first_day, last_day, sessions FROM visitors WHERE fp IN (SELECT value FROM json_each(?))', fps)) {
    visitors.set(row.fp, row);
  }
  const pairs = [...new Set(newSids.map((sid) => dayOf(bySession.get(sid)!.events[0].at, offset) + '|' + hash53(bySession.get(sid)!.info.fp)))].map((k) => {
    const [day, vkey] = k.split('|');
    return [day, Number(vkey)];
  });
  const visitorDays = new Set<string>();
  for (const row of await inJson<{ day: string; vkey: number }>(env, 'SELECT day, vkey FROM visitor_days WHERE (day, vkey) IN (SELECT value ->> 0, value ->> 1 FROM json_each(?))', pairs)) {
    visitorDays.add(row.day + '|' + row.vkey);
  }
  const chatIds = [...byChat.keys()];
  const chats = new Map<string, ChatRow>();
  for (const row of await inJson<Omit<ChatRow, 'msgs'> & { msgs: string }>(env, 'SELECT * FROM chats WHERE chat_id IN (SELECT value FROM json_each(?))', chatIds)) {
    let msgs: ChatRow['msgs'] = [];
    try {
      msgs = JSON.parse(row.msgs);
    } catch {
      msgs = [];
    }
    chats.set(row.chat_id, { ...row, msgs });
  }

  /* ---- 3. apply */
  const counts = new Map<string, number>();
  const add = (metric: string, day: string, dim: string, n = 1) => {
    if (!n) return;
    const key = metric + '\u0001' + day + '\u0001' + clip(dim.trim(), 191);
    counts.set(key, (counts.get(key) ?? 0) + n);
  };
  const sessionRows: Record<string, unknown>[] = [];
  const visitorRows = new Map<string, { fp: string; vkey: number; first_day: string; last_day: string; sessions: number }>();
  const visitorDayRows: Record<string, unknown>[] = [];
  let newSessions = 0;

  for (const sid of [...newSids, ...sids.filter((s) => loaded.has(s))]) {
    const group = bySession.get(sid)!;
    const old = loaded.get(sid);
    let st: St;
    let day: string;
    const refs = old ? old.b : [];
    if (old) {
      st = old.st;
      day = old.day;
      for (const [metric, dim, n] of contribution(st, vocab.base, offset)) add(metric, day, dim, -n);
    } else {
      const fp = group.info.fp;
      const first = group.events[0];
      day = dayOf(first.at, offset);
      const known = visitors.get(fp);
      st = newState(first, group.info.who, !!known);
      newSessions++;
      // The visitor, and their day.
      const vkey = hash53(fp);
      const v = visitorRows.get(fp) ?? { fp, vkey, first_day: known?.first_day ?? day, last_day: day, sessions: 0 };
      v.sessions++;
      if (day < v.first_day) v.first_day = day;
      if (day > v.last_day) v.last_day = day;
      visitorRows.set(fp, v);
      visitors.set(fp, { first_day: v.first_day, last_day: v.last_day, sessions: (known?.sessions ?? 0) + v.sessions });
      const dayKey = day + '|' + vkey;
      const isNew = !known || known.first_day >= day;
      if (!visitorDays.has(dayKey)) {
        visitorDays.add(dayKey);
        add('visitors', day, '');
        if (isNew) add('new_visitors', day, '');
      }
      const w = group.info.who;
      visitorDayRows.push({ day, vkey, fp, is_new: isNew ? 1 : 0, sessions: 1, country: w.co, city: w.ci, device_type: w.dv, browser: w.br, os: w.os, screen: w.scr, lang: w.lang, network: w.net });
    }
    // Fill in what a first batch could not say.
    for (const key of ['co', 'ci', 'lang', 'net'] as const) if (!st[key] && group.info.who[key]) st[key] = group.info.who[key];
    for (const ev of group.events) {
      if (seenBefore(st, ev.id)) continue;
      apply(st, ev, vocab, offset, add);
    }
    for (const [metric, dim, n] of contribution(st, vocab.base, offset)) add(metric, day, dim, n);
    for (const ref of group.refs) if (!refs.includes(ref) && refs.length < MAX_REFS) refs.push(ref);
    const m = summarize(st, vocab.base);
    sessionRows.push({
      sid,
      day,
      started: st.first,
      fp: group.info.fp,
      vkey: hash53(group.info.fp),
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
      device_type: st.dv,
      browser: st.br,
      os: st.os,
      is_returning: st.ret,
      engaged: m.engaged ? 1 : 0,
      stage: m.stage,
      outcome: m.outcome,
      b: JSON.stringify(refs),
      st: JSON.stringify(st),
    });
  }

  let newChats = 0;
  const chatRows: ChatRow[] = [];
  for (const [chatId, items] of byChat) {
    items.sort((a, b) => a.msg.at - b.msg.at);
    let chat = chats.get(chatId);
    const owner = chat ? chat.fp : items[0].info.fp;
    const mine = items.filter((item) => item.info.fp === owner);
    if (!mine.length) continue;
    if (!chat) {
      const first = mine[0];
      const w = first.info.who;
      chat = {
        chat_id: chatId,
        fp: owner,
        sid: first.msg.sid,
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
        msgs: [],
      };
      newChats++;
      add('bot_chat', chat.day, '');
    }
    const have = new Set(chat.msgs.map((m) => m.id));
    let changed = false;
    for (const { msg } of mine) {
      if (have.has(msg.id)) continue;
      have.add(msg.id);
      changed = true;
      const day = dayOf(msg.at, offset);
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
      });
      if (msg.role === 'user') {
        chat.questions++;
        add('bot_user', day, '');
      } else {
        chat.answers++;
        add('bot_answer', day, msg.outcome);
        if (msg.outcome === 'ok' && msg.model) add('bot_model', day, msg.model);
        if (msg.outcome === 'error') chat.error = 1;
      }
      if (msg.web) {
        chat.web = 1;
        if (msg.role === 'bot') add('bot_web', day, '');
      }
      if (msg.role === 'bot' && msg.model) chat.model = msg.model;
      if (chat.title === '' && msg.title !== '') chat.title = msg.title;
      if (chat.title === '' && msg.role === 'user') chat.title = clip(msg.text.replace(/\s+/g, ' ').trim(), 60);
      if (msg.at < chat.started) chat.started = msg.at;
      if (msg.at > chat.last_at) chat.last_at = msg.at;
    }
    if (!changed) continue;
    chat.msgs.sort((a, b) => a.at - b.at);
    chatRows.push(chat);
  }

  /* ---- 4. write, in one transaction, the cursor first */
  const daily = [...counts].filter(([, n]) => n !== 0).map(([key, n]) => [...key.split('\u0001'), n]);
  const visitorList = [...visitorRows.values()];
  // Rows written, as SQLite counts them: each row, and each index entry it touches.
  const estimate = 2 + daily.length + sessionRows.length + newSessions + visitorList.length + visitorDayRows.length + chatRows.length * 2 + newChats + 1;
  const statements: SqlStatement[] = [
    env.DB.prepare(
      `UPDATE rollup_state SET ok = CASE WHEN cur_month = ?1 AND cur_id = ?2 THEN 1 ELSE 0 END,
         cur_month = ?3, cur_id = ?4, step_bytes = ?5, attempts = 0, last_step = ?6, writes_day = ?7, writes = ?8,
         batches = batches + ?9, run_done = run_done + ?9 WHERE id = 1`,
    ).bind(state.cur_month, state.cur_id, plan.month, plan.lastId, plan.stepBytes, plan.now, plan.today, plan.writesToday + estimate, batches.length),
    env.DB.prepare('INSERT INTO raw_months (month, batches, bytes) VALUES (?, ?, ?) ON CONFLICT (month) DO UPDATE SET batches = batches + excluded.batches, bytes = bytes + excluded.bytes').bind(
      plan.month,
      batches.length,
      plan.bytes,
    ),
  ];
  if (daily.length) {
    statements.push(
      env.DB.prepare(
        `INSERT INTO stats_daily (metric, day, dim, value)
         SELECT value ->> 0, value ->> 1, value ->> 2, MAX(0, value ->> 3) FROM json_each(?) WHERE 1
         ON CONFLICT (metric, day, dim) DO UPDATE SET value = MAX(0, value + excluded.value)`,
      ).bind(JSON.stringify(daily)),
    );
  }
  if (sessionRows.length) {
    statements.push(
      env.DB.prepare(
        `INSERT INTO sessions (sid, day, started, fp, vkey, seconds, pages, events, entry_page, exit_page, path, channel, referrer_host, campaign,
           country, city, device_type, browser, os, is_returning, engaged, stage, outcome, b, st)
         SELECT j.value ->> '$.sid', j.value ->> '$.day', j.value ->> '$.started', j.value ->> '$.fp', j.value ->> '$.vkey', j.value ->> '$.seconds',
           j.value ->> '$.pages', j.value ->> '$.events', j.value ->> '$.entry_page', j.value ->> '$.exit_page', j.value ->> '$.path', j.value ->> '$.channel',
           j.value ->> '$.referrer_host', j.value ->> '$.campaign', j.value ->> '$.country', j.value ->> '$.city', j.value ->> '$.device_type',
           j.value ->> '$.browser', j.value ->> '$.os', j.value ->> '$.is_returning', j.value ->> '$.engaged', j.value ->> '$.stage', j.value ->> '$.outcome',
           j.value ->> '$.b', j.value ->> '$.st'
         FROM json_each(?) j WHERE 1
         ON CONFLICT (sid) DO UPDATE SET seconds = excluded.seconds, pages = excluded.pages, events = excluded.events, entry_page = excluded.entry_page,
           exit_page = excluded.exit_page, path = excluded.path, channel = excluded.channel, referrer_host = excluded.referrer_host,
           campaign = excluded.campaign, country = excluded.country, city = excluded.city, outcome = excluded.outcome, engaged = excluded.engaged,
           stage = excluded.stage, b = excluded.b, st = excluded.st`,
      ).bind(JSON.stringify(sessionRows)),
    );
  }
  if (visitorList.length) {
    statements.push(
      env.DB.prepare(
        `INSERT INTO visitors (fp, vkey, first_day, last_day, sessions)
         SELECT j.value ->> '$.fp', j.value ->> '$.vkey', j.value ->> '$.first_day', j.value ->> '$.last_day', j.value ->> '$.sessions' FROM json_each(?) j WHERE 1
         ON CONFLICT (fp) DO UPDATE SET first_day = MIN(first_day, excluded.first_day), last_day = MAX(last_day, excluded.last_day), sessions = sessions + excluded.sessions`,
      ).bind(JSON.stringify(visitorList)),
    );
  }
  if (visitorDayRows.length) {
    statements.push(
      env.DB.prepare(
        `INSERT INTO visitor_days (day, vkey, fp, is_new, sessions, country, city, device_type, browser, os, screen, lang, network)
         SELECT j.value ->> '$.day', j.value ->> '$.vkey', j.value ->> '$.fp', j.value ->> '$.is_new', j.value ->> '$.sessions', j.value ->> '$.country',
           j.value ->> '$.city', j.value ->> '$.device_type', j.value ->> '$.browser', j.value ->> '$.os', j.value ->> '$.screen', j.value ->> '$.lang',
           j.value ->> '$.network'
         FROM json_each(?) j WHERE 1
         ON CONFLICT (day, vkey) DO UPDATE SET sessions = sessions + excluded.sessions`,
      ).bind(JSON.stringify(visitorDayRows)),
    );
  }
  if (chatRows.length) {
    statements.push(
      env.DB.prepare(
        `INSERT INTO chats (chat_id, fp, sid, day, title, started, last_at, country, city, device_type, browser, os, questions, answers, error, web, model, msgs)
         SELECT j.value ->> '$.chat_id', j.value ->> '$.fp', j.value ->> '$.sid', j.value ->> '$.day', j.value ->> '$.title', j.value ->> '$.started',
           j.value ->> '$.last_at', j.value ->> '$.country', j.value ->> '$.city', j.value ->> '$.device_type', j.value ->> '$.browser', j.value ->> '$.os',
           j.value ->> '$.questions', j.value ->> '$.answers', j.value ->> '$.error', j.value ->> '$.web', j.value ->> '$.model', j.value ->> '$.msgs'
         FROM json_each(?) j WHERE 1
         ON CONFLICT (chat_id) DO UPDATE SET title = excluded.title, started = excluded.started, last_at = excluded.last_at, questions = excluded.questions,
           answers = excluded.answers, error = excluded.error, web = excluded.web, model = excluded.model, msgs = excluded.msgs`,
      ).bind(JSON.stringify(chatRows.map((c) => ({ ...c, msgs: JSON.stringify(c.msgs) })))),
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

/** Rows WHERE x IN (a JSON list): one bound parameter however long the list. */
async function inJson<T>(env: Env, sql: string, list: unknown[]): Promise<T[]> {
  if (!list.length) return [];
  const out: T[] = [];
  // Keep each parameter well under SQLite's limits.
  for (let i = 0; i < list.length; i += 500) {
    out.push(...(await env.DB.prepare(sql).bind(JSON.stringify(list.slice(i, i + 500))).all<T>()).results);
  }
  return out;
}

/* ------------------------------------------------------------ rebuild */

/**
 * Forgets every summary and starts again from the first raw batch kept. Tables
 * are dropped and made again (no row writes). Months already dropped from the
 * raw history cannot be summarised again: their visits are lost to a rebuild.
 */
export async function rebuild(env: Env): Promise<void> {
  await env.DB.batch([
    env.DB.prepare('DROP TABLE IF EXISTS stats_daily'),
    env.DB.prepare('DROP TABLE IF EXISTS sessions'),
    env.DB.prepare('DROP TABLE IF EXISTS visitors'),
    env.DB.prepare('DROP TABLE IF EXISTS visitor_days'),
    env.DB.prepare('DROP TABLE IF EXISTS chats'),
    ...SUMMARY_TABLES.map((sql) => env.DB.prepare(sql)),
    env.DB.prepare(
      "UPDATE rollup_state SET cur_month = '', cur_id = 0, attempt_month = '', attempt_id = -1, attempt_at = 0, attempts = 0, run_done = 0, batches = 0, skipped = 0, last_step = 0, ok = 1 WHERE id = 1",
    ),
    env.DB.prepare('UPDATE raw_months SET batches = 0, bytes = 0 WHERE dropped = 0'),
  ]);
  // Messages count per day is kept with the messages themselves: put it back.
  await env.DB.prepare(
    `INSERT INTO stats_daily (metric, day, dim, value)
     SELECT 'contact', strftime('%Y-%m-%d', created / 1000 + ?, 'unixepoch'), '', COUNT(*) FROM messages WHERE 1 GROUP BY 2
     ON CONFLICT (metric, day, dim) DO UPDATE SET value = excluded.value`,
  )
    .bind(offsetMinutes(env) * 60)
    .run();
}

/** The summary tables as migrations/main/0001_init.sql makes them (keep the two in step). */
const SUMMARY_TABLES = [
  `CREATE TABLE stats_daily (metric TEXT NOT NULL, day TEXT NOT NULL, dim TEXT NOT NULL DEFAULT '', value INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (metric, day, dim)) WITHOUT ROWID`,
  `CREATE TABLE sessions (sid TEXT PRIMARY KEY, day TEXT NOT NULL, started INTEGER NOT NULL, fp TEXT NOT NULL, vkey INTEGER NOT NULL,
    seconds INTEGER NOT NULL DEFAULT 0, pages INTEGER NOT NULL DEFAULT 0, events INTEGER NOT NULL DEFAULT 0, entry_page TEXT NOT NULL DEFAULT '',
    exit_page TEXT NOT NULL DEFAULT '', path TEXT NOT NULL DEFAULT '[]', channel TEXT NOT NULL DEFAULT 'Direct', referrer_host TEXT NOT NULL DEFAULT '',
    campaign TEXT NOT NULL DEFAULT '', country TEXT NOT NULL DEFAULT '', city TEXT NOT NULL DEFAULT '', device_type TEXT NOT NULL DEFAULT '',
    browser TEXT NOT NULL DEFAULT '', os TEXT NOT NULL DEFAULT '', is_returning INTEGER NOT NULL DEFAULT 0, engaged INTEGER NOT NULL DEFAULT 0,
    stage INTEGER NOT NULL DEFAULT 0, outcome TEXT NOT NULL DEFAULT '', b TEXT NOT NULL DEFAULT '[]', st TEXT NOT NULL DEFAULT '{}') WITHOUT ROWID`,
  `CREATE INDEX sessions_day ON sessions (day, started)`,
  `CREATE TABLE visitors (fp TEXT PRIMARY KEY, vkey INTEGER NOT NULL, first_day TEXT NOT NULL, last_day TEXT NOT NULL, sessions INTEGER NOT NULL DEFAULT 0) WITHOUT ROWID`,
  `CREATE TABLE visitor_days (day TEXT NOT NULL, vkey INTEGER NOT NULL, fp TEXT NOT NULL, is_new INTEGER NOT NULL DEFAULT 0, sessions INTEGER NOT NULL DEFAULT 0,
    country TEXT NOT NULL DEFAULT '', city TEXT NOT NULL DEFAULT '', device_type TEXT NOT NULL DEFAULT '', browser TEXT NOT NULL DEFAULT '',
    os TEXT NOT NULL DEFAULT '', screen TEXT NOT NULL DEFAULT '', lang TEXT NOT NULL DEFAULT '', network TEXT NOT NULL DEFAULT '', PRIMARY KEY (day, vkey)) WITHOUT ROWID`,
  `CREATE TABLE chats (chat_id TEXT PRIMARY KEY, fp TEXT NOT NULL, sid TEXT, day TEXT NOT NULL, title TEXT NOT NULL DEFAULT '', started INTEGER NOT NULL,
    last_at INTEGER NOT NULL, country TEXT NOT NULL DEFAULT '', city TEXT NOT NULL DEFAULT '', device_type TEXT NOT NULL DEFAULT '', browser TEXT NOT NULL DEFAULT '',
    os TEXT NOT NULL DEFAULT '', questions INTEGER NOT NULL DEFAULT 0, answers INTEGER NOT NULL DEFAULT 0, error INTEGER NOT NULL DEFAULT 0,
    web INTEGER NOT NULL DEFAULT 0, model TEXT NOT NULL DEFAULT '', msgs TEXT NOT NULL DEFAULT '[]') WITHOUT ROWID`,
  `CREATE INDEX chats_last ON chats (last_at)`,
  `CREATE INDEX chats_sid ON chats (sid)`,
];
