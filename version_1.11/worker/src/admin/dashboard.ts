/**
 * Everything the Overview shows, read from the summaries (1.10's
 * admin/lib/Dashboard.php) in one round trip: per-day counts from stats_daily
 * by (metric, day), unique visitors from the uniq counters of the period's
 * days, or of its whole months once they are folded (a year is a dozen month
 * rows). Each period is compared with the same number of days just before it.
 * The recent visits come from the archive's newest visit records.
 */

import type { Env } from '../env';
import { offsetMinutes } from '../env';
import { addDays, dayOf, hourOf } from '../lib/util';
import * as U from '../lib/uniq';
import { pageLabel, VITALS } from '../rollup/vocab';
import { recentVisits } from './conversations';

type Dims = Record<string, Record<string, number>>;

const METRICS = [
  'views', 'case_view', 'section', 'read_end', 'case_end', 'time_sum', 'time_n', 'case_time_sum', 'case_time_n', 'case_link',
  'heat', 'bot_ask', 'bot_topic', 'bot_user', 'bot_answer', 'bot_model', 'bot_web', 'bot_chat', 'contact',
  'sessions', 'engaged', 'engaged_sec', 'stage', 'goal', 'exit', 'host', 'ch_sessions', 'ch_engaged', 'ch_sec', 'ch_pages', 'ch_reached',
  'js_error', 'outbound', 'theme', ...Object.keys(VITALS).map((v) => 'v_' + v),
];

export interface Overview {
  range: { from: string; to: string; days: number; prev_from: string; prev_to: string };
  kpis: { now: Kpi; before: Kpi };
  trend: { unit: 'day' | 'hour'; series: string[]; points: { label: string; visitors: number; views: number; prev: number }[] };
  funnel: [string, string, number][];
  goals: [string, number][];
  channels: { channel: string; hosts: string[]; visitors: number; engaged_rate: number; engaged_time: number; pages: number; reached: number }[];
  pages: { label: string; views: number; time: number | null; read_end: number | null; exits: number }[];
  cases: { slug: string; name: string; views: number; time: number | null; read_end: number; links: number }[];
  sections: { visits: number; steps: [string, number][] };
  heat: number[][];
  bot: {
    chats: number;
    questions: number;
    per_chat: number | null;
    answered_rate: number | null;
    web_rate: number;
    topics: Record<string, number>;
    top: [string, number][];
    models: Record<string, number>;
    outcomes: Record<string, number>;
  };
  audience: {
    new: number;
    returning: number;
    devices: Record<string, number>;
    countries: Record<string, number>;
    cities: Record<string, number>;
    browsers: Record<string, number>;
    systems: Record<string, number>;
    screens: Record<string, number>;
    languages: Record<string, number>;
    networks: Record<string, number>;
  };
  /** Where visitors were, placed from their network address */
  location: {
    countries: [string, number][];
    regions: [string, number][];
    cities: [string, number][];
    postals: [string, number][];
    coords: { lat: number; lon: number; place: string; n: number }[];
    timezones: [string, number][];
    networks: [string, number][];
  };
  speed: { key: string; label: string; unit: string; count: number; p75: number | null; good: number; poor: number; goodAt: number; poorAt: number }[];
  errors: [string, number][];
  outbound: [string, number][];
  themes: [string, number][];
  recent: Recent[];
}

export interface Kpi {
  visitors: number;
  new: number;
  sessions: number;
  per_visitor: number;
  engaged_rate: number;
  engaged_time: number;
  reached: number;
  contact: number;
}

export interface Recent {
  sid: string;
  /** Month of the record (the visit page's link) */
  m: string;
  fp: string;
  started: number;
  seconds: number;
  path: string[];
  channel: string;
  referrer_host: string;
  country: string;
  city: string;
  device_type: string;
  is_returning: number;
  stage: number;
  outcome: string;
}

/**
 * The uniq periods that make up [from, to]: whole months already folded
 * ("2026-11"), and single days for the rest.
 */
export function periodsFor(from: string, to: string, compacted: string): string[] {
  const out: string[] = [];
  let day = from;
  while (day <= to) {
    const month = day.slice(0, 7);
    const last = addDays(addDays(month + '-01', 32).slice(0, 7) + '-01', -1);
    if (day === month + '-01' && last <= to && compacted !== '' && last <= compacted) {
      out.push(month);
      day = addDays(last, 1);
      continue;
    }
    out.push(day);
    day = addDays(day, 1);
  }
  return out;
}

/** Unique counts per metric and dim, from the periods' counters merged. */
function uniques(rows: { metric: string; dim: string; sk: string }[]): Record<string, Record<string, number>> {
  const merged = new Map<string, U.Sk>();
  for (const r of rows) {
    const key = r.metric + '\u0001' + r.dim;
    const sk = U.fromText(r.sk);
    const have = merged.get(key);
    if (have) U.merge(have, sk);
    else merged.set(key, sk);
  }
  const out: Record<string, Record<string, number>> = {};
  for (const [key, sk] of merged) {
    const at = key.indexOf('\u0001');
    (out[key.slice(0, at)] ??= {})[key.slice(at + 1)] = U.count(sk);
  }
  return out;
}

export async function overview(env: Env, days: number, names: Record<string, string>, compacted: string): Promise<Overview> {
  const offset = offsetMinutes(env);
  const today = dayOf(Date.now(), offset);
  const from = addDays(today, -(days - 1));
  const prevTo = addDays(from, -1);
  const prevFrom = addDays(from, -days);

  const marks = METRICS.map(() => '?').join(',');
  const dimsSql = `SELECT metric, dim, SUM(value) AS n FROM stats_daily WHERE metric IN (${marks}) AND day BETWEEN ? AND ? GROUP BY metric, dim`;
  const periods = JSON.stringify(periodsFor(from, today, compacted));
  const [cur, prev, uNow, uBefore, perDay, perDayPrev, questions, hours, detailRows] = await env.DB.batch<any>([
    env.DB.prepare(dimsSql).bind(...METRICS, from, today),
    env.DB.prepare(`SELECT metric, dim, SUM(value) AS n FROM stats_daily WHERE metric IN ('sessions','engaged','engaged_sec','stage','contact') AND day BETWEEN ? AND ? GROUP BY metric, dim`).bind(prevFrom, prevTo),
    env.DB.prepare('SELECT metric, dim, sk FROM uniq WHERE period IN (SELECT value FROM json_each(?))').bind(periods),
    env.DB.prepare("SELECT metric, dim, sk FROM uniq WHERE period IN (SELECT value FROM json_each(?)) AND metric IN ('all', 'new')").bind(JSON.stringify(periodsFor(prevFrom, prevTo, compacted))),
    env.DB.prepare("SELECT metric, day, SUM(value) AS n FROM stats_daily WHERE metric IN ('visitors', 'views') AND day BETWEEN ? AND ? GROUP BY metric, day").bind(from, today),
    env.DB.prepare("SELECT day, SUM(value) AS n FROM stats_daily WHERE metric = 'visitors' AND day BETWEEN ? AND ? GROUP BY day").bind(prevFrom, prevTo),
    env.DB.prepare("SELECT dim, SUM(value) AS n FROM stats_daily WHERE metric = 'bot_q' AND day BETWEEN ? AND ? GROUP BY dim ORDER BY n DESC LIMIT 300").bind(from, today),
    env.DB.prepare("SELECT metric, day, dim, value FROM stats_daily WHERE metric IN ('hour', 'hour_views') AND day IN (?, ?)").bind(today, addDays(today, -1)),
    env.DB.prepare('SELECT grp, counts FROM detail_daily WHERE period IN (SELECT value FROM json_each(?))').bind(periods),
  ]);
  // Visits by place in detail: the periods' rows added up.
  const detail: Record<string, Record<string, number>> = {};
  for (const r of detailRows.results as { grp: string; counts: string }[]) {
    let map: Record<string, number> = {};
    try {
      map = JSON.parse(r.counts);
    } catch {
      map = {};
    }
    const into = (detail[r.grp] ??= {});
    for (const [v, n] of Object.entries(map)) into[v] = (into[v] ?? 0) + n;
  }

  const dims = toDims(cur.results);
  const before = toDims(prev.results);
  const u = uniques(uNow.results);
  const ub = uniques(uBefore.results);
  const kNow = { results: [{ visitors: u.all?.[''] ?? 0, fresh: u.new?.[''] ?? 0 }] };
  const kBefore = { results: [{ visitors: ub.all?.[''] ?? 0, fresh: ub.new?.[''] ?? 0 }] };

  const kpi = (d: Dims, v: { visitors: number; fresh: number }): Kpi => {
    const sessions = d.sessions?.[''] ?? 0;
    const engaged = d.engaged?.[''] ?? 0;
    return {
      visitors: v.visitors ?? 0,
      new: v.fresh ?? 0,
      sessions,
      per_visitor: v.visitors ? Math.round((100 * sessions) / v.visitors) / 100 : 0,
      engaged_rate: sessions ? Math.round((100 * engaged) / sessions) : 0,
      engaged_time: engaged ? Math.round((d.engaged_sec?.[''] ?? 0) / engaged) : 0,
      reached: d.stage?.['4'] ?? 0,
      contact: d.contact?.[''] ?? 0,
    };
  };

  /* trend */
  let trend: Overview['trend'];
  if (days === 1) {
    const by: Record<string, Record<string, number>> = {};
    for (const r of hours.results) by[r.metric + '|' + r.day + '|' + r.dim] = r.value;
    const last = hourOf(Date.now(), offset);
    const yesterday = addDays(today, -1);
    const points = [];
    for (let h = 0; h <= last; h++) {
      points.push({
        label: String(h).padStart(2, '0') + ':00',
        visitors: Number(by[`hour|${today}|${h}`] ?? 0),
        views: Number(by[`hour_views|${today}|${h}`] ?? 0),
        prev: Number(by[`hour|${yesterday}|${h}`] ?? 0),
      });
    }
    trend = { unit: 'hour', series: ['Visits', 'Page views', 'Visits, yesterday'], points };
  } else {
    const visitors: Record<string, number> = {};
    const views: Record<string, number> = {};
    for (const r of perDay.results) (r.metric === 'visitors' ? visitors : views)[r.day] = r.n;
    const prevVisitors: Record<string, number> = {};
    for (const r of perDayPrev.results) prevVisitors[r.day] = r.n;
    const points = [];
    for (let i = 0; i < days; i++) {
      const day = addDays(from, i);
      points.push({ label: day, visitors: visitors[day] ?? 0, views: views[day] ?? 0, prev: prevVisitors[addDays(prevFrom, i)] ?? 0 });
    }
    trend = { unit: 'day', series: ['Visitors', 'Page views', 'Visitors, previous period'], points };
  }

  const stage = dims.stage ?? {};
  const sessionsNow = dims.sessions?.[''] ?? 0;
  const goal = dims.goal ?? {};

  /* channels */
  const chVis: Record<string, number> = u.ch ?? {};
  const hostsBy: Record<string, string[]> = {};
  for (const [key] of Object.entries(dims.host ?? {}).sort((a, b) => b[1] - a[1])) {
    const at = key.indexOf('|');
    const ch = key.slice(0, at);
    const host = key.slice(at + 1);
    if (host !== '' && (hostsBy[ch]?.length ?? 0) < 3) (hostsBy[ch] ??= []).push(host);
  }
  const channels = Object.entries(dims.ch_sessions ?? {})
    .map(([ch, sessions]) => {
      const engaged = dims.ch_engaged?.[ch] ?? 0;
      return {
        channel: ch,
        hosts: hostsBy[ch] ?? [],
        visitors: chVis[ch] ?? 0,
        engaged_rate: sessions ? Math.round((100 * engaged) / sessions) : 0,
        engaged_time: engaged ? Math.round((dims.ch_sec?.[ch] ?? 0) / engaged) : 0,
        pages: sessions ? Math.round((10 * (dims.ch_pages?.[ch] ?? 0)) / sessions) / 10 : 0,
        reached: dims.ch_reached?.[ch] ?? 0,
      };
    })
    .sort((a, b) => b.visitors - a.visitors);

  /* pages */
  const byPage: Record<string, Record<string, number>> = {};
  for (const metric of ['views', 'time_sum', 'time_n', 'read_end', 'exit']) {
    for (const [dim, value] of Object.entries(dims[metric] ?? {})) {
      const label = dim === 'CASE_STUDY' || dim === 'WORK_DETAILS' ? 'Case studies (all)' : pageLabel(dim);
      const k = metric === 'exit' ? 'exits' : metric;
      (byPage[label] ??= {})[k] = (byPage[label][k] ?? 0) + value;
    }
  }
  const pages = Object.entries(byPage)
    .filter(([, m]) => m.views)
    .map(([label, m]) => ({
      label,
      views: m.views,
      time: m.time_n ? Math.round(m.time_sum / m.time_n) : null,
      read_end: label === 'SyncBot' || label === 'Not found' ? null : Math.min(100, Math.round((100 * (m.read_end ?? 0)) / m.views)),
      exits: Math.min(100, Math.round((100 * (m.exits ?? 0)) / m.views)),
    }))
    .sort((a, b) => b.views - a.views);

  const cases = Object.entries(dims.case_view ?? {})
    .map(([slug, views]) => ({
      slug,
      name: names[slug] ?? slug,
      views,
      time: dims.case_time_n?.[slug] ? Math.round(dims.case_time_sum[slug] / dims.case_time_n[slug]) : null,
      read_end: Math.min(100, Math.round((100 * (dims.case_end?.[slug] ?? 0)) / Math.max(1, views))),
      links: dims.case_link?.[slug] ?? 0,
    }))
    .sort((a, b) => b.views - a.views)
    .slice(0, 12);

  const home = dims.views?.HOME ?? 0;
  const order: [string, string][] = [
    ['HERO', 'Hero'], ['THESIS', 'Thesis'], ['FOCUS', 'Focus'], ['CAREER', 'Career'], ['WORK', 'Work'],
    ['LOOP', 'Loop'], ['BEYOND', 'Beyond'], ['ASK', 'Ask SyncBot'], ['CONTACT', 'Contact'],
  ];
  const sections = { visits: home, steps: order.map(([id, label]) => [label, home ? Math.min(100, Math.round((100 * (dims.section?.[id] ?? 0)) / home)) : 0] as [string, number]) };

  const heat: number[][] = [];
  for (let d = 0; d <= 7; d++) heat.push(new Array(24).fill(0));
  for (const [cell, value] of Object.entries(dims.heat ?? {})) {
    const [d, h] = cell.split('-').map(Number);
    if (d >= 1 && d <= 7 && h >= 0 && h <= 23) heat[d][h] += value;
  }

  /* SyncBot */
  const asks = sum(dims.bot_ask);
  const answers = dims.bot_answer ?? {};
  const answered = sum(answers);
  const chats = dims.bot_chat?.[''] ?? 0;
  const userMessages = dims.bot_user?.[''] ?? 0;
  let models = sorted(dims.bot_model ?? {});
  if (Object.keys(models).length > 3) {
    const entries = Object.entries(models);
    models = Object.fromEntries([...entries.slice(0, 3), ['Others', entries.slice(3).reduce((s, [, v]) => s + v, 0)]]);
  }
  const merged = new Map<string, [string, number]>();
  for (const r of questions.results as { dim: string; n: number }[]) {
    const key = r.dim.replace(/[\s?.!]+$/, '').toLowerCase();
    const have = merged.get(key);
    if (have) have[1] += r.n;
    else merged.set(key, [r.dim, r.n]);
  }
  const bot = {
    chats,
    questions: asks,
    per_chat: chats ? Math.round((10 * userMessages) / chats) / 10 : null,
    answered_rate: answered ? Math.round((100 * (answers.ok ?? 0)) / answered) : null,
    web_rate: asks ? Math.round((100 * (dims.bot_ask?.WEB ?? 0)) / asks) : 0,
    topics: sorted(dims.bot_topic ?? {}),
    top: [...merged.values()].sort((a, b) => b[1] - a[1]).slice(0, 8),
    models,
    outcomes: { Answered: answers.ok ?? 0, 'Stopped by visitor': answers.stopped ?? 0, Error: answers.error ?? 0 },
  };

  /* audience: unique visitors in each group over the period */
  const fresh = u.new?.[''] ?? 0;
  const everyone = u.all?.[''] ?? 0;
  const groups: Record<string, Record<string, number>> = {
    devices: u.dv ?? {}, countries: u.co ?? {}, cities: detail.ci ?? {}, browsers: u.br ?? {},
    systems: u.os ?? {}, screens: u.scr ?? {}, languages: u.lang ?? {}, networks: detail.net ?? {},
  };
  const ranked = (counts: Record<string, number> | undefined, limit: number): [string, number][] =>
    Object.entries(counts ?? {}).sort((a, b) => b[1] - a[1]).slice(0, limit);
  const coords = ranked(detail.ll, 15)
    .filter(([key]) => key !== 'Unknown')
    .map(([key, n]) => {
      const at = key.indexOf('|');
      const [lat, lon] = key.slice(0, at === -1 ? undefined : at).split(',').map(Number);
      return { lat, lon, place: at === -1 ? '' : key.slice(at + 1), n };
    })
    .filter((c) => Number.isFinite(c.lat) && Number.isFinite(c.lon));
  const location: Overview['location'] = {
    countries: ranked(u.co, 15),
    regions: ranked(detail.rg, 15),
    cities: ranked(detail.ci, 15),
    postals: ranked(detail.po, 15),
    coords,
    timezones: ranked(detail.tz, 12),
    networks: ranked(detail.net, 15),
  };
  const top = (counts: Record<string, number>, limit: number) => {
    const entries = Object.entries(counts).sort((a, b) => b[1] - a[1]);
    const out = Object.fromEntries(entries.slice(0, limit));
    const rest = entries.slice(limit).reduce((s, [, v]) => s + v, 0);
    if (rest) out.Other = (out.Other ?? 0) + rest;
    return out;
  };

  /* site speed: p75 and shares from the day histograms */
  const speed = Object.entries(VITALS).map(([key, v]) => {
    const hist = dims['v_' + key] ?? {};
    const buckets = Object.entries(hist).map(([b, c]) => [Number(b), c] as [number, number]).sort((a, b) => a[0] - b[0]);
    const count = buckets.reduce((s, [, c]) => s + c, 0);
    let p75: number | null = null;
    let run = 0;
    for (const [b, c] of buckets) {
      run += c;
      if (run >= 0.75 * count) {
        p75 = (b + 1) * v.width;
        break;
      }
    }
    const goodEdge = Math.round(v.good / v.width);
    const poorEdge = Math.round(v.poor / v.width);
    const good = buckets.filter(([b]) => b < goodEdge).reduce((s, [, c]) => s + c, 0);
    const poor = buckets.filter(([b]) => b >= poorEdge).reduce((s, [, c]) => s + c, 0);
    return { key, label: v.label, unit: v.unit, count, p75, good: count ? Math.round((100 * good) / count) : 0, poor: count ? Math.round((100 * poor) / count) : 0, goodAt: v.good, poorAt: v.poor };
  });

  const recent: Recent[] = await recentVisits(env, 12);

  return {
    range: { from, to: today, days, prev_from: prevFrom, prev_to: prevTo },
    kpis: { now: kpi(dims, kNow.results[0] ?? { visitors: 0, fresh: 0 }), before: kpi(before, kBefore.results[0] ?? { visitors: 0, fresh: 0 }) },
    trend,
    funnel: [
      ['Arrived', 'every visit', sessionsNow],
      ['Read on', 'scrolled past the first screen', stage['1'] ?? 0],
      ['Explored', 'opened a project or a second page', stage['2'] ?? 0],
      ['Engaged deeply', 'read a case study to the end, or asked SyncBot', stage['3'] ?? 0],
      ['Reached out', 'contact form, email, social link or resume', stage['4'] ?? 0],
    ],
    goals: [
      ['Asked SyncBot', goal.asked ?? 0],
      ['Opened a live demo or the source', goal.demo ?? 0],
      ['Downloaded the resume', goal.resume ?? 0],
      ['Clicked email or a social link', goal.social ?? 0],
      ['Sent the contact form', goal.form ?? 0],
    ],
    channels,
    pages,
    cases,
    sections,
    heat,
    bot,
    audience: {
      new: fresh,
      returning: Math.max(0, everyone - fresh),
      devices: top(groups.devices, 3),
      countries: top(groups.countries, 7),
      cities: top(groups.cities, 7),
      browsers: top(groups.browsers, 5),
      systems: top(groups.systems, 5),
      screens: top(groups.screens, 5),
      languages: top(groups.languages, 5),
      networks: top(groups.networks, 6),
    },
    location,
    speed,
    errors: Object.entries(sorted(dims.js_error ?? {})).slice(0, 8),
    outbound: Object.entries(sorted(dims.outbound ?? {})).slice(0, 8),
    themes: Object.entries(sorted(dims.theme ?? {})).slice(0, 8),
    recent,
  };
}

function toDims(rows: { metric: string; dim: string; n: number }[]): Dims {
  const out: Dims = {};
  for (const r of rows) (out[r.metric] ??= {})[r.dim] = Number(r.n);
  return out;
}

function sum(o: Record<string, number> | undefined): number {
  return Object.values(o ?? {}).reduce((s, v) => s + v, 0);
}

function sorted(o: Record<string, number>): Record<string, number> {
  return Object.fromEntries(Object.entries(o).sort((a, b) => b[1] - a[1]));
}
