-- Portfolio 1.11: the main database (binding DB).
--
-- The browser sends visitor actions and SyncBot messages in batches; each batch
-- is stored as one compressed row in the RAW database (one write). The minute
-- job (src/rollup) reads new batches once, in order, and adds them to the
-- tables below: per-day counts, one row per visit, one per visitor and
-- visitor-day, one per SyncBot chat. Nothing here is rebuilt by scanning raw
-- events, so the cost of a visit is a few row writes however long the history.
--
-- Write costs (SQLite counts every row and index entry written): the tables that
-- change often are WITHOUT ROWID with no or one secondary index.

-- Where the summaries are up to, and how fast a step may go. One row.
CREATE TABLE rollup_state (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  -- The next raw batch to read: month table b_<cur_month>, ids above cur_id
  cur_month TEXT NOT NULL DEFAULT '',
  cur_id INTEGER NOT NULL DEFAULT 0,
  -- Compressed bytes a step may read; shrinks after a step that did not finish
  step_bytes INTEGER NOT NULL DEFAULT 120000,
  -- The step under way: if it is still set when the next step begins, it failed
  attempt_month TEXT NOT NULL DEFAULT '',
  attempt_id INTEGER NOT NULL DEFAULT -1,
  attempt_at INTEGER NOT NULL DEFAULT 0,
  attempts INTEGER NOT NULL DEFAULT 0,
  -- Rows written by the summaries on writes_day (UTC), against ROLLUP_DAILY_WRITES
  writes_day TEXT NOT NULL DEFAULT '',
  writes INTEGER NOT NULL DEFAULT 0,
  -- Progress of a catch-up, in batches, for the admin's progress bar
  run_total INTEGER NOT NULL DEFAULT 0,
  run_done INTEGER NOT NULL DEFAULT 0,
  batches INTEGER NOT NULL DEFAULT 0,
  skipped INTEGER NOT NULL DEFAULT 0,
  last_step INTEGER NOT NULL DEFAULT 0,
  -- The guard: a step's update sets it to 1 only if the cursor is still where
  -- the step began, so two steps can never both add the same batches
  ok INTEGER NOT NULL DEFAULT 1 CHECK (ok = 1)
);
INSERT INTO rollup_state (id) VALUES (1);

-- Raw months the summaries have read, and how big they are (for the raw size limit).
CREATE TABLE raw_months (
  month TEXT PRIMARY KEY,
  batches INTEGER NOT NULL DEFAULT 0,
  bytes INTEGER NOT NULL DEFAULT 0,
  -- 1 once the table was dropped to make room: its visits keep their summaries, not their steps
  dropped INTEGER NOT NULL DEFAULT 0
) WITHOUT ROWID;

-- Counts per day: metric + dimension (page, section, project, question...).
CREATE TABLE stats_daily (
  metric TEXT NOT NULL,
  day TEXT NOT NULL,
  dim TEXT NOT NULL DEFAULT '',
  value INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (metric, day, dim)
) WITHOUT ROWID;

-- One row per visit (the browser tab's session), on the day it began.
CREATE TABLE sessions (
  sid TEXT PRIMARY KEY,
  day TEXT NOT NULL,
  started INTEGER NOT NULL,          -- unix ms
  fp TEXT NOT NULL,                  -- the visitor's device id
  vkey INTEGER NOT NULL,             -- fp as a number, for distinct counts
  seconds INTEGER NOT NULL DEFAULT 0,
  pages INTEGER NOT NULL DEFAULT 0,
  events INTEGER NOT NULL DEFAULT 0,
  entry_page TEXT NOT NULL DEFAULT '',
  exit_page TEXT NOT NULL DEFAULT '',
  path TEXT NOT NULL DEFAULT '[]',   -- JSON: pages in order, goals marked with #
  channel TEXT NOT NULL DEFAULT 'Direct',
  referrer_host TEXT NOT NULL DEFAULT '',
  campaign TEXT NOT NULL DEFAULT '',
  country TEXT NOT NULL DEFAULT '',
  city TEXT NOT NULL DEFAULT '',
  device_type TEXT NOT NULL DEFAULT '',
  browser TEXT NOT NULL DEFAULT '',
  os TEXT NOT NULL DEFAULT '',
  is_returning INTEGER NOT NULL DEFAULT 0,
  engaged INTEGER NOT NULL DEFAULT 0,
  -- Furthest step: 0 arrived, 1 read on, 2 explored, 3 engaged deeply, 4 reached out
  stage INTEGER NOT NULL DEFAULT 0,
  outcome TEXT NOT NULL DEFAULT '',
  -- Raw batches holding the visit's steps: ["202612:41", ...]
  b TEXT NOT NULL DEFAULT '[]',
  -- Everything the visit's later batches need to carry on from (JSON)
  st TEXT NOT NULL DEFAULT '{}'
) WITHOUT ROWID;
-- A period's visits, and the newest ones
CREATE INDEX sessions_day ON sessions (day, started);

-- One row per visitor (device id): first and last day seen.
CREATE TABLE visitors (
  fp TEXT PRIMARY KEY,
  vkey INTEGER NOT NULL,
  first_day TEXT NOT NULL,
  last_day TEXT NOT NULL,
  sessions INTEGER NOT NULL DEFAULT 0
) WITHOUT ROWID;

-- One row per visitor per day: distinct visitors over any period, and who they are.
CREATE TABLE visitor_days (
  day TEXT NOT NULL,
  vkey INTEGER NOT NULL,
  fp TEXT NOT NULL,
  is_new INTEGER NOT NULL DEFAULT 0,
  sessions INTEGER NOT NULL DEFAULT 0,
  country TEXT NOT NULL DEFAULT '',
  city TEXT NOT NULL DEFAULT '',
  device_type TEXT NOT NULL DEFAULT '',
  browser TEXT NOT NULL DEFAULT '',
  os TEXT NOT NULL DEFAULT '',
  screen TEXT NOT NULL DEFAULT '',
  lang TEXT NOT NULL DEFAULT '',
  network TEXT NOT NULL DEFAULT '',
  PRIMARY KEY (day, vkey)
) WITHOUT ROWID;

-- SyncBot conversations in full, as the visitor had them.
CREATE TABLE chats (
  chat_id TEXT PRIMARY KEY,
  fp TEXT NOT NULL,                  -- the device that began it: nobody else can add to it
  sid TEXT,
  day TEXT NOT NULL,
  title TEXT NOT NULL DEFAULT '',
  started INTEGER NOT NULL,
  last_at INTEGER NOT NULL,
  country TEXT NOT NULL DEFAULT '',
  city TEXT NOT NULL DEFAULT '',
  device_type TEXT NOT NULL DEFAULT '',
  browser TEXT NOT NULL DEFAULT '',
  os TEXT NOT NULL DEFAULT '',
  questions INTEGER NOT NULL DEFAULT 0,
  answers INTEGER NOT NULL DEFAULT 0,
  error INTEGER NOT NULL DEFAULT 0,
  web INTEGER NOT NULL DEFAULT 0,
  model TEXT NOT NULL DEFAULT '',
  -- JSON list: {id, r: user|bot, t: text, k: kind, m: model, w: web, o: outcome, x: meta, at: ms}
  msgs TEXT NOT NULL DEFAULT '[]'
) WITHOUT ROWID;
CREATE INDEX chats_last ON chats (last_at);
-- A visit's chats (sid never changes once set, so updates do not touch it)
CREATE INDEX chats_sid ON chats (sid);

-- The contact form's messages.
CREATE TABLE messages (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  email TEXT NOT NULL,
  subject TEXT NOT NULL,
  message TEXT NOT NULL,
  created INTEGER NOT NULL,          -- unix ms
  ip TEXT NOT NULL DEFAULT '',
  country TEXT NOT NULL DEFAULT '',
  city TEXT NOT NULL DEFAULT '',
  agent TEXT NOT NULL DEFAULT '',
  fp TEXT NOT NULL DEFAULT '',
  archived INTEGER NOT NULL DEFAULT 0,
  -- The Discord notification: 0 waiting, 1 sent, 2 summed up in a busy hour's note
  notified INTEGER NOT NULL DEFAULT 0,
  notified_at INTEGER
);

-- Site content edited in the admin: portfolio.json, gaming_videos.json, and the
-- small vocabulary the summaries take from the profile.
CREATE TABLE content (
  key TEXT PRIMARY KEY,
  json TEXT NOT NULL,
  etag TEXT NOT NULL,
  updated INTEGER NOT NULL
);

-- A copy of portfolio.json from before each save (the newest 30 are kept).
CREATE TABLE content_history (
  id INTEGER PRIMARY KEY,
  key TEXT NOT NULL,
  json TEXT NOT NULL,
  saved INTEGER NOT NULL
);

-- Failed admin sign-ins per network, for the lockout.
CREATE TABLE login_attempts (
  ip TEXT PRIMARY KEY,
  count INTEGER NOT NULL DEFAULT 0,
  until INTEGER NOT NULL DEFAULT 0
) WITHOUT ROWID;

-- Housekeeping jobs and when they last ran.
CREATE TABLE jobs (
  name TEXT PRIMARY KEY,
  last_run INTEGER NOT NULL DEFAULT 0,
  detail TEXT NOT NULL DEFAULT ''
) WITHOUT ROWID;
