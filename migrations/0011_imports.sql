-- Family-tree files brought in by the organizer (GEDCOM from Ancestry, MyHeritage and the like), so a whole import can be undone.
CREATE TABLE IF NOT EXISTS imports (
  id TEXT PRIMARY KEY,
  source TEXT,
  filename TEXT,
  people INTEGER NOT NULL DEFAULT 0,
  unions INTEGER NOT NULL DEFAULT 0,
  linked TEXT,                 -- JSON: people already on the tree given parents by this import [{person, parent_union}]
  created_at INTEGER NOT NULL,
  undone_at INTEGER
);
ALTER TABLE people ADD COLUMN import_batch TEXT;
ALTER TABLE unions ADD COLUMN import_batch TEXT;
CREATE INDEX IF NOT EXISTS people_import ON people(import_batch);
CREATE INDEX IF NOT EXISTS unions_import ON unions(import_batch);
