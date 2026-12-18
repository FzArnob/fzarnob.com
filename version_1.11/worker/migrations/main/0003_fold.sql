-- Portfolio 1.11: steps keep their counts as one row each (step_sums); after a
-- run, the fold adds them to stats_daily and uniq, writing each count once
-- however many steps touched it (src/rollup/rollup.ts, fold).
CREATE TABLE step_sums (
  id INTEGER PRIMARY KEY,
  step INTEGER NOT NULL,
  -- JSON list: ["s", [metric, day, dim, n]] counts, ["u", [metric, day, dim, [visitor hashes]]] new visitors
  body TEXT NOT NULL
);
-- The last step_sums row folded: the fold's guard, as the cursor is a step's.
ALTER TABLE rollup_state ADD COLUMN folded_id INTEGER NOT NULL DEFAULT 0;
-- Smaller steps (they no longer write counts, so smaller costs no writes): about 10 ms of CPU each.
UPDATE rollup_state SET step_bytes = 40000 WHERE id = 1;
