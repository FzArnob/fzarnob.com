/**
 * The admin at /admin/: Overview, Conversations, a visit, Content, Messages
 * (1.10's admin/index.php). Same pages, same forms, same admin.css and admin.js.
 */

import type { Env } from '../env';
import { num, offsetMinutes } from '../env';
import { clientIp, html, json, redirect } from '../lib/http';
import { dayOf } from '../lib/util';
import { contentSaved, loadContent, writeContent } from '../content';
import { configured as discordConfigured, retryWaiting, test as testDiscord } from '../discord';
import { refreshGaming } from '../gaming';
import { rebuild, rollupStatus, rollupStep, type RollupStatus } from '../rollup/rollup';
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

  const download = url.searchParams.get('download');
  if (download === 'portfolio') {
    return new Response(await loadContent(env, 'portfolio'), {
      headers: { 'Content-Type': 'application/json; charset=utf-8', 'Content-Disposition': 'attachment; filename="portfolio.json"' },
    });
  }
  if (download === 'history') {
    const row = await env.DB.prepare('SELECT json, saved FROM content_history WHERE id = ?').bind(Number(url.searchParams.get('id') || 0)).first<{ json: string; saved: number }>();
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
  if (view === 'overview' || view === 'conversations' || view === 'session') {
    try {
      status = await rollupStatus(env);
    } catch (error) {
      status = null;
      console.error('admin: status failed', String(error));
    }
  }
  const counts = { conversations: null as number | null, messages: null as number | null };
  try {
    counts.conversations = await recentChats(env, 7);
    counts.messages = (await env.DB.prepare('SELECT COUNT(*) AS n FROM messages WHERE archived = 0').first<{ n: number }>())?.n ?? 0;
  } catch {
    /* the counts are a nicety */
  }
  const page: Page = { view, csrf: session.csrf, offset, flash, status, counts };
  let content = '';

  if (view === 'overview') {
    let days = Number(url.searchParams.get('days') ?? 30);
    if (![1, 7, 30, 90, 365].includes(days)) days = 30;
    let error: string | null = null;
    let data = null;
    let empty = false;
    try {
      empty = !(await env.DB.prepare('SELECT EXISTS (SELECT 1 FROM sessions) AS any').first<{ any: number }>())?.any;
      if (!empty) data = await overview(env, days, (await getVocab(env)).names);
    } catch (e) {
      error = 'The overview could not be read: ' + String(e instanceof Error ? e.message : e);
    }
    content = overviewView(data, days, offset, error, empty);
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
      v = await visit(env, url.searchParams.get('key') ?? '');
    } catch (e) {
      error = 'The visit could not be read: ' + String(e instanceof Error ? e.message : e);
    }
    content = visitView(v, (await getVocab(env)).names, offset, error);
  } else if (view === 'content') {
    content = await contentPage(env, session, url.searchParams.get('section') ?? 'projects', null, offset);
  } else {
    const messages = (
      await env.DB.prepare('SELECT id, name, email, subject, message, created, country, city, notified FROM messages WHERE archived = 0 ORDER BY created DESC LIMIT 200').all<MessageRow>()
    ).results;
    const job = await env.DB.prepare("SELECT last_run, detail FROM jobs WHERE name = 'gaming'").first<{ last_run: number; detail: string }>();
    const state = await env.DB.prepare('SELECT writes_day, writes, skipped FROM rollup_state WHERE id = 1').first<{ writes_day: string; writes: number; skipped: number }>();
    content = messagesView(messages, discordConfigured(env), session.csrf, offset, {
      gaming: job ? { last: new Date(job.last_run + offset * 60_000).toISOString().slice(0, 16).replace('T', ' '), detail: job.detail } : null,
      main: await dbSize(env.DB),
      raw: await dbSize(env.RAW),
      writesToday: state && state.writes_day === new Date().toISOString().slice(0, 10) ? state.writes : 0,
      writesBudget: num(env.ROLLUP_DAILY_WRITES, 60_000),
      skipped: state?.skipped ?? 0,
    });
  }
  return html(layout(page, content));
}

/** A database's size as SQLite reports it with every result (null where it does not, as in local development). */
async function dbSize(db: SqlDatabase): Promise<number | null> {
  try {
    const meta = (await db.prepare('SELECT 1').run()).meta as { size_after?: number };
    return typeof meta.size_after === 'number' ? meta.size_after : null;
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
  const history = (await env.DB.prepare("SELECT id, saved FROM content_history WHERE key = 'portfolio' ORDER BY id DESC LIMIT 10").all<{ id: number; saved: number }>()).results;
  return contentView(portfolio, section, json, draft !== null, session.csrf, saved, history, offset, loadError);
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
      const did = await rollupStep(env, true);
      return json(await rollupStatus(env, Math.max(0, did), did === -1));
    } catch (error) {
      console.error('admin: build step failed', String(error));
      return json({ error: 'The summaries could not be built: ' + String(error instanceof Error ? error.message : error) }, 500);
    }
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
      if (problems.length) return again({ type: 'error', message: 'Not saved.', list: problems });
      doc[section] = value;
      if (doc.meta && typeof doc.meta === 'object') (doc.meta as Record<string, unknown>).updated = dayOf(Date.now(), offset);
      await writeContent(env, 'portfolio', JSON.stringify(doc, null, 2) + '\n', true, url.origin);
      await writeContent(env, 'vocab', JSON.stringify(vocabFrom(doc)), false);
      forgetVocab();
      return say({ type: 'success', message: `Saved "${section}". The site shows it within five minutes; the previous version is kept under Earlier versions.` }, SELF + '?view=content&section=' + encodeURIComponent(section));
    } catch (e) {
      return again({ type: 'error', message: 'Not saved: ' + String(e instanceof Error ? e.message : e) });
    }
  }
  if (action === 'test_notification') {
    const result = await testDiscord(env);
    return say({ type: result.ok ? 'success' : 'error', message: 'Discord: ' + result.detail }, SELF + '?view=messages');
  }
  if (action === 'archive_message') {
    await env.DB.prepare('UPDATE messages SET archived = 1 WHERE id = ?').bind(Number(form.get('id') ?? 0)).run();
    return say({ type: 'success', message: 'Message archived.' }, SELF + '?view=messages');
  }
  if (action === 'refresh_gaming') {
    const result = await refreshGaming(env, url.origin);
    if (result.success) {
      await env.DB.prepare("INSERT INTO jobs (name, last_run, detail) VALUES ('gaming', ?, ?) ON CONFLICT (name) DO UPDATE SET last_run = excluded.last_run, detail = excluded.detail")
        .bind(Date.now(), `${result.total_videos} videos`)
        .run();
    }
    return say({ type: result.success ? 'success' : 'error', message: result.success ? `Gaming videos refreshed: ${result.total_videos} videos.` : 'Gaming videos not refreshed: ' + result.message }, SELF + '?view=messages');
  }
  if (action === 'rebuild_summaries') {
    await rebuild(env);
    return say({ type: 'success', message: 'The summaries were cleared and are being built again from the kept history.' }, SELF + '?view=overview');
  }
  return redirect(back);
}

async function login(request: Request, env: Env, form: FormData, token: string): Promise<Response> {
  const ip = clientIp(request);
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
