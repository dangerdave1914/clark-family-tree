-- Estate intake: a family's answers, sorted into the kind of help to talk to a lawyer about.
-- Organizer-only. Value ranges, never account numbers.
CREATE TABLE IF NOT EXISTS intakes (
  id TEXT PRIMARY KEY,
  subject TEXT,            -- person id on the tree, if they're on it
  subject_name TEXT,
  submitter TEXT,
  data TEXT NOT NULL,      -- the answers (JSON)
  routes TEXT NOT NULL,    -- route keys (JSON)
  status TEXT NOT NULL DEFAULT 'new',  -- new | reviewed | referred | closed
  notes TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS intakes_status ON intakes(status, created_at);
