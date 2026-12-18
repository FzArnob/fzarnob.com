-- Portfolio 1.11: where visits were, in detail (region, city, postal code,
-- coordinates, time zone, network), counted as visits: one row per group and
-- day ("2026-12-18") or month ("2026-12"), every value and its count as JSON.
-- A handful of rows a day instead of a unique-visitor counter per value.
CREATE TABLE detail_daily (
  grp TEXT NOT NULL,
  period TEXT NOT NULL,
  counts TEXT NOT NULL,
  PRIMARY KEY (grp, period)
);
-- Those groups' old unique-visitor counters (the summaries are rebuilt after this).
DELETE FROM uniq WHERE metric IN ('rg', 'ci', 'po', 'll', 'tz', 'net');
