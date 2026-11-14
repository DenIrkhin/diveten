-- The season calendar from the newest Plongeon Québec season page, replaced whole when it changes.
CREATE TABLE calendar_season (
  season TEXT PRIMARY KEY CHECK (season GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9][0-9][0-9]'),
  source_url TEXT NOT NULL,
  content_sha256 TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE calendar_entry (
  season TEXT NOT NULL REFERENCES calendar_season (season),
  position INTEGER NOT NULL,
  section TEXT NOT NULL CHECK (section IN ('provincial', 'other', 'regional')),
  title TEXT NOT NULL,
  date_text TEXT,
  start_date TEXT,
  end_date TEXT,
  place TEXT,
  sportity_code TEXT,
  links_json TEXT NOT NULL DEFAULT '[]',
  PRIMARY KEY (season, position)
);

-- A diver merged away in /admin: followed ids and old links map to the diver that was kept.
CREATE TABLE diver_merge (
  discarded_id TEXT PRIMARY KEY,
  kept_id TEXT NOT NULL
);
