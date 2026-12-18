/**
 * SyncBot conversations, visits and the recent visits for the admin (1.10's
 * admin/lib/Conversations.php), read from the archive:
 *   - conversations from A1's chats, paged by (last_at, chat_id); the first
 *     page also shows what visitors said since the last summary run, read
 *     straight from the raw batches that carry SyncBot messages (k = 1), so a
 *     conversation is here the moment it happens;
 *   - a visit from its newest record in the v_ tables, its steps from its raw batches.
 */

import type { Env } from '../env';
import { offsetMinutes } from '../env';
import { archive, parts, readRefs, tableOf, visitTables } from '../archive';
import { addDays, dayOf, dayStart, gunzip, monthOf, nextMonth } from '../lib/util';
import { parseAgent } from '../lib/agent';
import type { StoredBatch } from '../collect';
import { addMessages, chatFromRow, infoOf, normMessage, type BatchInfo, type ChatMsg, type ChatRow, type Msg, type VisitRecord, type VisitRow } from '../rollup/rollup';
import type { Recent } from './dashboard';

const PAGE = 40;
/** Raw batches with SyncBot messages read for the newest conversations, at most. */
const PENDING_ROWS = 200;

export interface ChatListItem {
  chat_id: string;
  title: string;
  fp: string;
  sid: string | null;
  vm: string;
  device_type: string;
  browser: string;
  country: string;
  city: string;
  started: number;
  last_at: number;
  questions: number;
  model: string;
  web: number;
  error: number;
  returning_visitor: number;
  channel: string | null;
  /** Not summarised yet: read from the newest raw batches */
  fresh?: boolean;
}

export interface ChatThread extends ChatListItem {
  os: string;
  msgs: (ChatMsg & { x?: { sources?: { title: string; url: string }[]; followups?: string[] } })[];
}

async function committedStep(env: Env): Promise<{ cur_month: string; cur_part: number; cur_id: number; step_no: number }> {
  return (
    (await env.DB.prepare('SELECT cur_month, cur_part, cur_id, step_no FROM rollup_state WHERE id = 1').first<{ cur_month: string; cur_part: number; cur_id: number; step_no: number }>()) ?? {
      cur_month: '',
      cur_part: 1,
      cur_id: 0,
      step_no: 0,
    }
  );
}

/** Conversations with messages the summaries have not read yet, as they will be once read. */
async function pendingChats(env: Env): Promise<Map<string, ChatRow>> {
  const state = await committedStep(env);
  const list = (await parts(env)).parts
    .filter((p) => p.kind === 'raw' && (state.cur_month === '' || p.month > state.cur_month || (p.month === state.cur_month && p.part >= state.cur_part)))
    .sort((a, b) => (a.month < b.month ? -1 : a.month > b.month ? 1 : a.part - b.part));
  const byChat = new Map<string, { msg: Msg; info: BatchInfo }[]>();
  let read = 0;
  for (const p of list) {
    if (read >= PENDING_ROWS) break;
    const db = archive(env, p.db);
    if (!db) continue;
    const from = p.month === state.cur_month && p.part === state.cur_part ? state.cur_id : 0;
    let rows: { id: number; body: ArrayBuffer | number[] }[] = [];
    try {
      rows = (await db.prepare(`SELECT id, body FROM ${tableOf('raw', p.month)} WHERE id > ? AND k = 1 ORDER BY id DESC LIMIT ?`).bind(from, PENDING_ROWS - read).all<{ id: number; body: ArrayBuffer | number[] }>())
        .results;
    } catch {
      continue; // a table from before k, or not made yet
    }
    read += rows.length;
    for (const row of rows) {
      let b: StoredBatch;
      try {
        b = JSON.parse(await gunzip(row.body));
      } catch {
        continue;
      }
      const info = infoOf(`${p.month}:${p.part}:${row.id}`, b);
      for (const raw of Array.isArray(b.m) ? b.m : []) {
        const msg = normMessage(raw, b);
        if (!msg) continue;
        if (!byChat.has(msg.chat)) byChat.set(msg.chat, []);
        byChat.get(msg.chat)!.push({ msg, info });
      }
    }
  }
  const out = new Map<string, ChatRow>();
  if (!byChat.size) return out;
  const stored = new Map<string, ChatRow>();
  const ids = [...byChat.keys()];
  for (const row of (await env.A1.prepare('SELECT * FROM chats WHERE chat_id IN (SELECT value FROM json_each(?))').bind(JSON.stringify(ids)).all<Record<string, any>>()).results) {
    stored.set(row.chat_id, chatFromRow(row, state.step_no));
  }
  const offset = offsetMinutes(env);
  for (const [id, items] of byChat) {
    const { chat, changed } = addMessages(stored.get(id), id, items, offset, state.step_no + 1);
    if (chat && changed) out.set(id, chat);
  }
  return out;
}

function matches(c: ChatRow, since: number | null, query: string, filter: string): boolean {
  if (since !== null && c.last_at < since) return false;
  if (filter === 'web' && !c.web) return false;
  if (filter === 'error' && !c.error) return false;
  if (filter === 'returning' && !c.returning_visitor) return false;
  if (query !== '') {
    const q = query.toLowerCase();
    if (!c.title.toLowerCase().includes(q) && !c.msgs.some((m) => m.t.toLowerCase().includes(q))) return false;
  }
  return true;
}

function item(c: ChatRow, fresh: boolean): ChatListItem {
  return {
    chat_id: c.chat_id,
    title: c.title,
    fp: c.fp,
    sid: c.sid,
    vm: c.vm,
    device_type: c.device_type,
    browser: c.browser,
    country: c.country,
    city: c.city,
    started: c.started,
    last_at: c.last_at,
    questions: c.questions,
    model: c.model,
    web: c.web,
    error: c.error,
    returning_visitor: c.returning_visitor,
    channel: c.channel || null,
    ...(fresh ? { fresh: true } : {}),
  };
}

export async function listChats(env: Env, days: number, query: string, filter: string, before: string): Promise<{ chats: ChatListItem[]; next: string | null }> {
  const where: string[] = [];
  const params: unknown[] = [];
  let since: number | null = null;
  if (days > 0) {
    const offset = offsetMinutes(env);
    since = dayStart(addDays(dayOf(Date.now(), offset), -(days - 1)), offset);
    where.push('c.last_at >= ?');
    params.push(since);
  }
  const cursor = /^(\d+)\|([A-Za-z0-9_-]{1,24})$/.exec(before);
  if (cursor) {
    where.push('(c.last_at < ? OR (c.last_at = ? AND c.chat_id < ?))');
    params.push(Number(cursor[1]), Number(cursor[1]), cursor[2]);
  }
  if (filter === 'web') where.push('c.web = 1');
  else if (filter === 'error') where.push('c.error = 1');
  else if (filter === 'returning') where.push('c.returning_visitor = 1');
  const q = query.trim().slice(0, 100);
  if (q !== '') {
    const like = '%' + q.replace(/[\\%_]/g, (c) => '\\' + c) + '%';
    where.push("(c.title LIKE ? ESCAPE '\\' OR c.msgs LIKE ? ESCAPE '\\')");
    params.push(like, like);
  }
  params.push(PAGE + 1);
  let rows = (
    await env.A1.prepare(
      `SELECT c.chat_id, c.title, c.fp, c.sid, c.vm, c.device_type, c.browser, c.country, c.city, c.started, c.last_at, c.questions, c.model, c.web, c.error,
         c.returning_visitor, c.channel
       FROM chats c ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
       ORDER BY c.last_at DESC, c.chat_id DESC LIMIT ?`,
    )
      .bind(...params)
      .all<ChatListItem>()
  ).results;
  if (!cursor) {
    // The newest conversations, not summarised yet, on the first page.
    const fresh = await pendingChats(env);
    if (fresh.size) {
      rows = rows.filter((r) => !fresh.has(r.chat_id));
      for (const c of fresh.values()) if (matches(c, since, q, filter)) rows.push(item(c, true));
      rows.sort((a, b) => b.last_at - a.last_at || (a.chat_id < b.chat_id ? 1 : -1));
    }
  }
  let next: string | null = null;
  if (rows.length > PAGE) {
    rows = rows.slice(0, PAGE);
    const last = rows[rows.length - 1];
    next = last.last_at + '|' + last.chat_id;
  }
  for (const r of rows) r.channel = r.channel || null;
  return { chats: rows, next };
}

export async function chat(env: Env, id: string): Promise<ChatThread | null> {
  if (!/^[A-Za-z0-9_-]{1,24}$/.test(id)) return null;
  const state = await committedStep(env);
  const row = await env.A1.prepare('SELECT * FROM chats WHERE chat_id = ?').bind(id).first<Record<string, any>>();
  let c: ChatRow | null = row ? chatFromRow(row, state.step_no) : null;
  const fresh = (await pendingChats(env)).get(id);
  if (fresh) c = fresh;
  if (!c) return null;
  return { ...item(c, !!fresh), os: c.os, msgs: c.msgs as ChatThread['msgs'] };
}

/** Conversations active in the last $days days: the sidebar's count. */
export async function recentChats(env: Env, days: number): Promise<number> {
  const offset = offsetMinutes(env);
  const since = dayStart(addDays(dayOf(Date.now(), offset), -(days - 1)), offset);
  const row = await env.A1.prepare('SELECT COUNT(*) AS n FROM chats WHERE last_at >= ?').bind(since).first<{ n: number }>();
  return row?.n ?? 0;
}

/* ------------------------------------------------------------------ visits */

async function decode(body: ArrayBuffer | number[]): Promise<VisitRecord[]> {
  const out: VisitRecord[] = [];
  for (const line of (await gunzip(body)).split('\n')) {
    if (!line) continue;
    try {
      out.push(JSON.parse(line));
    } catch {
      /* skip */
    }
  }
  return out;
}

function prevMonth(month: string): string {
  const y = Number(month.slice(0, 4));
  const m = Number(month.slice(4));
  return m === 1 ? `${y - 1}12` : `${y}${String(m - 1).padStart(2, '0')}`;
}

/** The newest visits, from the newest visit records. */
export async function recentVisits(env: Env, limit: number): Promise<Recent[]> {
  const { step_no } = await committedStep(env);
  const now = monthOf(Date.now());
  const best = new Map<string, { rec: VisitRecord; step: number; month: string }>();
  for (const month of [now, prevMonth(now)]) {
    const tables = (await visitTables(env, [month])).reverse();
    for (const t of tables) {
      let rows: { step: number; body: ArrayBuffer | number[] }[] = [];
      try {
        rows = (await t.db.prepare(`SELECT step, body FROM ${tableOf('visits', month)} WHERE step <= ? ORDER BY id DESC LIMIT 4`).bind(step_no).all<{ step: number; body: ArrayBuffer | number[] }>()).results;
      } catch {
        continue;
      }
      for (const row of rows) {
        for (const rec of await decode(row.body)) {
          const have = best.get(rec.row.sid);
          if (!have || row.step > have.step) best.set(rec.row.sid, { rec, step: row.step, month });
        }
      }
    }
    if (best.size >= limit) break;
  }
  return [...best.values()]
    .sort((a, b) => b.rec.row.started - a.rec.row.started)
    .slice(0, limit)
    .map(({ rec, month }) => {
      const r = rec.row;
      let path: string[] = [];
      try {
        path = JSON.parse(r.path);
      } catch {
        path = [];
      }
      return {
        sid: r.sid,
        m: month,
        fp: r.fp,
        started: r.started,
        seconds: r.seconds,
        path,
        channel: r.channel,
        referrer_host: r.referrer_host,
        country: r.country,
        city: r.city,
        device_type: r.device_type,
        is_returning: r.is_returning,
        stage: r.stage,
        outcome: r.outcome,
      };
    });
}

export interface VisitStep {
  at: number;
  pg: string;
  f: string;
  a: string;
  x: string;
  path: string;
  v: number | null;
  d: Record<string, unknown> | null;
}

export interface Visit {
  sid: string;
  summary: VisitRow | null;
  steps: VisitStep[];
  /** What the visit's batches say about the place, device and network */
  facts: Record<string, string>;
  chats: { chat_id: string; title: string; started: number }[];
  /** Some batches are gone (their month was let go) */
  missing: boolean;
}

/** One visit: its newest record, every step from its raw batches, and its chats. */
export async function visit(env: Env, key: string, monthHint: string): Promise<Visit | null> {
  const sid = key.replace(/^s:/, '');
  if (!/^[A-Za-z0-9_-]{8,40}$/.test(sid)) return null;
  const { step_no } = await committedStep(env);
  const now = monthOf(Date.now());
  const months = /^\d{6}$/.test(monthHint) ? [monthHint, nextMonth(monthHint)].filter((m) => m <= now) : [now, prevMonth(now), prevMonth(prevMonth(now))];
  let found: { rec: VisitRecord; step: number } | null = null;
  for (const t of await visitTables(env, months)) {
    let row: { step: number; body: ArrayBuffer | number[] } | null = null;
    try {
      row = await t.db
        .prepare(`SELECT step, body FROM ${tableOf('visits', t.month)} WHERE instr(sids, ?) > 0 AND step <= ? ORDER BY id DESC LIMIT 1`)
        .bind(',' + sid + ',', step_no)
        .first<{ step: number; body: ArrayBuffer | number[] }>();
    } catch {
      row = null;
    }
    if (!row || (found && found.step >= row.step)) continue;
    const rec = (await decode(row.body)).find((r) => r.row.sid === sid);
    if (rec) found = { rec, step: row.step };
  }
  if (!found) return null;
  const { rec } = found;
  const raw = await readRefs(env, rec.refs);
  const steps: VisitStep[] = [];
  const facts: Record<string, string> = {};
  const seen = new Set<string>();
  for (const r of raw) {
    let b: StoredBatch;
    try {
      b = JSON.parse(await gunzip(r.body));
    } catch {
      continue;
    }
    if (!Object.keys(facts).length) Object.assign(facts, factsOf(b));
    for (const it of Array.isArray(b.e) ? b.e : []) {
      const e = it as Record<string, any>;
      if (!e || e.sid !== sid || typeof e.id !== 'string' || seen.has(e.id)) continue;
      seen.add(e.id);
      const age = b.sent !== null && typeof e.t === 'number' ? Math.max(0, Math.min(7 * 86_400_000, b.sent - e.t)) : 0;
      steps.push({
        at: b.rcv - age,
        pg: String(e.pg ?? ''),
        f: String(e.f ?? ''),
        a: String(e.a ?? ''),
        x: String(e.x ?? ''),
        path: typeof e.path === 'string' ? e.path : '',
        v: typeof e.v === 'number' ? e.v : null,
        d: e.d && typeof e.d === 'object' ? e.d : null,
      });
    }
  }
  steps.sort((a, b) => a.at - b.at);
  const chats = (await env.A1.prepare('SELECT chat_id, title, started FROM chats WHERE sid = ? ORDER BY started').bind(sid).all<{ chat_id: string; title: string; started: number }>()).results;
  return { sid, summary: rec.row, steps: steps.slice(0, 1000), facts, chats, missing: raw.length < rec.refs.length };
}

/** Place, device, network and browser settings, from a batch, as label => text. */
function factsOf(b: StoredBatch): Record<string, string> {
  const out: Record<string, string> = {};
  const geo = (b.geo ?? {}) as Record<string, any>;
  const ctx = (b.ctx ?? {}) as Record<string, any>;
  const env = (ctx.env ?? {}) as Record<string, any>;
  const agent = b.ag ?? parseAgent(b.ua || '');
  const place = [geo.ci, geo.rg, geo.co].filter(Boolean).join(', ');
  if (place) out.Place = place + (geo.po ? ' ' + geo.po : '');
  if (typeof geo.la === 'number' && typeof geo.lo === 'number') out.Coordinates = `${geo.la.toFixed(4)}, ${geo.lo.toFixed(4)}`;
  if (geo.cn) out.Continent = String(geo.cn) + (geo.eu ? ' · in the EU' : '');
  if (geo.org) out.Network = geo.org + (geo.asn ? ' (AS' + geo.asn + ')' : '');
  if (geo.colo) out['Served from'] = 'Edge location ' + geo.colo;
  if (b.ip) out.IP = b.ip;
  if (geo.tz || ctx.tz) out['Time zone'] = String(ctx.tz || geo.tz) + (geo.tz && ctx.tz && geo.tz !== ctx.tz ? ' (network says ' + geo.tz + ')' : '');
  out.Browser = [agent.browser, agent.version !== 'N/A' ? agent.version : ''].filter(Boolean).join(' ');
  out.System = agent.os + (agent.device ? ' · ' + agent.device : '');
  if (ctx.sr) out.Screen = String(ctx.sr) + (env.dpr ? ' @' + env.dpr + 'x' : '') + (ctx.cd ? ' · ' + ctx.cd + '-bit' : '');
  if (env.vw) out.Window = env.vw + 'x' + env.vh;
  if (ctx.lang) out.Language = String(ctx.lang) + (Array.isArray(env.langs) && env.langs.length > 1 ? ' (' + env.langs.join(', ') + ')' : '');
  if (env.mem || env.cpu) out.Hardware = [env.cpu ? env.cpu + ' cores' : '', env.mem ? env.mem + ' GB memory' : ''].filter(Boolean).join(' · ');
  if (env.net) out.Connection = String(env.net) + (env.dl ? ' · ' + env.dl + ' Mbps' : '') + (env.save ? ' · data saver' : '');
  const prefs = [env.scheme ? env.scheme + ' scheme' : '', env.motion === 'reduce' ? 'reduced motion' : '', env.touch ? 'touch screen' : ''].filter(Boolean);
  if (prefs.length) out.Preferences = prefs.join(' · ');
  if (b.hd?.dnt === '1' || b.hd?.gpc === '1') out.Privacy = [b.hd?.dnt === '1' ? 'Do Not Track' : '', b.hd?.gpc === '1' ? 'Global Privacy Control' : ''].filter(Boolean).join(' · ');
  if (b.ua) out['User agent'] = b.ua;
  return out;
}
