ALTER TABLE diver ADD COLUMN hidden_by_reread INTEGER NOT NULL DEFAULT 0 CHECK (hidden_by_reread IN (0, 1));
CREATE INDEX idx_diver_hidden_by_reread ON diver(id) WHERE hidden_by_reread = 1;
