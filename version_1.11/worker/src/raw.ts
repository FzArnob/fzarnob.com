/**
 * The raw database: one table per month (b_202612), one row per batch as it
 * arrived, gzip-compressed. See migrations/raw/0001_init.sql.
 */

import type { Env } from './env';
import { monthOf } from './lib/util';

export function table(month: string): string {
  if (!/^\d{6}$/.test(month)) throw new Error('Bad month: ' + month);
  return 'b_' + month;
}

export async function ensureMonth(env: Env, month: string): Promise<void> {
  await env.RAW.prepare(`CREATE TABLE IF NOT EXISTS ${table(month)} (id INTEGER PRIMARY KEY, rcv INTEGER NOT NULL, body BLOB NOT NULL)`).run();
}

/** Stores one batch: one row written. The month's table is made the first time it is needed. */
export async function insertBatch(env: Env, rcv: number, body: Uint8Array): Promise<void> {
  const month = monthOf(rcv);
  const sql = `INSERT INTO ${table(month)} (rcv, body) VALUES (?, ?)`;
  try {
    await env.RAW.prepare(sql).bind(rcv, body).run();
  } catch (error) {
    if (!/no such table/i.test(String(error))) throw error;
    await ensureMonth(env, month);
    await env.RAW.prepare(sql).bind(rcv, body).run();
  }
}

/** The month tables there are, oldest first. */
export async function months(env: Env): Promise<string[]> {
  const rows = await env.RAW.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name GLOB 'b_[0-9][0-9][0-9][0-9][0-9][0-9]' ORDER BY name").all<{ name: string }>();
  return rows.results.map((r) => r.name.slice(2));
}

/** The newest id in a month's table (0 when empty or missing). */
export async function maxId(env: Env, month: string): Promise<number> {
  try {
    const row = await env.RAW.prepare(`SELECT COALESCE(MAX(id), 0) AS n FROM ${table(month)}`).first<{ n: number }>();
    return row?.n ?? 0;
  } catch {
    return 0;
  }
}

/** Batches by reference ("202612:41"), for a visit's steps. Missing ones (a dropped month) are left out. */
export async function readRefs(env: Env, refs: string[]): Promise<{ ref: string; rcv: number; body: ArrayBuffer | number[] }[]> {
  const byMonth = new Map<string, number[]>();
  for (const ref of refs) {
    const [month, id] = ref.split(':');
    if (!/^\d{6}$/.test(month) || !/^\d+$/.test(id)) continue;
    if (!byMonth.has(month)) byMonth.set(month, []);
    byMonth.get(month)!.push(Number(id));
  }
  const out: { ref: string; rcv: number; body: ArrayBuffer | number[] }[] = [];
  for (const [month, ids] of byMonth) {
    try {
      const rows = await env.RAW.prepare(`SELECT id, rcv, body FROM ${table(month)} WHERE id IN (SELECT value FROM json_each(?))`).bind(JSON.stringify(ids)).all<{ id: number; rcv: number; body: ArrayBuffer | number[] }>();
      for (const row of rows.results) out.push({ ref: month + ':' + row.id, rcv: row.rcv, body: row.body });
    } catch {
      /* the month was dropped */
    }
  }
  return out.sort((a, b) => a.rcv - b.rcv);
}

export async function dropMonth(env: Env, month: string): Promise<void> {
  await env.RAW.prepare(`DROP TABLE IF EXISTS ${table(month)}`).run();
}
