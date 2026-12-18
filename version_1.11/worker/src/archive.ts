/**
 * The archive: nine SQLite databases (A1..A9) beside the summaries (DB).
 *
 * What is kept, by month, as tables made when first needed:
 *   b_YYYYMM  raw batches, one row each as it arrived, gzip JSON
 *             (id, rcv ms, body, k: 1 when it carries SyncBot messages)
 *   v_YYYYMM  visit records, one row per summary step: every visit the step
 *             touched (gzip JSON lines), with the ids it holds in "sids"
 * A month's table lives in one archive (a "part"); when that archive fills,
 * the month goes on in another as part 2. main.archive_tables lists the parts,
 * main.archive_dbs how full each archive is. A1 also holds the contact
 * messages, the site content and the SyncBot conversations (migrations/raw).
 *
 * Letting a month go is a DROP TABLE (no row writes); main keeps every count.
 */

import type { Env } from './env';
import { num } from './env';
import { monthOf } from './lib/util';

export const ARCHIVES = 9;
export type Kind = 'raw' | 'visits';

export interface Part {
  kind: Kind;
  month: string;
  part: number;
  db: number;
  created: number;
  rows: number;
  bytes: number;
  backed_up: number;
  dropped: number;
}

export interface ArchiveDb {
  db: number;
  bytes: number;
  checked: number;
  full: number;
}

const MB = 1024 * 1024;
/** A1 keeps room for the messages, content and conversations it is home to. */
const HOME_RESERVE = 60 * MB;

export function archive(env: Env, db: number): SqlDatabase | null {
  return ((env as unknown as Record<string, SqlDatabase | undefined>)['A' + db] as SqlDatabase | undefined) ?? null;
}

/** The archives this Worker has (A1 always). */
export function archiveNumbers(env: Env): number[] {
  const out: number[] = [];
  for (let i = 1; i <= ARCHIVES; i++) if (archive(env, i)) out.push(i);
  return out;
}

export function tableOf(kind: Kind, month: string): string {
  if (!/^\d{6}$/.test(month)) throw new Error('Bad month: ' + month);
  return (kind === 'raw' ? 'b_' : 'v_') + month;
}

/** The size at which an archive takes no new months. */
export function limitOf(env: Env, db: number): number {
  return num(env.ARCHIVE_DB_MB, 450) * MB - (db === 1 ? HOME_RESERVE : 0);
}

async function createTable(db: SqlDatabase, kind: Kind, table: string): Promise<void> {
  if (kind === 'raw') {
    await db.prepare(`CREATE TABLE IF NOT EXISTS ${table} (id INTEGER PRIMARY KEY, rcv INTEGER NOT NULL, body BLOB NOT NULL, k INTEGER NOT NULL DEFAULT 0)`).run();
  } else {
    await db.batch([
      db.prepare(`CREATE TABLE IF NOT EXISTS ${table} (id INTEGER PRIMARY KEY, step INTEGER NOT NULL, first INTEGER NOT NULL, last INTEGER NOT NULL, n INTEGER NOT NULL, sids TEXT NOT NULL, body BLOB NOT NULL)`),
      db.prepare(`CREATE INDEX IF NOT EXISTS ${table}_last ON ${table} (last)`),
    ]);
  }
}

/* ------------------------------------------------------- the parts list */

let cache: { at: number; parts: Part[]; dbs: ArchiveDb[] } | null = null;
const TTL = 60_000;

/** Every part not let go, oldest first, and the archives' fill (cached a minute in this isolate). */
export async function parts(env: Env, fresh = false): Promise<{ parts: Part[]; dbs: ArchiveDb[] }> {
  if (!fresh && cache && Date.now() - cache.at < TTL) return cache;
  const [p, d] = await env.DB.batch<any>([
    env.DB.prepare('SELECT kind, month, part, db, created, rows, bytes, backed_up, dropped FROM archive_tables WHERE dropped = 0 ORDER BY kind, month, part'),
    env.DB.prepare('SELECT db, bytes, checked, full FROM archive_dbs ORDER BY db'),
  ]);
  cache = { at: Date.now(), parts: p.results as Part[], dbs: d.results as ArchiveDb[] };
  return cache;
}

export function forgetParts(): void {
  cache = null;
}

export async function partsOf(env: Env, kind: Kind, month: string, fresh = false): Promise<Part[]> {
  return (await parts(env, fresh)).parts.filter((p) => p.kind === kind && p.month === month);
}

/** The archive new months go to: the first one with room. */
function activeDb(env: Env, dbs: ArchiveDb[], not?: number): number {
  for (const n of archiveNumbers(env)) {
    if (n === not) continue;
    const row = dbs.find((d) => d.db === n);
    if (!row || (!row.full && row.bytes < limitOf(env, n))) return n;
  }
  // Every archive is full: the least full one (the upkeep job lets old months go).
  const others = archiveNumbers(env).filter((n) => n !== not);
  return others.sort((a, b) => (dbs.find((d) => d.db === a)?.bytes ?? 0) - (dbs.find((d) => d.db === b)?.bytes ?? 0))[0] ?? 1;
}

/** Where a month's new rows go: its newest part, made the first time (one row written). */
export async function target(env: Env, kind: Kind, month: string): Promise<Part> {
  let list = await partsOf(env, kind, month);
  if (!list.length) {
    const { dbs } = await parts(env, true);
    await env.DB.prepare('INSERT INTO archive_tables (kind, month, part, db, created) VALUES (?, ?, 1, ?, ?) ON CONFLICT DO NOTHING')
      .bind(kind, month, activeDb(env, dbs), Date.now())
      .run();
    list = await partsOf(env, kind, month, true);
  }
  return list[list.length - 1];
}

/** The month goes on in another archive (this one is full). */
export async function nextPart(env: Env, kind: Kind, month: string, fullDb: number): Promise<Part> {
  await env.DB.prepare('INSERT INTO archive_dbs (db, bytes, checked, full) VALUES (?, 0, ?, 1) ON CONFLICT (db) DO UPDATE SET full = 1').bind(fullDb, Date.now()).run();
  const { parts: all, dbs } = await parts(env, true);
  const mine = all.filter((p) => p.kind === kind && p.month === month);
  const last = mine[mine.length - 1];
  if (last && last.db !== fullDb) return last; // someone else moved it on already
  const db = activeDb(env, dbs, fullDb);
  await env.DB.prepare('INSERT INTO archive_tables (kind, month, part, db, created) VALUES (?, ?, ?, ?, ?) ON CONFLICT DO NOTHING')
    .bind(kind, month, (last?.part ?? 0) + 1, db, Date.now())
    .run();
  const fresh = await partsOf(env, kind, month, true);
  return fresh[fresh.length - 1];
}

function isFull(error: unknown): boolean {
  return /SQLITE_FULL|database or disk is full|maximum (database|db) size|exceeded.*(size|storage)|storage.*exceeded/i.test(String(error));
}

/** Writes one row to a month's newest part: the table is made, or the month moved on, as needed. */
async function insertRow(env: Env, kind: Kind, month: string, sql: (table: string) => string, values: unknown[]): Promise<Part & { id: number }> {
  let part = await target(env, kind, month);
  const table = tableOf(kind, month);
  for (let attempt = 0; attempt < 4; attempt++) {
    const db = archive(env, part.db);
    if (!db) throw new Error(`Archive A${part.db} is not bound: add it to the deploy config.`);
    try {
      const result = await db.prepare(sql(table)).bind(...values).run();
      return { ...part, id: Number(result.meta.last_row_id) };
    } catch (error) {
      const text = String(error);
      if (/no such table/i.test(text)) await createTable(db, kind, table);
      else if (kind === 'raw' && /(no such column|has no column named):? ?k\b/i.test(text)) await db.prepare(`ALTER TABLE ${table} ADD COLUMN k INTEGER NOT NULL DEFAULT 0`).run();
      else if (isFull(error)) part = await nextPart(env, kind, month, part.db);
      else throw error;
    }
  }
  throw new Error(`Could not write to ${table}.`);
}

/* ------------------------------------------------------------ raw batches */

/** Stores one batch: one row written. $k: 1 when it carries SyncBot messages. */
export async function insertBatch(env: Env, rcv: number, body: Uint8Array, k: number): Promise<void> {
  await insertRow(env, 'raw', monthOf(rcv), (t) => `INSERT INTO ${t} (rcv, body, k) VALUES (?, ?, ?)`, [rcv, body, k]);
}

export interface RawRow {
  ref: string;
  id: number;
  rcv: number;
  body: ArrayBuffer | number[];
}

/** "202612:1:41" (month:part:id); 1.11's first format "202612:41" is part 1. */
export function parseRef(ref: string): { month: string; part: number; id: number } | null {
  const m = /^(\d{6}):(?:(\d{1,3}):)?(\d+)$/.exec(ref);
  return m ? { month: m[1], part: Number(m[2] ?? 1), id: Number(m[3]) } : null;
}

/** Batches by reference, for a visit's steps. Missing ones (a month let go) are left out. */
export async function readRefs(env: Env, refs: string[]): Promise<RawRow[]> {
  const groups = new Map<string, { month: string; part: number; ids: number[] }>();
  for (const ref of refs) {
    const r = parseRef(ref);
    if (!r) continue;
    const key = r.month + ':' + r.part;
    if (!groups.has(key)) groups.set(key, { month: r.month, part: r.part, ids: [] });
    groups.get(key)!.ids.push(r.id);
  }
  const out: RawRow[] = [];
  for (const g of groups.values()) {
    const part = (await partsOf(env, 'raw', g.month)).find((p) => p.part === g.part);
    const db = part ? archive(env, part.db) : null;
    if (!db) continue;
    try {
      const rows = await db.prepare(`SELECT id, rcv, body FROM ${tableOf('raw', g.month)} WHERE id IN (SELECT value FROM json_each(?))`).bind(JSON.stringify(g.ids)).all<RawRow>();
      for (const row of rows.results) out.push({ ...row, ref: `${g.month}:${g.part}:${row.id}` });
    } catch {
      /* the month was let go */
    }
  }
  return out.sort((a, b) => a.rcv - b.rcv);
}

/* ---------------------------------------------------------- visit records */

export interface VisitChunk {
  step: number;
  first: number;
  last: number;
  sids: string[];
  body: Uint8Array;
}

/** One summary step's visit records: one row written. Returns where it went. */
export async function writeVisits(env: Env, now: number, chunk: VisitChunk): Promise<{ month: string; part: number; id: number }> {
  const month = monthOf(now);
  const r = await insertRow(env, 'visits', month, (t) => `INSERT INTO ${t} (step, first, last, n, sids, body) VALUES (?, ?, ?, ?, ?, ?)`, [
    chunk.step,
    chunk.first,
    chunk.last,
    chunk.sids.length,
    ',' + chunk.sids.join(',') + ',',
    chunk.body,
  ]);
  return { month, part: r.part, id: r.id };
}

/** The visit tables of these months, newest part last. */
export async function visitTables(env: Env, months: string[]): Promise<{ month: string; part: number; db: SqlDatabase }[]> {
  const out: { month: string; part: number; db: SqlDatabase }[] = [];
  for (const month of months) {
    for (const p of await partsOf(env, 'visits', month)) {
      const db = archive(env, p.db);
      if (db) out.push({ month, part: p.part, db });
    }
  }
  return out;
}

/* ---------------------------------------------------------------- upkeep */

/** A database's size as the database reports it with every result (null where it does not, as in local development). */
export async function dbSize(db: SqlDatabase): Promise<number | null> {
  try {
    const meta = (await db.prepare('SELECT 1').run()).meta as { size_after?: number };
    return typeof meta.size_after === 'number' ? meta.size_after : null;
  } catch {
    return null;
  }
}

/** Measures every archive, and moves this month on when its archive is nearly full. */
export async function measure(env: Env, now: number): Promise<ArchiveDb[]> {
  const statements: SqlStatement[] = [];
  const out: ArchiveDb[] = [];
  for (const n of archiveNumbers(env)) {
    const bytes = await dbSize(archive(env, n)!);
    if (bytes === null) continue;
    const full = bytes >= limitOf(env, n) ? 1 : 0;
    out.push({ db: n, bytes, checked: now, full });
    statements.push(
      env.DB.prepare('INSERT INTO archive_dbs (db, bytes, checked, full) VALUES (?, ?, ?, ?) ON CONFLICT (db) DO UPDATE SET bytes = excluded.bytes, checked = excluded.checked, full = excluded.full').bind(
        n,
        bytes,
        now,
        full,
      ),
    );
  }
  if (statements.length) await env.DB.batch(statements);
  const { parts: all } = await parts(env, true);
  const month = monthOf(now);
  for (const kind of ['raw', 'visits'] as Kind[]) {
    const mine = all.filter((p) => p.kind === kind && p.month === month);
    const last = mine[mine.length - 1];
    if (last && out.find((d) => d.db === last.db)?.full) await nextPart(env, kind, month, last.db);
  }
  return out;
}

/** Lets a month go: its tables are dropped (no row writes) and marked as dropped. */
export async function dropMonth(env: Env, kind: Kind, month: string): Promise<void> {
  for (const p of await partsOf(env, kind, month, true)) {
    const db = archive(env, p.db);
    if (db) await db.prepare(`DROP TABLE IF EXISTS ${tableOf(kind, month)}`).run();
  }
  await env.DB.prepare('UPDATE archive_tables SET dropped = 1 WHERE kind = ? AND month = ?').bind(kind, month).run();
  forgetParts();
}
