-- The anonymous usage reports (POST /usage). Nothing here points to anyone:
-- no column for an IP, a time, a header, a country, an ID, a version or an
-- install age, and no row per report.
--
-- daily_usage: one row per (UTC day, fact, value), and `n`, how many reports
-- for that day said that value. A report adds 1 to one row per fact whose
-- value is not "0"; a "0" writes nothing and is read back as the group's
-- reports minus the other values. No row holds two facts. (What D1's restore
-- history could still show is in apps/telemetry/README.md.)
CREATE TABLE daily_usage (
  day TEXT NOT NULL,
  fact TEXT NOT NULL,
  value TEXT NOT NULL,
  n INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (day, fact, value)
) WITHOUT ROWID;

-- daily_usage_reports: one row per (UTC day, group), and `n`, how many reports
-- for that day carried that group (inbox, plan, annotate, review). Each group
-- is counted on its own: which groups came together in one report is not kept.
CREATE TABLE daily_usage_reports (
  day TEXT NOT NULL,
  grp TEXT NOT NULL,
  n INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (day, grp)
) WITHOUT ROWID;
