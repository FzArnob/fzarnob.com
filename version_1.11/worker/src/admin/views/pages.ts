/** Conversations, one visit, Content and Messages (1.10's admin/views/*.php). */

import type { ChatListItem, ChatThread, Visit, VisitStep } from '../conversations';
import { dayOf } from '../../lib/util';
import { pageLabel } from '../../rollup/vocab';
import { SECTION_GROUPS, SECTION_TITLES, SECTIONS } from '../sections';
import { duration, e, fmt, markdown, nl2br, outcomeClass, path, qs } from '../helpers';
import { SELF } from './layout';

/* ------------------------------------------------------- conversations */

export function conversationsView(
  list: { chats: ChatListItem[]; next: string | null },
  thread: ChatThread | null,
  range: number,
  filter: string,
  query: string,
  before: string,
  offset: number,
  error: string | null,
): string {
  const ranges: [number, string][] = [
    [7, '7 days'],
    [30, '30 days'],
    [90, '90 days'],
    [0, 'All'],
  ];
  const filters: [string, string][] = [
    ['all', 'All'],
    ['web', 'Web search'],
    ['error', 'Had an error'],
    ['returning', 'Returning visitor'],
  ];
  const url = (change: Record<string, string | number>) => {
    const base: Record<string, string | number> = { view: 'conversations', days: range, filter, q: query };
    const merged = { ...base, ...change };
    if (merged.filter === 'all') merged.filter = '';
    return SELF + '?' + qs(merged);
  };
  const selected = thread?.chat_id ?? null;
  let out = `<header class="head"><div><h1>Conversations</h1><p class="muted">Every SyncBot chat in full, newest first.</p></div></header>
<form class="filters" method="get" action="${SELF}"><input type="hidden" name="view" value="conversations" /><input type="hidden" name="days" value="${range}" />
${filter !== 'all' ? `<input type="hidden" name="filter" value="${e(filter)}" />` : ''}
<div class="range" role="tablist" aria-label="Period">${ranges.map(([v, l]) => `<a role="tab" aria-selected="${range === v}" class="${range === v ? 'is-on' : ''}" href="${e(url({ days: v }))}">${e(l)}</a>`).join('')}</div>
<input class="search" type="search" name="q" value="${e(query)}" placeholder="Search questions and answers" aria-label="Search questions and answers" />
<div class="chips">${filters.map(([v, l]) => `<a class="chip${filter === v ? ' is-on' : ''}" href="${e(url({ filter: v }))}">${e(l)}</a>`).join('')}</div></form>`;
  if (error) return out + `<div class="banner error">${e(error)}</div>`;
  if (!list.chats.length && before === '') {
    return out + `<div class="empty card">${query !== '' || filter !== 'all' ? 'No conversation matches.' : 'No conversations in this period. They appear here as visitors talk to SyncBot.'}</div>`;
  }
  const today = dayOf(Date.now(), offset);
  const yesterday = dayOf(Date.now() - 86_400_000, offset);
  out += '<div class="convo"><section class="card clist-card"><div class="clist">';
  let lastDay = '';
  for (const c of list.chats) {
    const day = dayOf(c.last_at, offset);
    if (day !== lastDay) {
      lastDay = day;
      out += `<div class="cday">${e(day === today ? 'Today' : day === yesterday ? 'Yesterday' : fmt(c.last_at, 'j M Y', offset))}</div>`;
    }
    const bits = [c.country || null, c.device_type || null, c.channel].filter(Boolean).join(' · ');
    out += `<a class="citem${c.chat_id === selected ? ' is-on' : ''}" href="${e(url({ chat: c.chat_id, before }))}">
      <b>${e(c.title !== '' ? c.title : 'Untitled chat')}</b>
      <p><span class="mono">${e(c.fp.slice(-6))}</span><span>${e(bits)}</span><span>${e(fmt(c.last_at, 'H:i', offset))}</span></p>
      <p><span class="pill">${c.questions} question${c.questions === 1 ? '' : 's'}</span>${c.model ? `<span class="pill">${e(c.model)}</span>` : ''}${c.web ? '<span class="pill">web search</span>' : ''}${c.error ? '<span class="pill bad">error</span>' : ''}${c.returning_visitor ? '<span class="pill">returning</span>' : ''}${c.fresh ? '<span class="pill good" title="Since the last summary run">new</span>' : ''}</p></a>`;
  }
  out += `<div class="clist-foot">${before !== '' ? `<a class="button" href="${e(url({ before: '' }))}">Newest</a>` : ''}${list.next ? `<a class="button" href="${e(url({ before: list.next }))}">Older →</a>` : ''}</div></div></section>`;

  out += '<section class="card thread-card">';
  if (!thread) out += '<p class="bars-empty">Choose a conversation.</p>';
  else {
    const where = [[thread.city, thread.country].filter(Boolean).join(', '), thread.device_type, thread.browser, thread.channel].filter(Boolean);
    out += `<div class="thread-head"><div><h2>${e(thread.title !== '' ? thread.title : 'Untitled chat')}</h2><div class="facts">
      <span class="pill">visitor&nbsp;<span class="mono">${e(thread.fp.slice(-6))}</span></span>${where.length ? `<span class="pill">${e(where.join(' · '))}</span>` : ''}
      ${thread.returning_visitor ? '<span class="pill">returning</span>' : ''}<span class="pill">${thread.msgs.length} messages</span><span class="pill">${e(fmt(thread.started, 'j M Y, H:i', offset))}</span></div></div>
      ${thread.sid && !thread.fresh ? `<a class="link" href="${SELF}?view=session&amp;key=${encodeURIComponent(thread.sid)}&amp;m=${encodeURIComponent(thread.vm)}">See this visit →</a>` : ''}</div><div class="thread">`;
    let askedAt: number | null = null;
    for (const m of thread.msgs) {
      const took = m.r === 'bot' && askedAt !== null ? Math.max(0, (m.at - askedAt) / 1000) : null;
      askedAt = m.r === 'user' ? m.at : null;
      const meta = m.x ?? {};
      out += `<div class="msg ${m.r === 'bot' ? 'bot' : 'user'}${m.o === 'error' ? ' err' : ''}"><div class="bubble">${m.r === 'bot' ? markdown(m.t) : nl2br(e(m.t))}</div>`;
      if (meta.sources?.length) {
        out += `<div class="sources">${meta.sources.map((s) => `<a href="${e(s.url)}" target="_blank" rel="noopener noreferrer nofollow" title="${e(s.url)}">${e(s.title)} ↗</a>`).join('')}</div>`;
      }
      if (meta.followups?.length) out += `<div class="follow">${meta.followups.map((f) => `<span>${e(f)}</span>`).join('')}</div>`;
      out += `<div class="meta"><span>${e(fmt(m.at, 'H:i:s', offset))}</span>
        ${m.r === 'user' && m.k && m.k !== 'ASK' ? `<span class="pill">${m.k === 'WEB' ? 'web search on' : 'suggested follow-up'}</span>` : ''}
        ${m.m ? `<span>· ${e(m.m)}</span>` : ''}${took !== null && took < 600 ? `<span>· ${took.toFixed(1)}s</span>` : ''}
        ${m.w ? '<span class="pill">searched the web</span>' : ''}${m.o === 'error' ? '<span class="pill bad">error</span>' : m.o === 'stopped' ? '<span class="pill warn">stopped by visitor</span>' : ''}</div></div>`;
    }
    out += '</div>';
  }
  return out + '</section></div>';
}

/* ---------------------------------------------------------------- visit */

function what(s: VisitStep): string {
  const { f, a, x } = s;
  if (a === 'PAGE_VIEW') return 'Opened the page';
  if (f === 'SECTION') return 'Saw section ' + cap(x.replace(/_/g, ' ').toLowerCase());
  if (a === 'SCROLL') return 'Scrolled to ' + (s.v ?? x.replace(/\D+/g, '')) + '%';
  if (a === 'LEAVE') return 'Left or hid the page after ' + duration(s.v);
  if (a === 'ASK') return 'Asked SyncBot';
  if (f === 'PROJECT_LINK') return 'Opened a project link';
  if (f === 'RESUME') return 'Opened the resume';
  if (f === 'CONTACT_FORM') return x === 'SENT' ? 'Sent the contact form' : 'Contact form failed';
  if (f === 'PERFORMANCE') return 'Page speed measured';
  if (f === 'ERROR') return 'Hit a script error';
  if (f === 'OUTBOUND') return 'Followed a link out';
  const things: Record<string, string> = {
    NAV: 'the menu', CTA: 'a button', PROJECT: 'a project', SOCIAL: 'a contact or social link', THEME: 'the look picker',
    AGENT: 'SyncBot', FILTER: 'a filter', ART_ITEM: 'an artwork', GAMING_VIDEO: 'a video',
  };
  if (a === 'CLICK' && things[f]) return 'Clicked ' + things[f];
  return cap(f.replace(/_/g, ' ').toLowerCase()) + ' · ' + a.toLowerCase();
}

function cap(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1);
}

function detail(s: VisitStep): string {
  if (s.f === 'PERFORMANCE' && s.d) {
    const parts: string[] = [];
    for (const [k, v] of Object.entries(s.d)) if (typeof v === 'number') parts.push(k.toUpperCase() + ' ' + (k === 'cls' ? v.toFixed(3) : Math.round(v) + ' ms'));
    return parts.join(' · ');
  }
  return s.x;
}

export function visitView(v: Visit | null, names: Record<string, string>, offset: number, error: string | null): string {
  let out = `<header class="head"><div><h1>Visit</h1><p class="muted">Every step of one visit, in order. <a href="${SELF}?view=overview">← Overview</a></p></div></header>`;
  if (error) return out + `<div class="banner error">${e(error)}</div>`;
  if (!v || !v.summary) return out + '<div class="empty card">This visit is not in the records.</div>';
  const s = v.summary;
  let p: string[] = [];
  try {
    p = JSON.parse(s.path);
  } catch {
    p = [];
  }
  const where = [s.city, s.region, s.country].filter(Boolean).join(', ');
  out += `<section class="card wide"><div class="facts big">
    <span class="pill">visitor&nbsp;<span class="mono">${e(String(s.fp).slice(-6))}</span></span>
    ${where ? `<span class="pill">${e(where)}</span>` : ''}
    <span class="pill">${e([s.device_type, s.browser, s.os].filter(Boolean).join(' · '))}</span>
    <span class="pill">${e(s.channel)}${s.referrer_host ? ' · ' + e(s.referrer_host) : ''}${s.campaign ? ' · ' + e(s.campaign) : ''}</span>
    <span class="pill">${e(fmt(s.started, 'j M Y, H:i', offset))}</span>
    <span class="pill">${e(duration(s.seconds))} · ${s.pages} page${s.pages === 1 ? '' : 's'}</span>
    ${s.is_returning ? '<span class="pill">returning</span>' : ''}<span class="pill ${outcomeClass(s.outcome)}">${e(s.outcome)}</span></div>
    <div class="session-path">${path(p)}</div>
    ${v.chats.length ? `<p class="session-chats">SyncBot in this visit: ${v.chats.map((c) => `<a href="${SELF}?view=conversations&amp;days=0&amp;chat=${encodeURIComponent(c.chat_id)}">${e(c.title || 'Untitled chat')}</a>`).join(' ')}</p>` : ''}
  </section>`;

  const facts = Object.entries(v.facts);
  if (facts.length) {
    out += `<section class="card wide"><div class="card-head"><h2>Place, device and network</h2><span class="sub">as the visit's first batch reported them</span></div>
    <div class="table-wrap"><table class="table"><tbody>${facts.map(([k, val]) => `<tr><td class="name">${e(k)}</td><td class="detail">${e(val)}</td></tr>`).join('')}</tbody></table></div></section>`;
  }

  out += `<section class="card wide"><div class="card-head"><h2>Steps</h2><span class="sub">${v.steps.length} actions</span></div>`;
  if (v.missing) out += '<p class="banner warn">Some of this visit’s steps are no longer kept: their month was let go to keep the raw history within its size. The summary above is complete.</p>';
  out += '<div class="table-wrap tall"><table class="table feed"><thead><tr><th>Time</th><th>Page</th><th>What</th><th>Detail</th></tr></thead><tbody>';
  const start = v.steps[0]?.at ?? 0;
  for (const step of v.steps) {
    let page = pageLabel(step.pg);
    const m = step.pg === 'CASE_STUDY' ? /^\/work\/([a-z0-9-]+)/.exec(step.path) : null;
    if (m) page = names[m[1]] ?? m[1];
    const d = detail(step);
    out += `<tr><td class="mono muted">${e(fmt(step.at, 'H:i:s', offset))} <small>+${e(duration(Math.round((step.at - start) / 1000)))}</small></td><td>${e(page)}</td><td>${e(what(step))}</td><td class="detail" title="${e(d)}">${e(d)}</td></tr>`;
  }
  return out + '</tbody></table></div></section>';
}

/* -------------------------------------------------------------- content */

export function contentView(
  portfolio: Record<string, unknown> | null,
  section: string,
  json: string,
  draft: boolean,
  csrf: string,
  saved: number | null,
  history: { id: number; saved: number }[],
  offset: number,
  error: string | null,
  publish: { on: boolean; last: { last_run: number; detail: string } | null } = { on: false, last: null },
  /** The site's file changed outside the admin since its last Sync live (content.ts siteChanged). */
  changed: { unsynced: boolean } | null = null,
): string {
  let out = `<header class="head"><div><h1>Content</h1><p class="muted">Everything the site shows comes from <code>portfolio.json</code>. Every save keeps the previous version.
    ${saved ? 'Last saved here ' + e(fmt(saved, 'j M Y, H:i', offset)) + '.' : 'Not edited here yet: the copy built into the site is live.'}</p></div>
    <div class="editor-actions"><a class="button" href="/data/portfolio.json" target="_blank" rel="noopener">View the file ↗</a><a class="button" href="${SELF}?download=portfolio">Download</a></div></header>
  ${
    publish.on
      ? `<div class="banner">The site and SyncBot read <code>/data/portfolio.json</code> as a static file. Saves are kept here; <b>Sync live</b> (in the side bar, while there are changes) publishes them: a commit to GitHub, which the build publishes in about a minute${
          publish.last ? ` (last: ${e(fmt(publish.last.last_run, 'j M, H:i', offset))}, ${e(publish.last.detail.replace(/ https:\/\/\S+$/, ''))})` : ''
        }.</div>`
      : '<div class="banner warn">Saves are kept here; <b>Sync live</b> needs the secret GITHUB_TOKEN to publish them to the site (see the README).</div>'
  }`;
  if (changed) {
    out += `<form class="banner warn" method="post" action="${SELF}?view=content"><input type="hidden" name="action" value="take_site" /><input type="hidden" name="csrf" value="${e(csrf)}" />
      <b>The site's <code>portfolio.json</code> has changed outside the admin</b> since your last Sync live (a commit to the repository). The editor below shows the admin's saved copy, which doesn't have those changes, so Sync live is held back: it would undo them.
      ${changed.unsynced ? 'You also have saves here that were never synced; they stay under Earlier versions to copy back from.' : ''}
      <button type="submit" class="button primary">Use the site's version</button></form>`;
  }
  if (error || !portfolio) return out + `<div class="banner error">${e(error ?? 'portfolio.json could not be read.')}</div>`;

  // The menu: plain headings, friendly names, and how many items a list holds.
  let menu = '';
  const listed = new Set<string>();
  for (const [group, sections] of SECTION_GROUPS) {
    const links = sections
      .filter(([name]) => name in portfolio)
      .map(([name, title]) => {
        listed.add(name);
        const v = portfolio[name];
        return `<a href="${SELF}?view=content&amp;section=${e(name)}" class="${name === section ? 'is-on' : ''}">${e(title)}${Array.isArray(v) ? `<small>${v.length}</small>` : ''}</a>`;
      })
      .join('');
    if (links) menu += `<p>${e(group)}</p>${links}`;
  }
  const others = Object.keys(SECTIONS).filter((name) => name in portfolio && !listed.has(name));
  if (others.length) {
    menu += '<p>More</p>' + others.map((name) => `<a href="${SELF}?view=content&amp;section=${e(name)}" class="${name === section ? 'is-on' : ''}">${e(cap(name.replace(/_/g, ' ')))}</a>`).join('');
  }

  // Everything the editor needs, as JSON in the page ("<" escaped so it can't end the script).
  const data = {
    section,
    title: SECTION_TITLES[section] ?? cap(section.replace(/_/g, ' ')),
    help: SECTIONS[section] ?? '',
    value: draft ? safeParse(json, portfolio[section]) : portfolio[section],
    draft,
    groups: Object.keys(((portfolio.meta as Record<string, unknown> | undefined)?.groups as Record<string, unknown> | undefined) ?? {}),
    slugs: Array.isArray(portfolio.projects) ? (portfolio.projects as { slug?: string }[]).map((p) => p.slug).filter(Boolean) : [],
    publishing: publish.on,
  };
  out += `<div class="cms" id="cms" data-csrf="${e(csrf)}" data-self="${SELF}">
    <nav class="cms-nav" aria-label="Sections">${menu}</nav>
    <section class="cms-main card">
      <div class="cms-bar">
        <div class="cms-title"><h2>${e(data.title)}</h2><p class="muted">${e(data.help)}</p></div>
        <div class="cms-actions">
          <span class="status" id="cms-status" aria-live="polite"></span>
          <button type="button" class="button" id="cms-mode" title="Edit the raw JSON of this section">Edit as JSON</button>
          <button type="button" class="button primary" id="cms-save" disabled>Save</button>
        </div>
      </div>
      <div class="cms-problems banner error" id="cms-problems" hidden></div>
      <div class="cms-form" id="cms-form"><p class="muted">Loading the editor…</p></div>
      <noscript><p class="banner warn">The editor needs JavaScript. Download the file from the top of the page to edit it by hand.</p></noscript>
    </section>
  </div>
  <template id="cms-sync"><form method="post" action="${SELF}?view=content&amp;section=${e(section)}" class="refresh sync"><input type="hidden" name="action" value="sync_live" /><input type="hidden" name="csrf" value="${e(csrf)}" /><span title="Content saved in the admin that the site and SyncBot don't show yet">Content changes not live yet</span><button type="submit" class="button small primary">Sync live</button></form></template>
  <script type="application/json" id="cms-data">${JSON.stringify(data).replace(/</g, '\\u003c')}</script>
  <script src="${SELF}assets/content.js" defer></script>`;
  if (history.length) {
    out += `<section class="card wide"><div class="card-head"><h2>Earlier versions</h2><span class="sub">portfolio.json as it was before each save: download one to look back or copy from it</span></div><div class="chips">${history
      .map((h) => `<a class="chip" href="${SELF}?download=history&amp;id=${h.id}">${e(fmt(h.saved, 'j M Y, H:i', offset))}</a>`)
      .join('')}</div></section>`;
  }
  return out;
}

function safeParse(text: string, fallback: unknown): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return fallback;
  }
}

/* ------------------------------------------------------------- messages */

export interface MessageRow {
  id: number;
  name: string;
  email: string;
  subject: string;
  message: string;
  created: number;
  country: string;
  city: string;
  notified: number;
}

export interface Upkeep {
  gaming: { last: string; detail: string } | null;
  /** Database sizes in bytes, as the databases report them (null where they do not) */
  main: number | null;
  archives: { db: number; bytes: number | null; limit: number }[];
  months: { month: string; backedUp: boolean }[];
  writesToday: number;
  writesBudget: number;
  skipped: number;
  lastRun: number;
  nextRun: number;
  note: string;
}

const D1_MAX = 500 * 1024 * 1024;

function size(bytes: number | null, label: string, limit = D1_MAX): string {
  if (bytes === null) return `<span class="pill">${e(label)}: size not reported here</span>`;
  const pct = Math.round((100 * bytes) / limit);
  const cls = pct >= 90 ? 'bad' : pct >= 75 ? 'warn' : 'good';
  return `<span class="pill ${cls}">${e(label)}: ${(bytes / 1048576).toFixed(1)} MB of ${Math.round(limit / 1048576)} (${pct}%)</span>`;
}

export function messagesView(messages: MessageRow[], discord: boolean, csrf: string, offset: number, upkeep: Upkeep): string {
  const gaming = upkeep.gaming;
  let out = `<header class="head"><div><h1>Messages</h1><p class="muted">Sent through the contact form, newest first.</p></div>
  <form method="post" action="${SELF}" class="notify-test"><input type="hidden" name="action" value="test_notification" /><input type="hidden" name="csrf" value="${e(csrf)}" />
  <span class="pill ${discord ? 'good' : 'warn'}">${discord ? 'Discord notifications on' : 'Discord notifications off'}</span><button type="submit" class="button">Send a test notification</button></form></header>`;
  if (!discord) {
    out += '<div class="banner warn">New messages can notify you on Discord: create a webhook in a private channel (Channel settings › Integrations › Webhooks), then set it as the secret DISCORD_WEBHOOK_URL.</div>';
  }
  if (!messages.length) out += '<div class="empty card">No messages yet. They appear here as soon as someone writes.</div>';
  else {
    out += '<div class="messages">';
    for (const m of messages) {
      const note =
        m.notified === 1 ? ['good', 'Notified on Discord'] : m.notified === 2 ? ['good', 'In a busy hour’s Discord note'] : m.created > Date.now() - 86_400_000 ? ['warn', 'Discord notification waiting'] : ['', 'Not notified'];
      const mailto = `mailto:${e(m.email)}?subject=${encodeURIComponent('Re: ' + m.subject)}`;
      const where = [m.city, m.country].filter(Boolean).join(', ');
      out += `<article class="card message"><header><div><h2>${e(m.name)}</h2><a href="${mailto}">${e(m.email)}</a></div>
        <div class="message-meta"><time class="muted">${e(fmt(m.created, 'j M Y, H:i', offset))}${where ? ' · ' + e(where) : ''}</time>${discord || m.notified ? `<span class="pill ${note[0]}">${e(note[1])}</span>` : ''}</div></header>
        <p class="subject">${e(m.subject)}</p><p class="body">${nl2br(e(m.message))}</p>
        <footer><a class="button primary" href="${mailto}">Reply</a><form method="post" action="${SELF}" onsubmit="return confirm('Archive this message?');">
        <input type="hidden" name="action" value="archive_message" /><input type="hidden" name="csrf" value="${e(csrf)}" /><input type="hidden" name="id" value="${m.id}" />
        <button type="submit" class="button">Archive</button></form></footer></article>`;
    }
    out += '</div>';
  }
  const used = upkeep.archives.reduce((n, a) => n + (a.bytes ?? 0), 0);
  const capacity = upkeep.archives.reduce((n, a) => n + a.limit, 0);
  const backedUp = upkeep.months.filter((m) => m.backedUp).length;
  out += `<section class="card wide"><div class="card-head"><h2>Site upkeep</h2></div>
    <p class="muted">The summaries are brought up to date every two hours${upkeep.lastRun ? ` (last: ${e(fmt(upkeep.lastRun, 'j M, H:i', offset))}, next: ${e(fmt(upkeep.nextRun, 'H:i', offset))})` : ''}; <b>Refresh now</b> in the side bar does it at once.
    The gaming videos are refreshed from YouTube every day${gaming ? ` (last: ${e(gaming.last)}, ${e(gaming.detail)})` : ''}.</p>
    <div class="facts">${size(upkeep.main, 'Summaries (main)')}
      <span class="pill">Summary writes today: ${upkeep.writesToday.toLocaleString('en-US')} of ${upkeep.writesBudget.toLocaleString('en-US')}</span>
      ${upkeep.skipped ? `<span class="pill warn">${upkeep.skipped} unreadable batch(es) skipped</span>` : ''}</div>
    <h3>Archive</h3>
    <p class="muted">Raw batches, visit records, conversations, messages and content, in ${upkeep.archives.length} databases: ${(used / 1048576).toFixed(1)} MB of ${Math.round(capacity / 1048576).toLocaleString('en-US')} MB used.
      ${upkeep.months.length} month(s) kept, ${backedUp} backed up (<code>npm run backup</code> in <code>worker/</code>). When the archives near full, the oldest month is let go, a backed-up one first; the summaries keep every count.</p>
    <div class="facts">${upkeep.archives.map((a) => size(a.bytes, 'A' + a.db + (a.db === 1 ? ' (home)' : ''), a.limit)).join('')}</div>
    ${upkeep.note ? `<p class="muted">Last check: ${e(upkeep.note)}</p>` : ''}
    <div class="editor-actions">
      <form method="post" action="${SELF}"><input type="hidden" name="action" value="refresh_gaming" /><input type="hidden" name="csrf" value="${e(csrf)}" /><button type="submit" class="button">Refresh the gaming videos now</button></form>
      ${backedUp ? `<form method="post" action="${SELF}" onsubmit="return confirm('Let go of every backed-up month except this month and the last? Their raw batches and visit records leave the archive; your backup keeps them, and the summaries keep every count.');"><input type="hidden" name="action" value="drop_backed_up" /><input type="hidden" name="csrf" value="${e(csrf)}" /><button type="submit" class="button">Free space: let backed-up months go</button></form>` : ''}
      <form method="post" action="${SELF}" onsubmit="return confirm('Forget every summary and build them again from the kept raw history? Visits from months already let go will be lost.');"><input type="hidden" name="action" value="rebuild_summaries" /><input type="hidden" name="csrf" value="${e(csrf)}" /><button type="submit" class="button">Rebuild the summaries</button></form>
    </div></section>`;
  return out;
}
