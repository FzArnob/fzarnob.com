-- Portfolio 1.11: the raw database (binding RAW).
--
-- Every tracking batch the site sends is one row, gzip-compressed JSON, in the
-- table of the month it arrived: b_202612, b_202701... (created by the Worker
-- when a month begins). One table per month, so the oldest history can be let
-- go with a DROP TABLE, which costs no row writes, when the database nears its
-- size limit. Each row: id (the table's rowid), rcv (unix ms it arrived), body.
--
-- This migration only records the layout; the month tables are made on demand.
CREATE TABLE raw_layout (
  version INTEGER PRIMARY KEY
);
INSERT INTO raw_layout (version) VALUES (1);
