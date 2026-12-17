-- Security, part 1.
-- The family code lives here once an organizer can change it. member_key signs the "I'm family" cookie; it starts as
-- the code itself (so nobody already in is signed out) and only changes when an organizer signs everyone out.
CREATE TABLE IF NOT EXISTS family_keys (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  code TEXT NOT NULL,
  member_key TEXT NOT NULL,
  changed_at INTEGER NOT NULL
);
-- Limits on tries (wrong family codes, organizer sign-in).
CREATE TABLE IF NOT EXISTS attempts (key TEXT PRIMARY KEY, count INTEGER NOT NULL, window_start INTEGER NOT NULL);
-- Organizer passkeys, kept apart from relatives' passkeys.
CREATE TABLE IF NOT EXISTS org_passkeys (
  cred_id TEXT PRIMARY KEY,
  account TEXT NOT NULL,
  public_key TEXT NOT NULL,
  counter INTEGER NOT NULL DEFAULT 0,
  transports TEXT,
  label TEXT,
  created_at INTEGER NOT NULL,
  last_used INTEGER
);
CREATE TABLE IF NOT EXISTS org_pk_challenges (id TEXT PRIMARY KEY, challenge TEXT NOT NULL, account TEXT, expires_at INTEGER NOT NULL);
-- Organizer page sessions from a passkey sign-in (only hashes kept).
CREATE TABLE IF NOT EXISTS org_sessions (token_hash TEXT PRIMARY KEY, created_at INTEGER NOT NULL, last_seen INTEGER NOT NULL, revoked INTEGER NOT NULL DEFAULT 0);
-- Activity log, in the Agent Watch event format. No private content in summaries.
CREATE TABLE IF NOT EXISTS events (
  id TEXT PRIMARY KEY,
  at INTEGER NOT NULL,
  type TEXT NOT NULL,
  severity TEXT NOT NULL,
  summary TEXT NOT NULL,
  needs TEXT NOT NULL DEFAULT 'none',
  subject TEXT,
  group_key TEXT,
  count INTEGER NOT NULL DEFAULT 1
);
CREATE INDEX IF NOT EXISTS events_at ON events (at);
CREATE INDEX IF NOT EXISTS events_group ON events (group_key, at);
