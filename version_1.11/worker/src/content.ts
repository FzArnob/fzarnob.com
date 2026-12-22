/**
 * The site's content: data/portfolio.json and data/gaming_videos.json.
 *
 * The admin keeps its saves in the archive's A1 (table content), with earlier
 * versions; the site reads the published static files (src/publish.ts). The
 * same paths can still be answered from here, from the saved copy or the one
 * built into the site, kept five minutes in the cache.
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

function etagOf(text: string): Promise<string> {
  return sha256Hex(text).then((hex) => '"' + hex.slice(0, 20) + '"');
}

/** How long after a Sync live the build may still be publishing it, so the site's file is legitimately older. */
const PUBLISH_GRACE = 20 * 60 * 1000;

/**
 * Whether the site's portfolio.json has moved on without the admin: changed by
 * a commit made outside it (a hand edit in the repository) since its last Sync
 * live. The admin edits its own saved copy, and Sync live publishes that copy
 * whole, so in that case a save and Sync live would quietly undo the commit.
 *
 * Told apart from the admin's own unsynced saves by the fingerprint of what it
 * last published: the site's file still matching that means nothing changed
 * behind its back. Null when the two agree, when the admin has never published
 * (nothing to compare with), or just after a Sync live while the build runs.
 */
export async function siteChanged(env: Env): Promise<{ text: string; unsynced: boolean } | null> {
  const saved = await readContentRow(env, 'portfolio');
  const published = await readContentRow(env, 'published');
  if (!saved || !published) return null;
  let last: { etag?: string; at?: number };
  try {
    last = JSON.parse(published.json) as { etag?: string; at?: number };
  } catch {
    return null;
  }
  if (!last.etag || Date.now() - (last.at ?? 0) < PUBLISH_GRACE) return null;
  let text: string;
  try {
    text = await builtIn(env, 'portfolio');
  } catch {
    return null;
  }
  const site = await etagOf(text);
  if (site === last.etag || site === saved.etag) return null;
  return { text, unsynced: saved.etag !== last.etag };
}

/**
 * Makes the site's file the admin's saved copy, marked as published (it is
 * what the site shows). The copy it replaces is kept under Earlier versions.
 */
export async function takeSiteCopy(env: Env, text: string, cacheBase: string): Promise<void> {
  JSON.parse(text); // must be JSON before it replaces anything
  await writeContent(env, 'portfolio', text, true, cacheBase);
  await markPublished(env, 'taken from the site');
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
    /* no cache here (local development): nothing to clear */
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
