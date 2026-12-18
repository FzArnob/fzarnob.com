-- Portfolio 1.11: the main database keeps summaries only.
--
-- Raw batches, visit records, SyncBot conversations, contact messages and the
-- site content live in the archive databases (A1..A9; A1 is the old
-- fzarnob-raw). What stays here is small and grows by days, not by visits:
-- per-day counts, unique-visitor counters, one short row per visitor, and the
-- summary job's state. Before applying this to a database that has messages or
-- content, copy them to A1 (scripts/move-to-archive.mjs).

DROP TABLE IF EXISTS sessions;
DROP TABLE IF EXISTS visitor_days;
DROP TABLE IF EXISTS chats;
DROP TABLE IF EXISTS messages;
DROP TABLE IF EXISTS content;
DROP TABLE IF EXISTS content_history;
DROP TABLE IF EXISTS raw_months;
DROP TABLE IF EXISTS visitors;
DROP TABLE IF EXISTS stats_daily;
DROP TABLE IF EXISTS rollup_state;

-- Where the summaries are up to. One row.
CREATE TABLE rollup_state (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  -- The next raw batch to read: table b_<cur_month>, part cur_part, ids above cur_id
  cur_month TEXT NOT NULL DEFAULT '',
  cur_part INTEGER NOT NULL DEFAULT 1,
  cur_id INTEGER NOT NULL DEFAULT 0,
  -- Steps committed; archive rows of a higher number belong to a step that did not commit
  step_no INTEGER NOT NULL DEFAULT 0,
  -- Compressed bytes a step may read; shrinks after a step that did not finish
  step_bytes INTEGER NOT NULL DEFAULT 120000,
  -- The step under way ("month:part:id"): if still set when the next begins, it failed
  attempt_key TEXT NOT NULL DEFAULT '',
  attempt_at INTEGER NOT NULL DEFAULT 0,
  attempts INTEGER NOT NULL DEFAULT 0,
  -- Rows written by the summaries on writes_day (UTC), against ROLLUP_DAILY_WRITES
  writes_day TEXT NOT NULL DEFAULT '',
  writes INTEGER NOT NULL DEFAULT 0,
  batches INTEGER NOT NULL DEFAULT 0,
  skipped INTEGER NOT NULL DEFAULT 0,
  last_step INTEGER NOT NULL DEFAULT 0,
  -- The run under way: batches that arrived before run_cutoff (0: none under way)
  run_cutoff INTEGER NOT NULL DEFAULT 0,
  run_started INTEGER NOT NULL DEFAULT 0,
  run_total INTEGER NOT NULL DEFAULT 0,
  run_done INTEGER NOT NULL DEFAULT 0,
  last_run_end INTEGER NOT NULL DEFAULT 0,
  -- The last day whose unique counters are folded into their month's
  compacted TEXT NOT NULL DEFAULT '',
  -- The guard: a step's update sets it to 1 only if the cursor is still where
  -- the step began, so two steps can never both add the same batches
  ok INTEGER NOT NULL DEFAULT 1 CHECK (ok = 1)
);
INSERT INTO rollup_state (id) VALUES (1);

-- Counts per day: metric + dimension (page, section, project, question...).
CREATE TABLE stats_daily (
  metric TEXT NOT NULL,
  day TEXT NOT NULL,
  dim TEXT NOT NULL DEFAULT '',
  value INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (metric, day, dim)
) WITHOUT ROWID;

-- Unique visitors per day ("2026-12-18") and month ("2026-12"): all, new, and by
-- channel, device, country, region, city, postal code, coordinates, time zone,
-- network, browser, system, screen, language. sk: src/lib/uniq.ts, base64.
CREATE TABLE uniq (
  period TEXT NOT NULL,
  metric TEXT NOT NULL,
  dim TEXT NOT NULL DEFAULT '',
  sk TEXT NOT NULL,
  PRIMARY KEY (period, metric, dim)
) WITHOUT ROWID;

-- One row per visitor (device id, hashed): new or returning.
CREATE TABLE visitors (
  vkey INTEGER PRIMARY KEY,
  first_day TEXT NOT NULL,
  last_day TEXT NOT NULL,
  sessions INTEGER NOT NULL DEFAULT 0
);

-- The archive's month tables: which database each part is in, and whether it
-- has been backed up (scripts/backup.mjs) or let go.
CREATE TABLE archive_tables (
  kind TEXT NOT NULL,                 -- raw | visits
  month TEXT NOT NULL,                -- 202612
  part INTEGER NOT NULL,
  db INTEGER NOT NULL,                -- 1..9: binding A1..A9
  created INTEGER NOT NULL,
  rows INTEGER NOT NULL DEFAULT 0,
  bytes INTEGER NOT NULL DEFAULT 0,
  backed_up INTEGER NOT NULL DEFAULT 0,
  dropped INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (kind, month, part)
) WITHOUT ROWID;

-- How full each archive is, as SQLite last reported it.
CREATE TABLE archive_dbs (
  db INTEGER PRIMARY KEY,
  bytes INTEGER NOT NULL DEFAULT 0,
  checked INTEGER NOT NULL DEFAULT 0,
  full INTEGER NOT NULL DEFAULT 0
);
