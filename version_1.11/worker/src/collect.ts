/**
 * POST /api/collect: one batch of visitor actions and SyncBot messages from
 * the site's collector (frontend/src/lib/collect.ts).
 *
 * The batch is checked for its shape, given what only the server knows (when it
 * arrived, the IP, the user agent, the host's location and network for the
 * IP, a few request headers), compressed and stored as one row in the
 * archive (src/archive.ts). That is the whole cost of a batch: one Worker
 * request, one row written. The summaries read it on their next run (src/rollup).
 *
 * Body JSON (sent as text/plain so no browser sends a preflight first):
 *   v 1 · p profile · vid device id · sent ms · ctx {sr, cd, tzo, lang, ref, tz, env?}
 *   e visitor actions · m SyncBot messages (see CollectModel in 1.10 for the fields)
 *
 * 204 stored · 400 malformed (the page drops it) · 413 too large · 500 not stored (the page retries)
 */

import type { Env } from './env';
import { clientIp, geoOf, originAllowed, readText } from './lib/http';
import { clip, gzip } from './lib/util';
import { insertBatch } from './archive';

const MAX_BYTES = 262_144;
const MAX_EVENTS = 300;
const MAX_MESSAGES = 60;

/** What is kept of a batch: the page's own fields, and the server's. */
export interface StoredBatch {
  v: 1;
  rcv: number;
  sent: number | null;
  p: string;
  vid: string;
  ip: string;
  ua: string;
  /** Agent parsed elsewhere (history imported from MySQL has no user agent) */
  ag?: { browser: string; version: string; os: string; device: string; engine: string };
  geo: Record<string, unknown>;
  hd: Record<string, string>;
  ctx: Record<string, unknown>;
  e: unknown[];
  m: unknown[];
}

export async function handleCollect(request: Request, env: Env): Promise<Response> {
  if (request.method === 'OPTIONS') return new Response(null, { status: 204 });
  if (request.method !== 'POST') return new Response('Use POST.', { status: 405 });
  if (!originAllowed(request, env)) return new Response('Not from this site.', { status: 403 });

  const text = await readText(request, MAX_BYTES);
  if (text === null) return new Response('Batch too large.', { status: 413 });
  let batch: Record<string, unknown>;
  try {
    batch = JSON.parse(text);
  } catch {
    return new Response('The batch is not JSON.', { status: 400 });
  }
  if (!batch || typeof batch !== 'object' || batch.v !== 1) return new Response('Unknown batch version.', { status: 400 });
  const events = batch.e ?? [];
  const messages = batch.m ?? [];
  if (!Array.isArray(events) || !Array.isArray(messages)) return new Response('"e" and "m" must be lists.', { status: 400 });
  if (events.length > MAX_EVENTS || messages.length > MAX_MESSAGES) return new Response('Too many items in one batch.', { status: 400 });
  if (!events.length && !messages.length) return new Response(null, { status: 204 });

  const h = request.headers;
  const headers: Record<string, string> = {};
  const keep: [string, string, number][] = [
    ['al', 'Accept-Language', 120],
    ['ch', 'Sec-CH-UA', 200],
    ['chm', 'Sec-CH-UA-Mobile', 4],
    ['chp', 'Sec-CH-UA-Platform', 40],
    ['dnt', 'DNT', 2],
    ['gpc', 'Sec-GPC', 2],
  ];
  for (const [short, name, max] of keep) {
    const value = h.get(name);
    if (value) headers[short] = clip(value, max);
  }

  const stored: StoredBatch = {
    v: 1,
    rcv: Date.now(),
    sent: typeof batch.sent === 'number' && Number.isFinite(batch.sent) ? batch.sent : null,
    p: typeof batch.p === 'string' && /^[A-Za-z0-9_-]{1,20}$/.test(batch.p) ? batch.p : env.PROFILE_ID,
    vid: typeof batch.vid === 'string' ? clip(batch.vid, 64) : '',
    ip: clientIp(request),
    ua: clip(h.get('User-Agent') ?? '', 512),
    geo: geoOf(request) as Record<string, unknown>,
    hd: headers,
    ctx: batch.ctx && typeof batch.ctx === 'object' && !Array.isArray(batch.ctx) ? (batch.ctx as Record<string, unknown>) : {},
    e: events,
    m: messages,
  };

  try {
    await insertBatch(env, stored.rcv, await gzip(JSON.stringify(stored)), messages.length ? 1 : 0);
  } catch (error) {
    console.error('collect: not stored', String(error));
    return new Response('The batch could not be stored.', { status: 500 });
  }
  return new Response(null, { status: 204 });
}
