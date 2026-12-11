-- Private plans: trusts, money, land, insurance. Only the owner (signed in as themselves) can create, read or change them.
-- The organizer has no access path in the app. The owner sets the rules:
--   timing:         'life'  = meant to pass during their lifetime, 'after' = after they pass
--   recipient_sees: 'now'   = the recipient can see it now, 'after' = only after the owner passes
--   family_sees:    'no' | 'after' | 'now' = whether the rest of the family sees *that* someone receives it (title + name, never details)
CREATE TABLE IF NOT EXISTS private_items (
  id TEXT PRIMARY KEY,
  owner TEXT NOT NULL,
  kind TEXT NOT NULL,
  title TEXT NOT NULL,
  details TEXT,
  recipient TEXT,
  recipient_text TEXT,
  timing TEXT NOT NULL DEFAULT 'after',
  recipient_sees TEXT NOT NULL DEFAULT 'after',
  family_sees TEXT NOT NULL DEFAULT 'no',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS private_owner ON private_items(owner);
CREATE INDEX IF NOT EXISTS private_recipient ON private_items(recipient);
