-- "Move someone": a relative drags a person to where they belong. The change is made at once and kept here, so the
-- relative can undo it and the organizer can keep it or put it back. `change` holds only the rows that changed
-- (each before and after), so undoing never touches anything else.
CREATE TABLE IF NOT EXISTS moves (
  id TEXT PRIMARY KEY,
  at INTEGER NOT NULL,
  by_person TEXT,
  person TEXT NOT NULL,
  target TEXT NOT NULL,
  rel TEXT NOT NULL,
  summary TEXT NOT NULL,
  change TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'applied',
  done_by TEXT,
  done_at INTEGER
);
CREATE INDEX IF NOT EXISTS moves_at ON moves (at);
