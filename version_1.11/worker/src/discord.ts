/**
 * Tells the site's owner about a new contact-form message, as a card in a
 * private Discord channel (a webhook). Ported from 1.10's Notifier.php:
 *   - one HTTPS POST, 5 second limit; a failure leaves the message waiting and
 *     the minute job tries again, for a day (messages.notified says which went out);
 *   - nothing the visitor typed can ping anyone (allowed_mentions is empty) or
 *     become a link or formatting (Discord markdown is escaped);
 *   - after NOTIFY_PER_HOUR notifications in an hour, one "more are arriving"
 *     note stands for the rest.
 * The webhook URL is the secret DISCORD_WEBHOOK_URL.
 */

import type { Env } from './env';
import { num } from './env';
import { getVocab } from './rollup/vocab';

export const PENDING = 0;
export const SENT = 1;
export const COVERED = 2;

const COLOR = 0x00d3b4;
const MESSAGE_CHARS = 1500;
const HOUR = 3_600_000;

export interface ContactMessage {
  id: number;
  name: string;
  email: string;
  subject: string;
  message: string;
  created: number;
  country?: string;
  city?: string;
}

export function configured(env: Env): boolean {
  const url = env.DISCORD_WEBHOOK_URL ?? '';
  return /^https:\/\/(?:ptb\.|canary\.)?discord(?:app)?\.com\/api\/webhooks\/\d+\/[\w-]+$/.test(url) || /^http:\/\/(127\.0\.0\.1|localhost):\d+\//.test(url);
}

/** Notifies about one saved message, within the hourly limit. Returns false when nothing went out. */
export async function notify(env: Env, m: ContactMessage): Promise<boolean> {
  if (!configured(env)) return false;
  const since = Date.now() - HOUR;
  const counts = await env.DB.prepare(
    `SELECT SUM(notified = ${SENT} AND notified_at >= ?1) AS sent, SUM(notified = ${COVERED} AND notified_at >= ?1) AS covered, SUM(created >= ?1) AS received FROM messages WHERE created >= ?2`,
  )
    .bind(since, since - 86_400_000)
    .first<{ sent: number | null; covered: number | null; received: number | null }>();
  if ((counts?.sent ?? 0) < num(env.NOTIFY_PER_HOUR, 10)) {
    if (!(await directMessage(env, m))) return false;
    await mark(env, m.id, SENT);
    return true;
  }
  // A busy hour: one note stands for every further message.
  if (!(counts?.covered ?? 0) && !(await flood(env, counts?.received ?? 0))) return false;
  await mark(env, m.id, COVERED);
  return true;
}

async function mark(env: Env, id: number, how: number): Promise<void> {
  await env.DB.prepare('UPDATE messages SET notified = ?, notified_at = ? WHERE id = ?').bind(how, Date.now(), id).run();
}

/** Messages of the last day whose notification did not go out. Stops at the first failure. */
export async function retryWaiting(env: Env, limit = 3): Promise<number> {
  if (!configured(env)) return 0;
  const rows = await env.DB.prepare(
    `SELECT id, name, email, subject, message, created, country, city FROM messages WHERE notified = ${PENDING} AND archived = 0 AND created >= ? ORDER BY created, id LIMIT ?`,
  )
    .bind(Date.now() - 86_400_000, limit)
    .all<ContactMessage>();
  let done = 0;
  for (const m of rows.results) {
    if (!(await notify(env, m))) break;
    done++;
  }
  return done;
}

export async function directMessage(env: Env, m: ContactMessage): Promise<boolean> {
  let text = m.message;
  if (text.length > MESSAGE_CHARS) text = text.slice(0, MESSAGE_CHARS) + '…';
  const where = [m.city, m.country].filter(Boolean).join(', ');
  const embed: Record<string, unknown> = {
    // Titles are not markdown in Discord: the subject goes in as it is.
    title: clipText('New message: ' + m.subject.replace(/\s+/g, ' ').trim(), 256),
    description: escape(text),
    color: COLOR,
    fields: [
      { name: 'From', value: clipText(escape(m.name) + ' · ' + escape(m.email), 1024), inline: true },
      // Discord shows <t:…> in the reader's own time zone.
      { name: 'Sent', value: `<t:${Math.floor((m.created || Date.now()) / 1000)}:f>`, inline: true },
      ...(where ? [{ name: 'Where', value: clipText(escape(where), 1024), inline: true }] : []),
    ],
    footer: { text: 'Contact form · message #' + m.id },
  };
  const url = await adminUrl(env);
  if (url) embed.url = url;
  return (await post(env, { embeds: [embed] })).ok;
}

async function flood(env: Env, count: number): Promise<boolean> {
  const url = await adminUrl(env);
  return (
    await post(env, {
      content: `⚠️ ${count} contact messages in the last hour. Notifications are paused until it quiets down` + (url ? ': read them all in the admin, ' + url : '; read them in the admin.'),
    })
  ).ok;
}

/** From the admin's "Send a test notification". */
export async function test(env: Env): Promise<{ ok: boolean; detail: string }> {
  if (!configured(env)) {
    return {
      ok: false,
      detail: env.DISCORD_WEBHOOK_URL ? 'That webhook URL does not look like a Discord one (https://discord.com/api/webhooks/…).' : 'No webhook URL yet: set the secret DISCORD_WEBHOOK_URL (deploy-cli secret put DISCORD_WEBHOOK_URL).',
    };
  }
  const r = await post(env, { content: '✅ Test from the portfolio admin: new contact messages will appear here.' });
  return { ok: r.ok, detail: r.ok ? 'Sent: check your Discord channel.' : 'Discord did not take it: ' + r.error };
}

async function post(env: Env, payload: Record<string, unknown>): Promise<{ ok: boolean; error: string }> {
  payload.username = 'Portfolio inbox';
  // Nobody is pinged, whatever the text says (@everyone, @here, <@id>).
  payload.allowed_mentions = { parse: [] };
  try {
    const response = await fetch(env.DISCORD_WEBHOOK_URL!, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(5000),
    });
    if (response.ok) return { ok: true, error: '' };
    const detail = (await response.text()).slice(0, 200);
    console.error('discord: webhook failed', response.status, detail);
    return { ok: false, error: `HTTP ${response.status} ${detail}` };
  } catch (error) {
    console.error('discord: webhook failed', String(error));
    return { ok: false, error: String(error) };
  }
}

/** The admin's inbox, from site.base_url in portfolio.json. */
async function adminUrl(env: Env): Promise<string | null> {
  try {
    const base = (await getVocab(env)).base;
    return /^https?:\/\//.test(base) ? base.replace(/\/+$/, '') + '/admin/?view=messages' : null;
  } catch {
    return null;
  }
}

/**
 * Discord markdown made literal, so a visitor's text stays text: emphasis,
 * code, spoilers, links, mentions and timestamps anywhere; headings, lists and
 * quotes where they would start a line.
 */
function escape(text: string): string {
  return text.replace(/([\\*_~`|[\]()<])/g, '\\$1').replace(/^(\s*)([#>-])/gm, '$1\\$2');
}

function clipText(text: string, length: number): string {
  return text.length > length ? text.slice(0, length - 1) + '…' : text;
}
