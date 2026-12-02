-- Middle names and suffixes (Jr., Sr., II, III) so namesakes can be told apart.
ALTER TABLE people ADD COLUMN middle TEXT;
ALTER TABLE people ADD COLUMN suffix TEXT;
