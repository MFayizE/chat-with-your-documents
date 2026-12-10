-- Where each page begins inside a chunk's content: [[offset, page], ...].
-- Lets a citation point at the exact page of the quoted words, not the chunk's page range.
ALTER TABLE chunks ADD COLUMN page_map jsonb NOT NULL DEFAULT '[]';
