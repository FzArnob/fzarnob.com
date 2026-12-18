/**
 * The site's content: data/portfolio.json and data/gaming_videos.json.
 *
 * The admin saves them to the archive's A1 (table content); the site reads them at the same
 * paths as before. Until something has been saved, the copies built into the
 * site (frontend/dist/data) are served, so a fresh deploy needs no seeding.
 *
 * A read costs one Worker request. The answer is kept in the host's cache
 * for five minutes (no SQLite read), and the browser keeps it as long, so a visit
 * asks once. A save clears this location's cache at once; others follow
 * within five minutes.
 */

import type { Env } from './env';
import { sha256Hex } from './lib/util';

export type ContentKey = 'portfolio' | 'gaming_videos' | 'vocab' | 'published' | 'published_gaming';

/**
 * Saved content not yet published (the admin's "Sync live" shows while this is
 * true): the saved portfolio's etag differs from the one last published.
 */
export async function unpublished(env: Env): Promise<boolean> {
  const rows = (await env.A1.prepare("SELECT key, json, etag FROM content WHERE key IN ('portfolio', 'published')").all<{ key: string; json: string; etag: string }>()).results;
  const saved = rows.find((r) => r.key === 'portfolio');
  if (!saved) return false;
  const published = rows.find((r) => r.key === 'published');
  if (!published) return true;
  try {
    return (JSON.parse(published.json) as { etag?: string }).etag !== saved.etag;
  } catch {
    return true;
  }
}

/** Marks the saved portfolio as published. */
export async function markPublished(env: Env, detail: string): Promise<void> {
  const saved = await readContentRow(env, 'portfolio');
  if (!saved) return;
  const json = JSON.stringify({ etag: saved.etag, at: Date.now(), detail });
  await env.A1.prepare('INSERT INTO content (key, json, etag, updated) VALUES (?, ?, ?, ?) ON CONFLICT (key) DO UPDATE SET json = excluded.json, etag = excluded.etag, updated = excluded.updated')
    .bind('published', json, saved.etag, Date.now())
    .run();
}

export const FILES: Record<string, ContentKey> = {
  '/data/portfolio.json': 'portfolio',
  '/data/gaming_videos.json': 'gaming_videos',
};

const MAX_AGE = 300;
const KEEP_HISTORY = 30;

export async function readContentRow(env: Env, key: ContentKey): Promise<{ json: string; etag: string; updated: number } | null> {
  return env.A1.prepare('SELECT json, etag, updated FROM content WHERE key = ?').bind(key).first();
}

/** The built-in copy of a file, from the site's static assets. */
async function builtIn(env: Env, key: ContentKey): Promise<string> {
  const response = await env.ASSETS.fetch(new Request(`https://assets.local/data/${key}.json`));
  if (!response.ok) throw new Error(`The built-in data/${key}.json is missing (${response.status}).`);
  return response.text();
}

/** The current text of a file: the saved one, or the built-in copy. */
export async function loadContent(env: Env, key: ContentKey): Promise<string> {
  const row = await readContentRow(env, key);
  return row ? row.json : builtIn(env, key);
}

/** Whether the file has been saved in the admin (false: the built-in copy is live). */
export async function contentSaved(env: Env, key: ContentKey): Promise<number | null> {
  const row = await env.A1.prepare('SELECT updated FROM content WHERE key = ?').bind(key).first<{ updated: number }>();
  return row ? row.updated : null;
}

/** Saves a file. $backup keeps the previous text in content_history. */
export async function writeContent(env: Env, key: ContentKey, json: string, backup: boolean, cacheBase?: string): Promise<void> {
  const etag = '"' + (await sha256Hex(json)).slice(0, 20) + '"';
  const now = Date.now();
  const statements: SqlStatement[] = [];
  if (backup) {
    // The text as it was before this save, whether saved or built in.
    const before = await loadContent(env, key);
    statements.push(env.A1.prepare('INSERT INTO content_history (key, json, saved) VALUES (?, ?, ?)').bind(key, before, now));
    statements.push(
      env.A1.prepare('DELETE FROM content_history WHERE key = ? AND id NOT IN (SELECT id FROM content_history WHERE key = ? ORDER BY id DESC LIMIT ?)').bind(key, key, KEEP_HISTORY),
    );
  }
  statements.push(
    env.A1.prepare('INSERT INTO content (key, json, etag, updated) VALUES (?, ?, ?, ?) ON CONFLICT (key) DO UPDATE SET json = excluded.json, etag = excluded.etag, updated = excluded.updated').bind(key, json, etag, now),
  );
  await env.A1.batch(statements);
  if (cacheBase) await purge(cacheBase, key);
}

async function purge(base: string, key: ContentKey): Promise<void> {
  try {
    await caches.default.delete(new Request(new URL(`/data/${key}.json`, base).toString()));
  } catch {
    /* no cache here (example.com, local): nothing to clear */
  }
}

/** GET /data/portfolio.json and /data/gaming_videos.json. */
export async function serveContent(request: Request, env: Env, ctx: ExecutionContext, key: ContentKey): Promise<Response> {
  if (request.method !== 'GET' && request.method !== 'HEAD') return new Response('Use GET.', { status: 405 });
  const cacheKey = new Request(new URL(new URL(request.url).pathname, request.url).toString());
  let response: Response | undefined;
  try {
    response = await caches.default.match(cacheKey);
  } catch {
    response = undefined;
  }
  if (!response) {
    const row = await readContentRow(env, key);
    if (!row) {
      // Nothing saved yet: the copy built into the site.
      const asset = await env.ASSETS.fetch(new Request(new URL(`/data/${key}.json`, request.url).toString(), { headers: request.headers }));
      const headers = new Headers(asset.headers);
      headers.set('Cache-Control', `public, max-age=${MAX_AGE}`);
      return new Response(asset.body, { status: asset.status, headers });
    }
    response = new Response(row.json, {
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': `public, max-age=${MAX_AGE}`,
        ETag: row.etag,
        'Last-Modified': new Date(row.updated).toUTCString(),
      },
    });
    try {
      ctx.waitUntil(caches.default.put(cacheKey, response.clone()));
    } catch {
      /* no cache here */
    }
  }
  const etag = response.headers.get('ETag');
  if (etag && request.headers.get('If-None-Match') === etag) {
    return new Response(null, { status: 304, headers: { ETag: etag, 'Cache-Control': `public, max-age=${MAX_AGE}` } });
  }
  return request.method === 'HEAD' ? new Response(null, { headers: response.headers }) : response;
}
