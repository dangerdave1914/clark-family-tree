-- Per-person settings that follow someone to every phone they sign in on (for now: which look they chose).
CREATE TABLE IF NOT EXISTS prefs (person TEXT NOT NULL, key TEXT NOT NULL, value TEXT, updated_at INTEGER, PRIMARY KEY (person, key));
-- "Invite cousins": a relative makes a link that only lets the person who opens it add themselves.
-- They see nothing of the tree; the organizer approves them like any other "Add yourself".
CREATE TABLE IF NOT EXISTS cousin_invites (id TEXT PRIMARY KEY, token_hash TEXT NOT NULL UNIQUE, by_person TEXT NOT NULL, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, uses INTEGER NOT NULL DEFAULT 0);
