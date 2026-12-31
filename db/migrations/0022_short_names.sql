-- 0022_short_names.sql
-- The one switch that shows divers who may be under 14 as first name and family initial
-- (worker/app/shown-name.ts). Off. Turning it either way raises the data version, so every stored
-- copy of the names is built again.

CREATE TABLE name_display (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  short_under14 INTEGER NOT NULL DEFAULT 0 CHECK (short_under14 IN (0, 1))
);
INSERT INTO name_display (id, short_under14) VALUES (1, 0);

CREATE TRIGGER name_display_switched AFTER UPDATE ON name_display
BEGIN
  UPDATE data_version SET version = version + 1, results_version = results_version + 1 WHERE id = 1;
END;
