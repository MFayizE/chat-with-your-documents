CREATE EXTENSION IF NOT EXISTS vector;

CREATE TABLE users (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email         text NOT NULL,
  password_hash text NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX users_email_key ON users (lower(email));

CREATE TABLE sessions (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id     uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash  text NOT NULL UNIQUE,
  expires_at  timestamptz NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX sessions_user_idx ON sessions (user_id);

-- A document is the stable thing the user sees ("Leave policy").
-- Each upload of it is a version; exactly one version is current.
CREATE TABLE documents (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id            uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title              text NOT NULL,
  current_version_id uuid,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX documents_user_idx ON documents (user_id);

CREATE TABLE document_versions (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  document_id         uuid NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  user_id             uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  version_number      int  NOT NULL,
  filename            text NOT NULL,
  mime_type           text NOT NULL,
  size_bytes          int  NOT NULL,
  sha256              text NOT NULL,
  -- Original bytes, served only to the owner. Set to NULL once the version is superseded.
  file_data           bytea,
  status              text NOT NULL DEFAULT 'queued'
                      CHECK (status IN ('queued', 'processing', 'ready', 'failed', 'superseded')),
  error               text,
  page_count          int,
  pages_without_text  int[] NOT NULL DEFAULT '{}',
  summary             text,
  topics              text[] NOT NULL DEFAULT '{}',
  suggested_questions text[] NOT NULL DEFAULT '{}',
  attempts            int NOT NULL DEFAULT 0,
  created_at          timestamptz NOT NULL DEFAULT now(),
  started_at          timestamptz,
  processed_at        timestamptz,
  UNIQUE (document_id, version_number)
);
CREATE INDEX document_versions_queue_idx ON document_versions (created_at) WHERE status = 'queued';
CREATE INDEX document_versions_user_idx ON document_versions (user_id);

ALTER TABLE documents
  ADD CONSTRAINT documents_current_version_fk
  FOREIGN KEY (current_version_id) REFERENCES document_versions(id) ON DELETE SET NULL;

-- Only chunks of current versions exist: the swap to a new version deletes the old ones
-- in the same transaction that inserts the new ones.
CREATE TABLE chunks (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id     uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  document_id uuid NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  version_id  uuid NOT NULL REFERENCES document_versions(id) ON DELETE CASCADE,
  ordinal     int  NOT NULL,
  page_start  int,
  page_end    int,
  section     text,
  kind        text NOT NULL CHECK (kind IN ('text', 'table')),
  content     text NOT NULL,
  embedding   vector(1536) NOT NULL,
  tsv         tsvector GENERATED ALWAYS AS (to_tsvector('english', content)) STORED
);
-- Search is always per user, so an exact scan over one user's chunks (b-tree on user_id)
-- beats a global ANN index that would filter after the fact. See README "Trade-offs".
CREATE INDEX chunks_user_idx ON chunks (user_id, document_id);
CREATE INDEX chunks_version_idx ON chunks (version_id);
CREATE INDEX chunks_tsv_idx ON chunks USING gin (tsv);

CREATE TABLE conversations (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id    uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title      text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX conversations_user_idx ON conversations (user_id, updated_at DESC);

CREATE TABLE messages (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  conversation_id uuid NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  user_id         uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role            text NOT NULL CHECK (role IN ('user', 'assistant')),
  content         text NOT NULL,
  -- Assistant messages only.
  outcome         text CHECK (outcome IN ('answered', 'not_found', 'redacted', 'error')),
  answer          jsonb,
  created_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX messages_conversation_idx ON messages (conversation_id, created_at);
CREATE INDEX messages_user_day_idx ON messages (user_id, created_at) WHERE role = 'user';

-- Everything an answer took from a document lives here (quotes, closest passages), keyed to
-- the document with ON DELETE CASCADE, so deleting a document removes it.
CREATE TABLE citations (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  message_id     uuid NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
  user_id        uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  document_id    uuid NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  version_id     uuid REFERENCES document_versions(id) ON DELETE SET NULL,
  chunk_id       uuid REFERENCES chunks(id) ON DELETE SET NULL,
  kind           text NOT NULL CHECK (kind IN ('cite', 'closest')),
  marker         int  NOT NULL,
  quote          text NOT NULL,
  document_title text NOT NULL,
  version_number int  NOT NULL,
  page_start     int,
  page_end       int
);
CREATE INDEX citations_message_idx ON citations (message_id);
CREATE INDEX citations_document_idx ON citations (document_id);
