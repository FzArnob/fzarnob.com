-- Portfolio 1.11: A1 (the old fzarnob-raw) is also home to what is not a
-- summary and not a raw batch: contact messages, the site content and its
-- earlier versions, and SyncBot conversations in full. Raw batches (b_YYYYMM)
-- and visit records (v_YYYYMM) are month tables made when first needed, here
-- and in A2..A9 (src/archive.ts).

-- The contact form's messages.
CREATE TABLE IF NOT EXISTS messages (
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
CREATE INDEX IF NOT EXISTS messages_created ON messages (created);

-- Site content edited in the admin: portfolio.json, gaming_videos.json, and the
-- small vocabulary the summaries take from the profile.
CREATE TABLE IF NOT EXISTS content (
  key TEXT PRIMARY KEY,
  json TEXT NOT NULL,
  etag TEXT NOT NULL,
  updated INTEGER NOT NULL
);

-- A copy of portfolio.json from before each save (the newest 30 are kept).
CREATE TABLE IF NOT EXISTS content_history (
  id INTEGER PRIMARY KEY,
  key TEXT NOT NULL,
  json TEXT NOT NULL,
  saved INTEGER NOT NULL
);

-- SyncBot conversations in full, as the visitor had them (built by the summaries).
-- msgs: JSON list {id, r: user|bot, t: text, k: kind, m: model, w: web, o: outcome, x: meta, at: ms, sp: step}
CREATE TABLE IF NOT EXISTS chats (
  chat_id TEXT PRIMARY KEY,
  fp TEXT NOT NULL,                  -- the device that began it: nobody else can add to it
  sid TEXT,
  vm TEXT NOT NULL DEFAULT '',       -- month of the visit record it links to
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
  returning_visitor INTEGER NOT NULL DEFAULT 0,
  channel TEXT NOT NULL DEFAULT '',
  step INTEGER NOT NULL DEFAULT 0,
  msgs TEXT NOT NULL DEFAULT '[]'
);
CREATE INDEX IF NOT EXISTS chats_last ON chats (last_at);
CREATE INDEX IF NOT EXISTS chats_sid ON chats (sid);
