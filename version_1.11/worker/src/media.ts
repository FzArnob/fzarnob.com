/**
 * Pictures uploaded in the admin.
 *
 * The admin's page makes every picture ready in the browser before it is sent:
 * the full picture (at most 2560 px on its long side) and smaller copies 480
 * and 1200 px wide, all WebP, named after the picture with its size in the
 * name, so the site knows its shape before it loads:
 *
 *   sunset-3f9a2c1b_2560x1440.webp        the full picture (the viewer, downloads)
 *   sunset-3f9a2c1b_2560x1440.w1200.webp  pages
 *   sunset-3f9a2c1b_2560x1440.w480.webp   thumbnails and lists
 *
 * They wait here (A1, table media) until Sync live, which commits them to the
 * repository with the content in one commit, so they become static files of
 * the site at /media/ in the same build (served like the rest of the site,
 * with no application code). Until then the admin shows them from here. Once
 * the site serves a picture, its copy here is let go (cleanup, from the minute job).
 */

import type { Env } from './env';

/** A picture's file name: name_WxH.webp, or a smaller copy name_WxH.wNNN.webp. */
export const MEDIA_NAME = /^[a-z0-9](?:[a-z0-9-]{0,78}[a-z0-9])?_\d{1,5}x\d{1,5}(?:\.w\d{2,4})?\.webp$/;
/** The largest file a row takes comfortably (the database's limit is about 2 MB). */
export const MEDIA_MAX_BYTES = 1_900_000;
/** Unused uploads (never synced, in no content) are let go after this long. */
const UNUSED_DAYS = 14;

let ready = false;
/** The table, made the first time it is needed: no separate migration to run. */
async function ensure(env: Env): Promise<void> {
  if (ready) return;
  await env.A1.prepare(
    'CREATE TABLE IF NOT EXISTS media (name TEXT PRIMARY KEY, body BLOB NOT NULL, size INTEGER NOT NULL, created INTEGER NOT NULL, published INTEGER NOT NULL DEFAULT 0) WITHOUT ROWID',
  ).run();
  ready = true;
}

function bytesOf(blob: unknown): Uint8Array {
  if (blob instanceof Uint8Array) return blob;
  if (blob instanceof ArrayBuffer) return new Uint8Array(blob);
  if (Array.isArray(blob)) return new Uint8Array(blob as number[]);
  return new Uint8Array();
}

/** Whether the bytes are a WebP picture (RIFF....WEBP). */
export function isWebp(bytes: Uint8Array): boolean {
  const text = (from: number, to: number) => String.fromCharCode(...bytes.subarray(from, to));
  return bytes.length > 16 && text(0, 4) === 'RIFF' && text(8, 12) === 'WEBP';
}

/** Keeps an uploaded file until Sync live. Returns an error message, or null. */
export async function storeMedia(env: Env, name: string, bytes: Uint8Array): Promise<string | null> {
  if (!MEDIA_NAME.test(name)) return `"${name}" is not a picture name the admin makes.`;
  if (bytes.length > MEDIA_MAX_BYTES) return `${name} is too large (${(bytes.length / 1e6).toFixed(1)} MB; at most 1.9 MB).`;
  if (!isWebp(bytes)) return `${name} is not a WebP picture.`;
  await ensure(env);
  await env.A1.prepare('INSERT INTO media (name, body, size, created, published) VALUES (?, ?, ?, ?, 0) ON CONFLICT (name) DO NOTHING')
    .bind(name, bytes, bytes.length, Date.now())
    .run();
  return null;
}

/** A picture kept here, for the admin's preview. */
export async function readMedia(env: Env, name: string): Promise<Uint8Array | null> {
  if (!MEDIA_NAME.test(name)) return null;
  await ensure(env);
  const row = await env.A1.prepare('SELECT body FROM media WHERE name = ?').bind(name).first<{ body: unknown }>();
  return row ? bytesOf(row.body) : null;
}

/** Every /media/ file the content refers to, with the smaller copies that go with each. */
export function mediaIn(text: string): Set<string> {
  const names = new Set<string>();
  for (const match of text.matchAll(/\/media\/([a-z0-9-]+_\d{1,5}x\d{1,5})\.webp/g)) {
    const base = match[1];
    names.add(`${base}.webp`);
    const width = Number(/_(\d+)x/.exec(base)?.[1] ?? 0);
    for (const w of [480, 1200]) if (w < width) names.add(`${base}.w${w}.webp`);
  }
  return names;
}

/** The pictures the content uses that are still only here: they go with the next Sync live. */
export async function waitingFor(env: Env, text: string): Promise<{ name: string; body: Uint8Array }[]> {
  const wanted = [...mediaIn(text)];
  if (!wanted.length) return [];
  await ensure(env);
  const out: { name: string; body: Uint8Array }[] = [];
  // Small batches: a statement takes only so many parameters.
  for (let i = 0; i < wanted.length; i += 50) {
    const part = wanted.slice(i, i + 50);
    const rows = (
      await env.A1.prepare(`SELECT name, body FROM media WHERE published = 0 AND name IN (${part.map(() => '?').join(',')})`)
        .bind(...part)
        .all<{ name: string; body: unknown }>()
    ).results;
    for (const row of rows) out.push({ name: row.name, body: bytesOf(row.body) });
  }
  return out;
}

/** How many pictures the content uses that are not on the site yet (the side bar's Sync live note). */
export async function waitingCount(env: Env, text: string): Promise<number> {
  const wanted = [...mediaIn(text)];
  if (!wanted.length) return 0;
  await ensure(env);
  let n = 0;
  for (let i = 0; i < wanted.length; i += 50) {
    const part = wanted.slice(i, i + 50);
    n += (await env.A1.prepare(`SELECT COUNT(*) AS n FROM media WHERE published = 0 AND name IN (${part.map(() => '?').join(',')})`).bind(...part).first<{ n: number }>())?.n ?? 0;
  }
  return n;
}

export async function markMediaPublished(env: Env, names: string[]): Promise<void> {
  if (!names.length) return;
  await ensure(env);
  for (let i = 0; i < names.length; i += 50) {
    const part = names.slice(i, i + 50);
    await env.A1.prepare(`UPDATE media SET published = 1 WHERE name IN (${part.map(() => '?').join(',')})`).bind(...part).run();
  }
}

/** Whether the site already serves the file as a static picture (a missing file answers with the page, not a picture). */
async function live(env: Env, name: string): Promise<boolean> {
  try {
    const response = await env.ASSETS.fetch(new Request(`https://assets.local/media/${name}`, { method: 'HEAD' }));
    return response.ok && (response.headers.get('Content-Type') ?? '').startsWith('image/');
  } catch {
    return false;
  }
}

/**
 * Lets go of what is no longer needed here: synced pictures once the site
 * serves them, and uploads that were never used. A few a run, so it stays light.
 */
export async function cleanupMedia(env: Env, contentText: string): Promise<number> {
  await ensure(env);
  let dropped = 0;
  const synced = (await env.A1.prepare('SELECT name FROM media WHERE published = 1 LIMIT 20').all<{ name: string }>()).results;
  for (const { name } of synced) {
    if (await live(env, name)) {
      await env.A1.prepare('DELETE FROM media WHERE name = ?').bind(name).run();
      dropped++;
    }
  }
  const used = mediaIn(contentText);
  const old = (
    await env.A1.prepare('SELECT name FROM media WHERE published = 0 AND created < ? LIMIT 50').bind(Date.now() - UNUSED_DAYS * 86_400_000).all<{ name: string }>()
  ).results;
  for (const { name } of old) {
    if (used.has(name)) continue;
    await env.A1.prepare('DELETE FROM media WHERE name = ?').bind(name).run();
    dropped++;
  }
  return dropped;
}
