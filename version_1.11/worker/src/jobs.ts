/**
 * The minute job (cron "* * * * *"). Most minutes it only reads one row:
 *   - the summaries: a run every ROLLUP_EVERY_MINUTES (2 hours), done in
 *     steps, one a minute, until it is through (src/rollup);
 *   - between runs: fold a finished day's unique counters into its month's;
 *   - every 10 minutes: Discord notifications that did not go out;
 *   - hourly: measure the archives, move a filling month on to the next one,
 *     and let the oldest month go when all of them together near full;
 *   - daily: refresh the gaming videos;
 *   - hourly: let go of uploaded pictures the site now serves itself (src/media.ts).
 * One thing per invocation: each has 10 ms of CPU on the free plan.
 */

import type { Env } from './env';
import { archiveNumbers, dropMonth, limitOf, measure, parts } from './archive';
import { retryWaiting } from './discord';
import { refreshGaming } from './gaming';
import { monthOf } from './lib/util';
import { loadContent } from './content';
import { cleanupMedia } from './media';
import { compactDay, tick } from './rollup/rollup';
import { getVocab } from './rollup/vocab';

const MINUTE = 60_000;

async function due(env: Env, name: string, every: number, now: number): Promise<boolean> {
  const row = await env.DB.prepare('SELECT last_run FROM jobs WHERE name = ?').bind(name).first<{ last_run: number }>();
  return !row || now - row.last_run >= every;
}

export async function done(env: Env, name: string, now: number, detail: string): Promise<void> {
  await env.DB.prepare('INSERT INTO jobs (name, last_run, detail) VALUES (?, ?, ?) ON CONFLICT (name) DO UPDATE SET last_run = excluded.last_run, detail = excluded.detail')
    .bind(name, now, detail.slice(0, 500))
    .run();
}

export async function scheduled(env: Env, scheduledTime: number): Promise<void> {
  const now = scheduledTime || Date.now();
  const minute = new Date(now).getUTCMinutes();

  if (minute % 10 === 3) {
    if (await due(env, 'notify', 9 * MINUTE, now)) {
      const sent = await retryWaiting(env);
      await done(env, 'notify', now, `${sent} sent`);
    }
    return;
  }
  if (minute === 17) {
    if (await due(env, 'archive', 50 * MINUTE, now)) await done(env, 'archive', now, await upkeep(env, now));
    return;
  }
  if (minute === 47) {
    if (await due(env, 'media', 50 * MINUTE, now)) {
      let dropped = 0;
      try {
        dropped = await cleanupMedia(env, await loadContent(env, 'portfolio'));
      } catch (error) {
        console.error('media cleanup failed', String(error));
      }
      await done(env, 'media', now, `${dropped} let go`);
    }
    return;
  }
  if (minute === 37 && new Date(now).getUTCHours() === 21) {
    // 03:37 in Dhaka: the gaming list, once a day.
    if (await due(env, 'gaming', 23 * 60 * MINUTE, now)) {
      let base: string | undefined;
      try {
        base = (await getVocab(env)).base || undefined;
      } catch {
        base = undefined;
      }
      const result = await refreshGaming(env, base);
      await done(env, 'gaming', now, result.success ? `${result.total_videos} videos${result.published ? ', ' + result.published : ''}` : 'failed: ' + result.message);
    }
    return;
  }
  const what = await tick(env, now);
  if (what === 'idle') await compactDay(env, now);
}

/**
 * Measures the archives (and moves this month on when its archive is full).
 * When all of them together pass 90%, lets the oldest month go, one already
 * backed up first. Never this month or the last, nor one the summaries have
 * not read yet. Returns what it did, for the jobs table.
 */
export async function upkeep(env: Env, now: number): Promise<string> {
  const dbs = await measure(env, now);
  if (!dbs.length) return 'sizes not reported here';
  const used = dbs.reduce((n, d) => n + d.bytes, 0);
  const capacity = archiveNumbers(env).reduce((n, db) => n + limitOf(env, db), 0);
  const share = used / capacity;
  let note = `archives ${(used / 1048576).toFixed(1)} MB of ${(capacity / 1048576).toFixed(0)} MB`;
  if (share < 0.9) return note;

  const state = await env.DB.prepare('SELECT cur_month FROM rollup_state WHERE id = 1').first<{ cur_month: string }>();
  const thisMonth = monthOf(now);
  const lastMonth = monthOf(Date.UTC(Number(thisMonth.slice(0, 4)), Number(thisMonth.slice(4)) - 2, 15));
  const months = [...new Set((await parts(env, true)).parts.map((p) => p.month))].filter(
    (m) => m < lastMonth && (!state?.cur_month || m < state.cur_month),
  );
  const backed = (await parts(env)).parts;
  const pick =
    months.find((m) => backed.filter((p) => p.month === m).every((p) => p.backed_up)) ?? months[0];
  if (!pick) return note + ' · nearly full, and no month can be let go yet';
  await dropMonth(env, 'raw', pick);
  await dropMonth(env, 'visits', pick);
  note += ` · let ${pick} go${backed.filter((p) => p.month === pick).every((p) => p.backed_up) ? ' (backed up)' : ' (NOT backed up)'}`;
  console.warn('archive:', note);
  return note;
}
