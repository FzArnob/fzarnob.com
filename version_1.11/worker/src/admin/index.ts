/**
 * The admin at /admin/: Overview, Conversations, a visit, Content, Messages
 * (1.10's admin/index.php). Same pages, same forms, same admin.css and admin.js.
 */

import type { Env } from '../env';
import { num, offsetMinutes } from '../env';
import { clientIp, html, json, redirect } from '../lib/http';
import { dayOf } from '../lib/util';
import { contentSaved, loadContent, markPublished, siteChanged, takeSiteCopy, unpublished, writeContent } from '../content';
import { configured as discordConfigured, retryWaiting, test as testDiscord } from '../discord';
import { refreshGaming } from '../gaming';
import { done as jobDone } from '../jobs';
import { mediaPath, publishContent, publishFiles, publishing } from '../publish';
import { markMediaPublished, readMedia, storeMedia, waitingCount, waitingFor } from '../media';
import { archive, archiveNumbers, dbSize, dropMonth, forgetParts, limitOf, parts } from '../archive';
import { monthOf } from '../lib/util';
import { rebuild, rollupStatus, rollupWork, startRun, type RollupStatus } from '../rollup/rollup';
import { forgetVocab, getVocab, vocabFrom } from '../rollup/vocab';
import * as auth from './auth';
import { chat, listChats, recentChats, visit } from './conversations';
import { overview } from './dashboard';
import { SECTIONS, validateSection } from './sections';
import { layout, loginPage, SELF, type Flash, type Page } from './views/layout';
import { overviewView } from './views/overview';
import { contentView, conversationsView, messagesView, visitView, type MessageRow } from './views/pages';

const FLASH = 'fz_flash';
const SECURITY = {
  'X-Frame-Options': 'DENY',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Cache-Control': 'no-store',
};

function withHeaders(response: Response, cookies: string[] = []): Response {
  const r = new Response(response.body, response);
  for (const [k, v] of Object.entries(SECURITY)) r.headers.set(k, v);
  for (const c of cookies) r.headers.append('Set-Cookie', c);
  return r;
}

function flashCookie(request: Request, flash: Flash): string {
  return auth.cookie(request, FLASH, btoa(unescape(encodeURIComponent(JSON.stringify(flash)))), 60);
}

function readFlash(request: Request): Flash | null {
  const raw = auth.cookies(request)[FLASH];
  if (!raw) return null;
  try {
    return JSON.parse(decodeURIComponent(escape(atob(raw)))) as Flash;
  } catch {
    return null;
  }
}

export async function handleAdmin(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
  const url = new URL(request.url);
  if (url.pathname === '/admin' || url.pathname === '/admin/index.php') return redirect(SELF + url.search);
  if (url.pathname !== SELF) return new Response('Not found', { status: 404 });

  if (url.searchParams.has('logout')) return withHeaders(redirect(SELF), [auth.logoutCookie(request)]);

  const session = await auth.session(request, env);
  if (request.method === 'POST') return withHeaders(await post(request, env, ctx, session));
  if (request.method !== 'GET' && request.method !== 'HEAD') return new Response('Use GET or POST.', { status: 405 });

  if (!session) {
    const { token, setCookie } = await auth.loginToken(request, env);
    return withHeaders(html(loginPage(token, '', !auth.configured(env))), setCookie ? [setCookie] : []);
  }
  const cookies = [await auth.sessionCookie(request, env, session.nonce)];
  const flash = readFlash(request);
  if (flash) cookies.push(auth.cookie(request, FLASH, '', 0));
  return withHeaders(await get(request, env, ctx, session, flash), cookies);
}

/* ------------------------------------------------------------------ GET */

async function get(request: Request, env: Env, ctx: ExecutionContext, session: auth.Session, flash: Flash | null): Promise<Response> {
  const url = new URL(request.url);
  const offset = offsetMinutes(env);

  // A picture uploaded here, before Sync live has made it a file of the site.
  const media = url.searchParams.get('media');
  if (media !== null) {
    const bytes = await readMedia(env, media);
    if (bytes) return new Response(bytes.slice().buffer as ArrayBuffer, { headers: { 'Content-Type': 'image/webp', 'Cache-Control': 'private, max-age=86400' } });
    return redirect('/media/' + encodeURIComponent(media));
  }
  // A picture from elsewhere (Flickr...), fetched for the editor so it can be made ready and copied onto the site.
  const remote = url.searchParams.get('fetch');
  if (remote !== null) return fetchPicture(remote);

  const download = url.searchParams.get('download');
  if (download === 'portfolio') {
    return new Response(await loadContent(env, 'portfolio'), {
      headers: { 'Content-Type': 'application/json; charset=utf-8', 'Content-Disposition': 'attachment; filename="portfolio.json"' },
    });
  }
  if (download === 'history') {
    const row = await env.A1.prepare('SELECT json, saved FROM content_history WHERE id = ?').bind(Number(url.searchParams.get('id') || 0)).first<{ json: string; saved: number }>();
    if (!row) return new Response('Not found', { status: 404 });
    return new Response(row.json, {
      headers: { 'Content-Type': 'application/json; charset=utf-8', 'Content-Disposition': `attachment; filename="portfolio-${new Date(row.saved).toISOString().slice(0, 19).replace(/[T:]/g, '-')}.json"` },
    });
  }

  let view = url.searchParams.get('view') ?? 'overview';
  if (view === 'insights') view = 'overview';
  if (!['overview', 'conversations', 'session', 'content', 'messages'].includes(view)) view = 'overview';

  // Contact messages whose Discord notification did not go out are tried again, after the page is sent.
  ctx.waitUntil(retryWaiting(env).catch(() => 0));

  let status: RollupStatus | null = null;
  try {
    status = await rollupStatus(env);
  } catch (error) {
    status = null;
    console.error('admin: status failed', String(error));
  }
  const counts = { conversations: null as number | null, messages: null as number | null };
  try {
    counts.conversations = await recentChats(env, 7);
    counts.messages = (await env.A1.prepare('SELECT COUNT(*) AS n FROM messages WHERE archived = 0').first<{ n: number }>())?.n ?? 0;
  } catch {
    /* the counts are a nicety */
  }
  let unsynced = false;
  try {
    unsynced = await unpublished(env);
  } catch {
    unsynced = false;
  }
  const page: Page = { view, csrf: session.csrf, offset, flash, status, counts, unsynced };
  let content = '';

  if (view === 'overview') {
    let days = Number(url.searchParams.get('days') ?? 30);
    if (![1, 7, 30, 90, 365].includes(days)) days = 30;
    let error: string | null = null;
    let data = null;
    let empty = false;
    // The numbers change only when a run is folded in: the page is kept until then
    // (and until the day changes), so opening it again costs almost nothing.
    const state = await env.DB.prepare(
      "SELECT compacted, folded_id, last_run_end, EXISTS (SELECT 1 FROM stats_daily WHERE metric = 'sessions') AS any FROM rollup_state WHERE id = 1",
    ).first<{ compacted: string; folded_id: number; last_run_end: number; any: number }>();
    const cacheKey = new Request(
      `https://admin-cache.invalid/overview?days=${days}&v=${state?.folded_id ?? 0}-${state?.last_run_end ?? 0}-${state?.compacted ?? ''}-${dayOf(Date.now(), offset)}-${new Date(Date.now() + offset * 60_000).getUTCHours()}`,
    );
    const cache = await adminCache();
    const hit = cache ? await cache.match(cacheKey) : undefined;
    if (hit) content = await hit.text();
    else {
      try {
        empty = !state?.any;
        if (!empty) data = await overview(env, days, (await getVocab(env)).names, state?.compacted ?? '');
      } catch (e) {
        error = 'The overview could not be read: ' + String(e instanceof Error ? e.message : e);
      }
      content = overviewView(data, days, offset, error, empty);
      if (cache && data && !error) ctx.waitUntil(cache.put(cacheKey, new Response(content, { headers: { 'Cache-Control': 'max-age=7200' } })).catch(() => undefined));
    }
  } else if (view === 'conversations') {
    let range = Number(url.searchParams.get('days') ?? 30);
    if (![7, 30, 90, 0].includes(range)) range = 30;
    const filterParam = url.searchParams.get('filter') ?? '';
    const filter = ['web', 'error', 'returning'].includes(filterParam) ? filterParam : 'all';
    const query = (url.searchParams.get('q') ?? '').trim().slice(0, 100);
    const before = url.searchParams.get('before') ?? '';
    let list = { chats: [] as Awaited<ReturnType<typeof listChats>>['chats'], next: null as string | null };
    let thread = null;
    let error: string | null = null;
    try {
      list = await listChats(env, range, query, filter, before);
      const id = url.searchParams.get('chat') ?? list.chats[0]?.chat_id ?? '';
      thread = id ? await chat(env, id) : null;
    } catch (e) {
      error = 'The conversations could not be read: ' + String(e instanceof Error ? e.message : e);
    }
    content = conversationsView(list, thread, range, filter, query, before, offset, error);
  } else if (view === 'session') {
    let error: string | null = null;
    let v = null;
    try {
      v = await visit(env, url.searchParams.get('key') ?? '', url.searchParams.get('m') ?? '');
    } catch (e) {
      error = 'The visit could not be read: ' + String(e instanceof Error ? e.message : e);
    }
    content = visitView(v, (await getVocab(env)).names, offset, error);
  } else if (view === 'content') {
    content = await contentPage(env, session, url.searchParams.get('section') ?? 'projects', null, offset);
  } else {
    const messages = (
      await env.A1.prepare('SELECT id, name, email, subject, message, created, country, city, notified FROM messages WHERE archived = 0 ORDER BY created DESC LIMIT 200').all<MessageRow>()
    ).results;
    const [jobs, stateRows] = await env.DB.batch<any>([
      env.DB.prepare("SELECT name, last_run, detail FROM jobs WHERE name IN ('gaming', 'archive')"),
      env.DB.prepare('SELECT writes_day, writes, skipped FROM rollup_state WHERE id = 1'),
    ]);
    const job = (jobs.results as { name: string; last_run: number; detail: string }[]).find((j) => j.name === 'gaming');
    const check = (jobs.results as { name: string; last_run: number; detail: string }[]).find((j) => j.name === 'archive');
    const state = stateRows.results[0] as { writes_day: string; writes: number; skipped: number } | undefined;
    const { parts: kept } = await parts(env, true);
    const months = [...new Set(kept.map((p) => p.month))].sort().map((month) => ({ month, backedUp: kept.filter((p) => p.month === month).every((p) => p.backed_up === 1) }));
    content = messagesView(messages, discordConfigured(env), session.csrf, offset, {
      gaming: job ? { last: new Date(job.last_run + offset * 60_000).toISOString().slice(0, 16).replace('T', ' '), detail: job.detail } : null,
      main: await dbSize(env.DB),
      archives: await Promise.all(archiveNumbers(env).map(async (db) => ({ db, bytes: await dbSize(archive(env, db)!), limit: limitOf(env, db) }))),
      months,
      writesToday: state && state.writes_day === new Date().toISOString().slice(0, 10) ? state.writes : 0,
      writesBudget: num(env.ROLLUP_DAILY_WRITES, 60_000),
      skipped: state?.skipped ?? 0,
      lastRun: status?.last_run ?? 0,
      nextRun: status?.next_run ?? 0,
      note: check?.detail ?? '',
    });
  }
  return html(layout(page, content));
}

/** The admin's own cache (the Cache API: none locally, which is fine). */
async function adminCache(): Promise<Cache | null> {
  try {
    return await caches.open('admin');
  } catch {
    return null;
  }
}

async function contentPage(env: Env, session: auth.Session, sectionParam: string, draft: string | null, offset: number, error: string | null = null): Promise<string> {
  const section = sectionParam in SECTIONS ? sectionParam : 'projects';
  let portfolio: Record<string, unknown> | null = null;
  let loadError = error;
  try {
    portfolio = JSON.parse(await loadContent(env, 'portfolio'));
  } catch (e) {
    loadError = 'portfolio.json could not be read: ' + String(e instanceof Error ? e.message : e);
  }
  const json = draft ?? JSON.stringify(portfolio?.[section] ?? null, null, 2);
  const saved = await contentSaved(env, 'portfolio');
  const history = (await env.A1.prepare("SELECT id, saved FROM content_history WHERE key = 'portfolio' ORDER BY id DESC LIMIT 10").all<{ id: number; saved: number }>()).results;
  const last = await env.DB.prepare("SELECT last_run, detail FROM jobs WHERE name = 'publish'").first<{ last_run: number; detail: string }>();
  const changed = await siteChanged(env);
  return contentView(portfolio, section, json, draft !== null, session.csrf, saved, history, offset, loadError, { on: publishing(env), last }, changed && { unsynced: changed.unsynced });
}

/* ----------------------------------------------------------------- POST */

async function post(request: Request, env: Env, ctx: ExecutionContext, session: auth.Session | null): Promise<Response> {
  const url = new URL(request.url);
  const form = await request.formData();
  const action = String(form.get('action') ?? '');
  const token = String(form.get('csrf') ?? '');

  if (action === 'login') return login(request, env, form, token);

  if (action === 'build_summaries') {
    if (!session || !auth.checkCsrf(session, token)) return json({ error: 'Your session expired. Reload the page.' }, 403);
    try {
      const did = await rollupWork(env);
      return json(await rollupStatus(env, Math.max(0, did), did === -1));
    } catch (error) {
      console.error('admin: build step failed', String(error));
      return json({ error: 'The summaries could not be built: ' + String(error instanceof Error ? error.message : error) }, 500);
    }
  }

  if (action === 'upload_media') {
    if (!session || !auth.checkCsrf(session, token)) return json({ error: 'Your session expired. Reload the page.' }, 403);
    const stored: string[] = [];
    for (const [key, value] of form.entries()) {
      if (key !== 'file' || typeof value === 'string') continue;
      const file = value as File;
      const error = await storeMedia(env, file.name, new Uint8Array(await file.arrayBuffer()));
      if (error) return json({ error }, 400);
      stored.push(file.name);
    }
    if (!stored.length) return json({ error: 'No picture came with the upload.' }, 400);
    return json({ stored });
  }

  if (!session) return redirect(SELF);
  const back = SELF + (url.search || '');
  if (!auth.checkCsrf(session, token)) {
    return redirect(back, { 'Set-Cookie': flashCookie(request, { type: 'error', message: 'Your session expired before that went through. Nothing was changed: please try again.' }) });
  }
  const say = (flash: Flash, to = back) => redirect(to, { 'Set-Cookie': flashCookie(request, flash) });

  if (action === 'save_section') {
    const section = String(form.get('section') ?? '');
    const raw = String(form.get('json') ?? '');
    const offset = offsetMinutes(env);
    // The content editor saves in the background and wants a short answer.
    const ajax = form.get('ajax') === '1';
    const again = async (flash: Flash) => {
      const page: Page = { view: 'content', csrf: session.csrf, offset, flash, status: null, counts: { conversations: null, messages: null } };
      return html(layout(page, await contentPage(env, session, section, raw, offset)), 422);
    };
    try {
      const doc = JSON.parse(await loadContent(env, 'portfolio')) as Record<string, unknown>;
      if (!(section in SECTIONS) || !(section in doc)) throw new Error('Unknown section.');
      let value: unknown;
      try {
        value = JSON.parse(raw);
      } catch (e) {
        return again({ type: 'error', message: 'Not saved: that is not valid JSON: ' + String(e instanceof Error ? e.message : e) + '.' });
      }
      const problems = validateSection(section, value, doc);
      if (ajax && problems.length) return json({ error: 'Not saved.', problems }, 422);
      if (problems.length) return again({ type: 'error', message: 'Not saved.', list: problems });
      doc[section] = value;
      if (doc.meta && typeof doc.meta === 'object') (doc.meta as Record<string, unknown>).updated = dayOf(Date.now(), offset);
      const text = JSON.stringify(doc, null, 2) + '\n';
      await writeContent(env, 'portfolio', text, true, url.origin);
      await writeContent(env, 'vocab', JSON.stringify(vocabFrom(doc)), false);
      forgetVocab();
      if (ajax) return json({ ok: true, saved: Date.now(), unsynced: true, pictures: await waitingCount(env, text) });
      return say(
        { type: 'success', message: `Saved "${section}". Press Sync live (in the side bar) when you want the site and SyncBot to show it; the previous version is kept under Earlier versions.` },
        SELF + '?view=content&section=' + encodeURIComponent(section),
      );
    } catch (e) {
      if (ajax) return json({ error: 'Not saved: ' + String(e instanceof Error ? e.message : e) }, 500);
      return again({ type: 'error', message: 'Not saved: ' + String(e instanceof Error ? e.message : e) });
    }
  }
  if (action === 'test_notification') {
    const result = await testDiscord(env);
    return say({ type: result.ok ? 'success' : 'error', message: 'Discord: ' + result.detail }, SELF + '?view=messages');
  }
  if (action === 'take_site') {
    // The site's file changed outside the admin: it becomes the saved copy.
    const changed = await siteChanged(env);
    if (!changed) return say({ type: 'success', message: 'The admin already has the site\'s version: nothing to take.' }, SELF + '?view=content');
    await takeSiteCopy(env, changed.text, url.origin);
    await writeContent(env, 'vocab', JSON.stringify(vocabFrom(JSON.parse(changed.text) as Record<string, unknown>)), false);
    forgetVocab();
    return say(
      { type: 'success', message: 'The editor now has the site\'s version. The copy it replaced is kept under Earlier versions, to copy any unsynced edits back from.' },
      SELF + '?view=content',
    );
  }
  if (action === 'sync_live') {
    // Publishing the saved copy whole would undo a change made to the site's file outside the admin.
    if (await siteChanged(env)) {
      return say(
        { type: 'error', message: 'Not synced: the site\'s portfolio.json changed outside the admin since the last Sync live, and syncing would undo that. Open Content and choose "Use the site\'s version" first.' },
        SELF + '?view=content',
      );
    }
    // The saved content becomes the site's static file: a commit, which the build publishes.
    const text = await loadContent(env, 'portfolio');
    // New pictures go in the same commit as the content that shows them.
    const pictures = await waitingFor(env, text);
    const published = pictures.length
      ? await publishFiles(
          env,
          [{ path: env.GITHUB_CONTENT_PATH || 'version_1.11/data/portfolio.json', text }, ...pictures.map((p) => ({ path: mediaPath(env, p.name), bytes: p.body }))],
          `Content updated in the admin, with ${pictures.length} picture file${pictures.length === 1 ? '' : 's'}`,
        )
      : await publishContent(env, text, 'Content updated in the admin');
    if (published.ok) await markMediaPublished(env, pictures.map((p) => p.name));
    await jobDone(env, 'publish', Date.now(), (published.ok ? 'ok: ' : 'failed: ') + published.detail + (published.url ? ' ' + published.url : ''));
    if (published.ok) {
      await markPublished(env, published.detail);
      return say({ type: 'success', message: `Syncing live (${published.detail}): the site and SyncBot show the new content in about 3 minutes, once the build has published it.` });
    }
    return say({ type: 'error', message: 'Not synced: ' + published.detail + '. Nothing changed on the site; try again.' });
  }
  if (action === 'refresh_now') {
    // A run over everything that has arrived; the page shows it going and drives its steps.
    await startRun(env, Date.now());
    return redirect(back);
  }
  if (action === 'drop_backed_up') {
    const now = monthOf(Date.now());
    const last = monthOf(Date.UTC(Number(now.slice(0, 4)), Number(now.slice(4)) - 2, 15));
    const state = await env.DB.prepare('SELECT cur_month FROM rollup_state WHERE id = 1').first<{ cur_month: string }>();
    const { parts: kept } = await parts(env, true);
    const months = [...new Set(kept.map((p) => p.month))].filter(
      (m) => m < last && (!state?.cur_month || m < state.cur_month) && kept.filter((p) => p.month === m).every((p) => p.backed_up === 1),
    );
    for (const m of months) {
      await dropMonth(env, 'raw', m);
      await dropMonth(env, 'visits', m);
    }
    forgetParts();
    return say({ type: 'success', message: months.length ? `Let go: ${months.join(', ')}. Your backup keeps them; the summaries keep every count.` : 'No backed-up month could be let go yet.' }, SELF + '?view=messages');
  }
  if (action === 'archive_message') {
    await env.A1.prepare('UPDATE messages SET archived = 1 WHERE id = ?').bind(Number(form.get('id') ?? 0)).run();
    return say({ type: 'success', message: 'Message archived.' }, SELF + '?view=messages');
  }
  if (action === 'refresh_gaming') {
    const result = await refreshGaming(env, url.origin, true);
    if (result.success) {
      await env.DB.prepare("INSERT INTO jobs (name, last_run, detail) VALUES ('gaming', ?, ?) ON CONFLICT (name) DO UPDATE SET last_run = excluded.last_run, detail = excluded.detail")
        .bind(Date.now(), `${result.total_videos} videos`)
        .run();
    }
    return say(
      {
        type: result.success ? (result.published?.startsWith('not') ? 'warn' : 'success') : 'error',
        message: result.success
          ? `Gaming videos refreshed: ${result.total_videos} videos${result.published ? '; ' + result.published + (result.published.startsWith('published') ? ': the site shows them in about 3 minutes' : '') : ''}.`
          : 'Gaming videos not refreshed: ' + result.message,
      },
      SELF + '?view=messages',
    );
  }
  if (action === 'rebuild_summaries') {
    await rebuild(env);
    return say({ type: 'success', message: 'The summaries were cleared and are being built again from the kept history.' }, SELF + '?view=overview');
  }
  return redirect(back);
}

async function login(request: Request, env: Env, form: FormData, token: string): Promise<Response> {
  const ip = clientIp(request, env);
  const now = Date.now();
  const fail = async (message: string) => {
    const { token: fresh, setCookie } = await auth.loginToken(request, env);
    const r = html(loginPage(fresh, message, !auth.configured(env)), 200);
    if (setCookie) r.headers.append('Set-Cookie', setCookie);
    return r;
  };
  const row = await env.DB.prepare('SELECT count, until FROM login_attempts WHERE ip = ?').bind(ip).first<{ count: number; until: number }>();
  if (row && row.until > now) return fail(`Too many attempts. Try again in ${Math.ceil((row.until - now) / 60_000)} minute(s).`);
  if (!auth.configured(env)) return fail('The admin is not set up yet.');
  if (!(await auth.checkLoginToken(request, env, token))) return fail('Your session expired. Please try again.');
  if (await auth.checkPassword(env, String(form.get('password') ?? ''))) {
    if (row) await env.DB.prepare('DELETE FROM login_attempts WHERE ip = ?').bind(ip).run();
    const r = redirect(SELF);
    r.headers.append('Set-Cookie', await auth.sessionCookie(request, env, auth.newNonce()));
    return r;
  }
  await new Promise((resolve) => setTimeout(resolve, 400)); // slows guessing down
  const count = (row && row.until <= now && row.until !== 0 ? 0 : (row?.count ?? 0)) + 1;
  const locked = count >= auth.MAX_ATTEMPTS;
  await env.DB.prepare('INSERT INTO login_attempts (ip, count, until) VALUES (?, ?, ?) ON CONFLICT (ip) DO UPDATE SET count = excluded.count, until = excluded.until')
    .bind(ip, locked ? 0 : count, locked ? now + auth.LOCKOUT_MS : 0)
    .run();
  return fail(locked ? `Too many attempts. Locked for ${auth.LOCKOUT_MS / 60_000} minutes.` : `Incorrect password. ${auth.MAX_ATTEMPTS - count} attempt(s) left.`);
}

/** Fetches a picture from elsewhere for the editor (https only, pictures only, at most 25 MB). */
async function fetchPicture(address: string): Promise<Response> {
  let target: URL;
  try {
    target = new URL(address);
  } catch {
    return new Response('Not a web address.', { status: 400 });
  }
  if (target.protocol !== 'https:') return new Response('Only https pictures.', { status: 400 });
  try {
    const response = await fetch(target.toString(), { headers: { Accept: 'image/*' }, redirect: 'follow' });
    const type = response.headers.get('Content-Type') ?? '';
    if (!response.ok) return new Response(`The picture's site answered ${response.status}.`, { status: 502 });
    if (!type.startsWith('image/')) return new Response('That address is not a picture.', { status: 415 });
    const size = Number(response.headers.get('Content-Length') ?? 0);
    if (size > 25_000_000) return new Response('The picture is larger than 25 MB.', { status: 413 });
    return new Response(response.body, { headers: { 'Content-Type': type, 'Cache-Control': 'private, max-age=3600' } });
  } catch (error) {
    return new Response('The picture could not be fetched: ' + String(error instanceof Error ? error.message : error), { status: 502 });
  }
}
