-- 0009_data_version.sql
-- One row counting the writes that can change derived data stored in R2 (the diver index
-- /athletes/index.json serves). Each such write bumps it in the same D1 batch. Additive only.
CREATE TABLE data_version (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  version INTEGER NOT NULL
);
INSERT INTO data_version (id, version) VALUES (1, 0);
