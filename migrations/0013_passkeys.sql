-- Passkeys: a relative's phone proves who they are with Face ID, a fingerprint or the phone's PIN.
-- Each family's passkeys live in that family's own store; nothing here is shared between families.
-- Only public keys are stored. A passkey bound to a person also guards that person's estate (private plans, heirloom
-- pass-downs, the way into Olive); a passkey with no person only restores family membership on a new phone.
CREATE TABLE IF NOT EXISTS passkeys (
  cred_id TEXT PRIMARY KEY,
  person TEXT,
  public_key TEXT NOT NULL,
  counter INTEGER NOT NULL DEFAULT 0,
  transports TEXT,
  synced INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  last_used INTEGER
);
CREATE INDEX IF NOT EXISTS passkeys_person ON passkeys(person);
-- One-time passkey challenges, five minutes each.
CREATE TABLE IF NOT EXISTS pk_challenges (
  id TEXT PRIMARY KEY,
  challenge TEXT NOT NULL,
  kind TEXT NOT NULL,
  person TEXT,
  expires_at INTEGER NOT NULL
);
-- When this personal sign-in last passed a passkey check (estate actions need one within 15 minutes).
ALTER TABLE sessions ADD COLUMN pk_at INTEGER;
