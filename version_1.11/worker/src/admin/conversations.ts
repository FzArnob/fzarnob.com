/**
 * SyncBot conversations for the admin: the list, one chat in full, and one
 * visit's steps (1.10's admin/lib/Conversations.php). Lists are paged by
 * (last_at, chat_id) along the chats_last index.
 */

import type { Env } from '../env';
import { offsetMinutes } from '../env';
import { addDays, dayOf, dayStart, gunzip } from '../lib/util';
import { readRefs } from '../raw';
import type { StoredBatch } from '../collect';
import { parseAgent } from '../lib/agent';

const PAGE = 40;

export interface ChatListItem {
  chat_id: string;
  title: string;
  fp: string;
  sid: string | null;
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
}

export async function listChats(env: Env, days: number, query: string, filter: string, before: string): Promise<{ chats: ChatListItem[]; next: string | null }> {
  const where: string[] = [];
  const params: unknown[] = [];
  if (days > 0) {
    const offset = offsetMinutes(env);
    where.push('c.last_at >= ?');
    params.push(dayStart(addDays(dayOf(Date.now(), offset), -(days - 1)), offset));
  }
  const cursor = /^(\d+)\|([A-Za-z0-9_-]{1,24})$/.exec(before);
  if (cursor) {
    where.push('(c.last_at < ? OR (c.last_at = ? AND c.chat_id < ?))');
    params.push(Number(cursor[1]), Number(cursor[1]), cursor[2]);
  }
  if (filter === 'web') where.push('c.web = 1');
  else if (filter === 'error') where.push('c.error = 1');
  else if (filter === 'returning') where.push('EXISTS (SELECT 1 FROM visitors v WHERE v.fp = c.fp AND v.first_day < c.day)');
  const q = query.trim().slice(0, 100);
  if (q !== '') {
    const like = '%' + q.replace(/[\\%_]/g, (c) => '\\' + c) + '%';
    where.push("(c.title LIKE ? ESCAPE '\\' OR c.msgs LIKE ? ESCAPE '\\')");
    params.push(like, like);
  }
  params.push(PAGE + 1);
  const rows = (
    await env.DB.prepare(
      `SELECT c.chat_id, c.title, c.fp, c.sid, c.device_type, c.browser, c.country, c.city, c.started, c.last_at, c.questions, c.model, c.web, c.error,
         EXISTS (SELECT 1 FROM visitors v WHERE v.fp = c.fp AND v.first_day < c.day) AS returning_visitor,
         (SELECT s.channel FROM sessions s WHERE s.sid = c.sid) AS channel
       FROM chats c ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
       ORDER BY c.last_at DESC, c.chat_id DESC LIMIT ?`,
    )
      .bind(...params)
      .all<ChatListItem>()
  ).results;
  let next: string | null = null;
  if (rows.length > PAGE) {
    rows.pop();
    const last = rows[rows.length - 1];
    next = last.last_at + '|' + last.chat_id;
  }
  return { chats: rows, next };
}

export interface ChatThread extends ChatListItem {
  os: string;
  msgs: { id: string; r: 'user' | 'bot'; t: string; k?: string; m?: string; w?: 1; o?: string; x?: { sources?: { title: string; url: string }[]; followups?: string[] }; at: number }[];
}

export async function chat(env: Env, id: string): Promise<ChatThread | null> {
  if (!/^[A-Za-z0-9_-]{1,24}$/.test(id)) return null;
  const row = await env.DB.prepare(
    `SELECT c.*, EXISTS (SELECT 1 FROM visitors v WHERE v.fp = c.fp AND v.first_day < c.day) AS returning_visitor,
       (SELECT s.channel FROM sessions s WHERE s.sid = c.sid) AS channel
     FROM chats c WHERE c.chat_id = ?`,
  )
    .bind(id)
    .first<ChatListItem & { os: string; msgs: string }>();
  if (!row) return null;
  let msgs: ChatThread['msgs'] = [];
  try {
    msgs = JSON.parse(row.msgs);
  } catch {
    msgs = [];
  }
  return { ...row, msgs };
}

/** Chats active in the last $days days: the sidebar's count. */
export async function recentChats(env: Env, days: number): Promise<number> {
  const offset = offsetMinutes(env);
  const since = dayStart(addDays(dayOf(Date.now(), offset), -(days - 1)), offset);
  const row = await env.DB.prepare('SELECT COUNT(*) AS n FROM chats WHERE last_at >= ?').bind(since).first<{ n: number }>();
  return row?.n ?? 0;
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
  summary: Record<string, any> | null;
  steps: VisitStep[];
  /** What the visit's batches say about the device and network */
  facts: Record<string, string>;
  chats: { chat_id: string; title: string; started: number }[];
  /** Some batches are gone (their month was dropped to keep the raw history small) */
  missing: boolean;
}

/** One visit: its summary row, every step from its raw batches, and its chats. */
export async function visit(env: Env, key: string): Promise<Visit | null> {
  const sid = key.replace(/^s:/, '');
  if (!/^[A-Za-z0-9_-]{8,40}$/.test(sid)) return null;
  const summary = await env.DB.prepare('SELECT * FROM sessions WHERE sid = ?').bind(sid).first<Record<string, any>>();
  if (!summary) return null;
  let refs: string[] = [];
  try {
    refs = JSON.parse(summary.b);
  } catch {
    refs = [];
  }
  const raw = await readRefs(env, refs);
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
    for (const item of Array.isArray(b.e) ? b.e : []) {
      const e = item as Record<string, any>;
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
  const chats = (await env.DB.prepare('SELECT chat_id, title, started FROM chats WHERE sid = ? ORDER BY started').bind(sid).all<{ chat_id: string; title: string; started: number }>()).results;
  return { sid, summary, steps: steps.slice(0, 1000), facts, chats, missing: raw.length < refs.length };
}

/** Device, network and browser settings, from a batch, as label => text. */
function factsOf(b: StoredBatch): Record<string, string> {
  const out: Record<string, string> = {};
  const geo = (b.geo ?? {}) as Record<string, any>;
  const ctx = (b.ctx ?? {}) as Record<string, any>;
  const env = (ctx.env ?? {}) as Record<string, any>;
  const agent = b.ag ?? parseAgent(b.ua || '');
  const place = [geo.ci, geo.rg, geo.co].filter(Boolean).join(', ');
  if (place) out.Place = place + (geo.po ? ' ' + geo.po : '');
  if (geo.org) out.Network = geo.org + (geo.asn ? ' (AS' + geo.asn + ')' : '');
  if (b.ip) out.IP = b.ip;
  if (geo.tz || ctx.tz) out['Time zone'] = String(ctx.tz || geo.tz);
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
