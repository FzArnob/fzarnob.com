/**
 * The minute job (cron "* * * * *"): summaries every minute, the rest when due.
 *   - summaries: one step (src/rollup) when batches are waiting;
 *   - every 10 minutes: Discord notifications that did not go out;
 *   - daily: refresh the gaming videos; make next month's raw table; keep the
 *     raw history under RAW_KEEP_MB by dropping its oldest summarised month.
 */

import type { Env } from './env';
import { num } from './env';
import { retryWaiting } from './discord';
import { refreshGaming } from './gaming';
import { dropMonth, ensureMonth, months } from './raw';
import { rollupStep } from './rollup/rollup';
import { getVocab } from './rollup/vocab';
import { monthOf, nextMonth } from './lib/util';

const MINUTE = 60_000;

async function due(env: Env, name: string, every: number, now: number): Promise<boolean> {
  const row = await env.DB.prepare('SELECT last_run FROM jobs WHERE name = ?').bind(name).first<{ last_run: number }>();
  return !row || now - row.last_run >= every;
}

async function done(env: Env, name: string, now: number, detail: string): Promise<void> {
  await env.DB.prepare('INSERT INTO jobs (name, last_run, detail) VALUES (?, ?, ?) ON CONFLICT (name) DO UPDATE SET last_run = excluded.last_run, detail = excluded.detail')
    .bind(name, now, detail.slice(0, 500))
    .run();
}

export async function scheduled(env: Env, scheduledTime: number): Promise<void> {
  const now = scheduledTime || Date.now();
  const minute = new Date(now).getUTCMinutes();

  // Housekeeping on its own minutes, so one invocation does one thing (each has 10 ms of CPU).
  if (minute % 10 === 3) {
    if (await due(env, 'notify', 9 * MINUTE, now)) {
      const sent = await retryWaiting(env);
      await done(env, 'notify', now, `${sent} sent`);
    }
    return;
  }
  if (minute === 17) {
    if (await due(env, 'raw', 23 * 60 * MINUTE, now)) await done(env, 'raw', now, await keepRawSmall(env, now));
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
      await done(env, 'gaming', now, result.success ? `${result.total_videos} videos` : 'failed: ' + result.message);
    }
    return;
  }
  await rollupStep(env, false);
}

/** Makes next month's table ahead of time, and drops the oldest summarised months while the raw history is too big. */
async function keepRawSmall(env: Env, now: number): Promise<string> {
  await ensureMonth(env, monthOf(now));
  await ensureMonth(env, nextMonth(monthOf(now)));
  const limit = num(env.RAW_KEEP_MB, 420) * 1024 * 1024;
  const state = await env.DB.prepare('SELECT cur_month FROM rollup_state WHERE id = 1').first<{ cur_month: string }>();
  const sizes = (await env.DB.prepare('SELECT month, bytes FROM raw_months WHERE dropped = 0 ORDER BY month').all<{ month: string; bytes: number }>()).results;
  // Stored bytes plus a quarter for SQLite's own pages.
  let total = sizes.reduce((n, r) => n + r.bytes, 0) * 1.25;
  const dropped: string[] = [];
  const present = new Set(await months(env));
  for (const row of sizes) {
    if (total <= limit) break;
    // Only months the summaries have finished with, and never the current one.
    if (!state || row.month >= state.cur_month || row.month >= monthOf(now)) break;
    if (present.has(row.month)) await dropMonth(env, row.month);
    await env.DB.prepare('UPDATE raw_months SET dropped = 1 WHERE month = ?').bind(row.month).run();
    total -= row.bytes * 1.25;
    dropped.push(row.month);
  }
  return dropped.length ? 'dropped ' + dropped.join(', ') : `raw ${(total / 1048576).toFixed(1)} MB`;
}
