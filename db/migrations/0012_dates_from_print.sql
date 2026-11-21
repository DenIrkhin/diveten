-- 0012_dates_from_print.sql
-- meet.dates_from_print is 1 when the meet's dates are the print stamps of its booklet's results
-- pages (the booklet prints no meet dates). Ingest and re-reads write it with the dates, never on an
-- edited meet; any save of the meet's edit form in /admin sets it to 0.
-- Additive only: a Worker still running the previous code ignores the column.
ALTER TABLE meet ADD COLUMN dates_from_print INTEGER NOT NULL DEFAULT 0 CHECK (dates_from_print IN (0, 1));
