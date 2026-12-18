/**
 * Publishing a content save: the site and SyncBot read /data/portfolio.json as
 * a static file (never the Worker, never limited), so a save in the admin has
 * to become a new static file. The Worker commits the file to the site's GitHub
 * repository; the host's the build service sees the push, builds the site and
 * deploys it, with the new file, in about two to three minutes.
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
  const bytes = new TextEncoder().encode(text);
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

/** Commits $text as a data file (portfolio.json unless $name says otherwise). Returns what happened, for the admin's message. */
export async function publishContent(env: Env, text: string, message: string, name = 'portfolio.json'): Promise<Published> {
  if (!publishing(env)) return { ok: false, detail: 'publishing is not set up (the secret GITHUB_TOKEN)' };
  const repo = env.GITHUB_REPO!;
  const branch = env.GITHUB_BRANCH || 'main';
  const path = dataPath(env, name);
  const api = `https://api.github.com/repos/${repo}/contents/${path.split('/').map(encodeURIComponent).join('/')}`;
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
