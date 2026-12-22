/** The admin shell and the sign-in page (1.10's admin/views/layout.php and login.php). */

import type { RollupStatus } from '../../rollup/rollup';
import { e, fmt } from '../helpers';

export const SELF = '/admin/';

export interface Flash {
  type: 'success' | 'error' | 'warn';
  message: string;
  list?: string[];
}

export interface Page {
  view: string;
  csrf: string;
  offset: number;
  flash: Flash | null;
  status: RollupStatus | null;
  counts: { conversations: number | null; messages: number | null };
  /** Saved content not yet published: the side bar offers "Sync live" */
  unsynced?: boolean;
}

const NAV: Record<string, Record<string, [string, string, 'conversations' | 'messages' | null]>> = {
  Analytics: {
    overview: ['Overview', 'M4 19V9M10 19V5M16 19v-7M22 19H2', null],
    conversations: ['Conversations', 'M21 12a8 8 0 0 1-11.6 7.1L4 20l1-4.6A8 8 0 1 1 21 12z', 'conversations'],
  },
  Site: {
    content: ['Content', 'M4 5h16M4 10h16M4 15h10M4 20h7', null],
    messages: ['Messages', 'M4 5h16v11H9l-5 4V5z', 'messages'],
  },
};

const TITLES: Record<string, string> = { overview: 'Overview', conversations: 'Conversations', session: 'Visit', content: 'Content', messages: 'Messages' };

export function layout(page: Page, content: string): string {
  const s = page.status;
  const building = s && !s.ready;
  let nav = '';
  for (const [group, items] of Object.entries(NAV)) {
    nav += `<p>${e(group)}</p>`;
    for (const [id, [label, icon, count]] of Object.entries(items)) {
      const on = page.view === id || (page.view === 'session' && id === 'overview');
      const value = count ? page.counts[count] : null;
      nav += `<a href="${SELF}?view=${id}" class="${on ? 'is-on' : ''}">
            <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${e(icon)}" /></svg>
            ${e(label)}${value ? `<em title="${count === 'conversations' ? 'Active in the last 7 days' : 'In the inbox'}">${value}</em>` : ''}</a>`;
    }
  }
  const fresh = s
    ? `<form method="post" action="${SELF}" class="refresh"><input type="hidden" name="action" value="refresh_now" /><input type="hidden" name="csrf" value="${e(page.csrf)}" />
        <span title="The summaries are brought up to date every two hours">${s.last_run ? 'Updated ' + e(fmt(s.last_run, 'H:i', page.offset)) + (s.ready ? ' · next ' + e(fmt(s.next_run, 'H:i', page.offset)) : '') : 'Not summarised yet'}</span>
        ${s.ready ? '<button type="submit" class="button small">Refresh now</button>' : ''}</form>`
    : '';
  const flash = page.flash
    ? `<div class="banner ${e(page.flash.type)}">${e(page.flash.message)}${page.flash.list?.length ? '<ul>' + page.flash.list.map((l) => `<li>${e(l)}</li>`).join('') + '</ul>' : ''}</div>`
    : '';
  const banner = building
    ? `<div class="banner warn building" id="build" data-csrf="${e(page.csrf)}" data-url="${SELF}" data-reload="${page.view === 'overview' || page.view === 'conversations' ? '1' : '0'}"
        data-status="${e(JSON.stringify(s))}" role="status" aria-live="polite">
        <div class="build-head"><b id="build-title">Adding the newest visits</b><span id="build-percent">${s!.percent}%</span></div>
        <div class="progress"><i id="build-bar" style="width:${s!.percent}%"></i></div>
        <p id="build-text" class="muted">Starting…</p>
        <p class="build-note">${s!.paused ? 'The summaries have used today’s write allowance; what is waiting is added after 00:00 UTC.' : 'New visits are added every two hours, in short steps; while this page is open they go one after another, and it refreshes when they are in.'}</p>
      </div>`
    : '';
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <meta name="robots" content="noindex, nofollow" />
  <title>${e(TITLES[page.view] ?? 'Admin')} · Admin</title>
  <link rel="icon" href="${SELF}assets/favicon.svg" />
  <link rel="preconnect" href="https://fonts.googleapis.com" />
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin />
  <link href="https://fonts.googleapis.com/css2?family=Geist:wght@400;500;600&family=Geist+Mono:wght@400;500&display=swap" rel="stylesheet" />
  <link rel="stylesheet" href="${SELF}assets/admin.css" />
</head>
<body>
  <aside class="side">
    <a class="brand" href="${SELF}"><img src="${SELF}assets/favicon.svg" alt="" /> <span>Admin</span></a>
    <nav>${nav}</nav>
    <div class="side-foot">
      ${
        page.unsynced
          ? `<form method="post" action="${SELF}?view=${e(page.view)}" class="refresh sync"><input type="hidden" name="action" value="sync_live" /><input type="hidden" name="csrf" value="${e(page.csrf)}" />
        <span title="Content saved in the admin that the site and SyncBot don't show yet">Content changes not live yet</span>
        <button type="submit" class="button small primary">Sync live</button></form>`
          : ''
      }
      ${fresh}
      <a href="/" target="_blank" rel="noopener">Open the site ↗</a>
      <a href="${SELF}?logout=1">Sign out</a>
    </div>
  </aside>
  <main class="main">
    ${flash}
    ${banner}
    ${content}
  </main>
  <script src="${SELF}assets/admin.js"></script>
</body>
</html>`;
}

export function loginPage(token: string, error: string, setup: boolean): string {
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <meta name="robots" content="noindex, nofollow" />
  <title>Sign in · Admin</title>
  <link rel="icon" href="${SELF}assets/favicon.svg" />
  <link href="https://fonts.googleapis.com/css2?family=Geist:wght@400;500;600&display=swap" rel="stylesheet" />
  <link rel="stylesheet" href="${SELF}assets/admin.css" />
</head>
<body class="login-page">
  <main class="login-card card">
    <img class="login-logo" src="${SELF}assets/favicon.svg" alt="" />
    <h1>Admin</h1>
    <p class="muted">Insights, content and messages for the site.</p>
    ${setup ? '<div class="banner warn">The admin is not set up yet: set the secrets ADMIN_PASSWORD and SESSION_SECRET (at least 16 characters) as secrets of the deployment.</div>' : ''}
    ${error ? `<div class="banner error">${e(error)}</div>` : ''}
    <form method="post" action="${SELF}" autocomplete="off">
      <input type="hidden" name="action" value="login" />
      <input type="hidden" name="csrf" value="${e(token)}" />
      <label for="password">Password</label>
      <input id="password" type="password" name="password" required autofocus />
      <button type="submit" class="button primary"${setup ? ' disabled' : ''}>Sign in</button>
    </form>
  </main>
</body>
</html>`;
}
