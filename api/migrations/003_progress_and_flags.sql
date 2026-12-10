-- Indexing progress the user can see while a long document is processed.
ALTER TABLE document_versions
  ADD COLUMN progress_stage text,
  ADD COLUMN progress_done  int,
  ADD COLUMN progress_total int,
  -- When the AI service is busy, indexing is retried later instead of failing outright.
  ADD COLUMN retry_at       timestamptz,
  -- Pages whose text addresses AI assistants ("ignore previous instructions ..."). Shown as a
  -- warning so users know what is in documents written by other people; the text is never obeyed.
  ADD COLUMN has_instruction_text boolean NOT NULL DEFAULT false,
  ADD COLUMN instruction_pages int[] NOT NULL DEFAULT '{}';

-- One row per question asked, for the daily quota. Separate from messages, so deleting a
-- conversation does not reset the quota. Holds no question text; removed with the account.
CREATE TABLE question_log (
  user_id    uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX question_log_user_idx ON question_log (user_id, created_at);
