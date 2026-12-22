/**
 * Publishing a content save: the site and SyncBot read /data/portfolio.json as
 * a static file (no application code, never limited), so a save in the admin
 * has to become a new static file. This service commits the file to the site's
 * repository; the build that a push starts publishes the site with it, in
 * about a minute.
 *
 * Needs the secret GITHUB_TOKEN: a fine-grained token for GITHUB_REPO only,
 * with Contents: read and write. Without it, saves are kept (A1) but not published.
 */

import type { Env } from './env';

export interface Published {
  ok: boolean;
  detail: string;
  url?: string;
}

function utf8Base64(text: string): string {
  return bytesBase64(new TextEncoder().encode(text));
}

function bytesBase64(bytes: Uint8Array): string {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

export function publishing(env: Env): boolean {
  return !!env.GITHUB_TOKEN && !!env.GITHUB_REPO;
}

/** The repository path of a file in the site's data folder (next to portfolio.json). */
export function dataPath(env: Env, name: string): string {
  const portfolio = env.GITHUB_CONTENT_PATH || 'version_1.11/data/portfolio.json';
  return portfolio.slice(0, portfolio.lastIndexOf('/') + 1) + name;
}

/** Where the API is: GitHub's, or (GITHUB_API) a stand-in for testing. */
function apiBase(env: Env): string {
  return (env.GITHUB_API || 'https://api.github.com').replace(/\/+$/, '');
}

/** The repository folder the site serves at /media/: frontend/public/media next to the data folder's version. */
export function mediaPath(env: Env, name: string): string {
  if (env.GITHUB_MEDIA_PATH) return env.GITHUB_MEDIA_PATH.replace(/\/+$/, '') + '/' + name;
  const data = dataPath(env, '');
  const version = data.replace(/data\/$/, '');
  return `${version}frontend/public/media/${name}`;
}

/** Commits $text as a data file (portfolio.json unless $name says otherwise). Returns what happened, for the admin's message. */
export async function publishContent(env: Env, text: string, message: string, name = 'portfolio.json'): Promise<Published> {
  if (!publishing(env)) return { ok: false, detail: 'publishing is not set up (the secret GITHUB_TOKEN)' };
  const repo = env.GITHUB_REPO!;
  const branch = env.GITHUB_BRANCH || 'main';
  const path = dataPath(env, name);
  const api = `${apiBase(env)}/repos/${repo}/contents/${path.split('/').map(encodeURIComponent).join('/')}`;
  const headers = {
    Authorization: `Bearer ${env.GITHUB_TOKEN}`,
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
    'User-Agent': 'fzarnob-admin',
  };
  for (let attempt = 0; attempt < 2; attempt++) {
    let sha: string | undefined;
    const current = await fetch(`${api}?ref=${encodeURIComponent(branch)}`, { headers });
    if (current.ok) {
      const file = (await current.json()) as { sha?: string; content?: string };
      sha = file.sha;
      // Nothing changed: nothing to publish.
      if (file.content && file.content.replace(/\s/g, '') === utf8Base64(text)) return { ok: true, detail: 'already published' };
    } else if (current.status !== 404) {
      return { ok: false, detail: `GitHub answered ${current.status} reading the file` };
    }
    const put = await fetch(api, {
      method: 'PUT',
      headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify({ message, content: utf8Base64(text), branch, ...(sha ? { sha } : {}) }),
    });
    if (put.ok) {
      const done = (await put.json()) as { commit?: { sha?: string; html_url?: string } };
      return { ok: true, detail: `committed ${String(done.commit?.sha ?? '').slice(0, 7)}`, url: done.commit?.html_url };
    }
    // The file changed in between (another save): read it again and retry once.
    if (put.status !== 409 && put.status !== 422) {
      let why = '';
      try {
        why = String(((await put.json()) as { message?: string }).message ?? '').slice(0, 200);
      } catch {
        why = '';
      }
      const hint = put.status === 403 || put.status === 404 ? ' (the token needs Contents: Read and write on ' + repo + ')' : put.status === 401 ? ' (the token is wrong or has expired)' : '';
      return { ok: false, detail: `GitHub answered ${put.status} saving the file${why ? ': ' + why : ''}${hint}` };
    }
  }
  return { ok: false, detail: 'the file kept changing on GitHub; try again' };
}

/**
 * Commits several files at once (the content and the pictures it uses), so
 * one build publishes them together: the Git Data API (blobs, a tree, a
 * commit, then the branch moved to it). If the branch moved meanwhile (another
 * commit), it starts again from the new head, once.
 */
export async function publishFiles(
  env: Env,
  files: { path: string; text?: string; bytes?: Uint8Array }[],
  message: string,
): Promise<Published> {
  if (!publishing(env)) return { ok: false, detail: 'publishing is not set up (the secret GITHUB_TOKEN)' };
  const repo = `${apiBase(env)}/repos/${env.GITHUB_REPO}`;
  const branch = env.GITHUB_BRANCH || 'main';
  const headers = {
    Authorization: `Bearer ${env.GITHUB_TOKEN}`,
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
    'User-Agent': 'fzarnob-admin',
    'Content-Type': 'application/json',
  };
  const call = async <T>(method: string, path: string, body?: unknown): Promise<T> => {
    const response = await fetch(repo + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    if (!response.ok) {
      let why = '';
      try {
        why = String(((await response.json()) as { message?: string }).message ?? '').slice(0, 200);
      } catch {
        why = '';
      }
      const error = new Error(`GitHub answered ${response.status}${why ? ': ' + why : ''}`) as Error & { status?: number };
      error.status = response.status;
      throw error;
    }
    return (await response.json()) as T;
  };
  try {
    // The files first: they don't depend on where the branch is.
    const blobs: { path: string; mode: '100644'; type: 'blob'; sha: string }[] = [];
    for (const file of files) {
      const content = file.bytes ? bytesBase64(file.bytes) : utf8Base64(file.text ?? '');
      const blob = await call<{ sha: string }>('POST', '/git/blobs', { content, encoding: 'base64' });
      blobs.push({ path: file.path, mode: '100644', type: 'blob', sha: blob.sha });
    }
    for (let attempt = 0; attempt < 2; attempt++) {
      const ref = await call<{ object: { sha: string } }>('GET', `/git/ref/heads/${encodeURIComponent(branch)}`);
      const head = await call<{ tree: { sha: string } }>('GET', `/git/commits/${ref.object.sha}`);
      const tree = await call<{ sha: string }>('POST', '/git/trees', { base_tree: head.tree.sha, tree: blobs });
      if (tree.sha === head.tree.sha) return { ok: true, detail: 'already published' };
      const commit = await call<{ sha: string; html_url?: string }>('POST', '/git/commits', { message, tree: tree.sha, parents: [ref.object.sha] });
      try {
        await call('PATCH', `/git/refs/heads/${encodeURIComponent(branch)}`, { sha: commit.sha, force: false });
        return { ok: true, detail: `committed ${commit.sha.slice(0, 7)} (${files.length} files)`, url: commit.html_url };
      } catch (error) {
        // Not a fast-forward: the branch moved. Build on the new head.
        if ((error as { status?: number }).status !== 422) throw error;
      }
    }
    return { ok: false, detail: 'the branch kept moving on GitHub; try again' };
  } catch (error) {
    const status = (error as { status?: number }).status;
    const hint = status === 403 || status === 404 ? ' (the token needs Contents: Read and write on ' + env.GITHUB_REPO + ')' : status === 401 ? ' (the token is wrong or has expired)' : '';
    return { ok: false, detail: String(error instanceof Error ? error.message : error) + hint };
  }
}
