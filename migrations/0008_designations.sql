-- Designations: who an heirloom is meant to pass to. A recorded wish, not a will.
-- visibility: 'family' = the whole family can see it now; 'after' = hidden until the owner has passed (owner and organizer can always see it).
CREATE TABLE IF NOT EXISTS designations (
  id TEXT PRIMARY KEY,
  heirloom TEXT NOT NULL UNIQUE,
  owner TEXT NOT NULL,
  recipient TEXT,
  recipient_text TEXT,
  visibility TEXT NOT NULL DEFAULT 'family',
  note TEXT,
  set_by TEXT NOT NULL,         -- 'owner' or 'organizer'
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS designations_recipient ON designations(recipient);
