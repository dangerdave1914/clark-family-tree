-- "This is me": a phone that proved it holds a passkey not yet tied to anyone gets a ticket (HttpOnly cookie, stored
-- here only as a hash). When that phone sends in the "add yourself" form, the submission carries the passkey, and the
-- organizer's approval ties the passkey to the new (or merged) entry.
CREATE TABLE IF NOT EXISTS pk_tickets (
  id_hash TEXT PRIMARY KEY,
  cred_id TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
ALTER TABLE submissions ADD COLUMN cred TEXT;
