-- Fase 2 (Etapa 3): Base de conhecimento curada com pgvector + FTS em português.
-- Requer extensão pgvector habilitada no Supabase / Postgres.

CREATE EXTENSION IF NOT EXISTS vector;

CREATE TABLE IF NOT EXISTS knowledge_documents (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  category VARCHAR(32) NOT NULL,
  source TEXT NOT NULL,
  updated_at DATE NOT NULL,
  content_hash TEXT NOT NULL,
  surface_hint VARCHAR(24) DEFAULT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS knowledge_chunks (
  id TEXT PRIMARY KEY,
  document_id TEXT NOT NULL REFERENCES knowledge_documents(id) ON DELETE CASCADE,
  chunk_index INTEGER NOT NULL,
  heading TEXT NOT NULL DEFAULT '',
  content TEXT NOT NULL,
  embedding vector(1536) DEFAULT NULL,
  fts tsvector GENERATED ALWAYS AS (
    to_tsvector('portuguese', coalesce(heading, '') || ' ' || content)
  ) STORED,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS knowledge_chunks_doc_idx
  ON knowledge_chunks (document_id, chunk_index);

CREATE INDEX IF NOT EXISTS knowledge_chunks_fts_idx
  ON knowledge_chunks USING GIN (fts);

CREATE INDEX IF NOT EXISTS knowledge_chunks_vec_idx
  ON knowledge_chunks USING hnsw (embedding vector_cosine_ops);
