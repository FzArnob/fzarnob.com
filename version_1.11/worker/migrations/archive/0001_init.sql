-- Portfolio 1.11: an archive database (A2..A9).
--
-- Raw batches (b_YYYYMM) and visit records (v_YYYYMM), a month per table, made
-- by the Worker when a month first goes to this archive (src/archive.ts). The
-- summaries' main database lists which archive holds which month.
CREATE TABLE IF NOT EXISTS archive_layout (
  version INTEGER PRIMARY KEY
);
INSERT OR IGNORE INTO archive_layout (version) VALUES (1);
