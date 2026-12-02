import { missingTables, runDdl } from "@/lib/schema-check";

let ensured: Promise<void> | null = null;

const KNOWLEDGE_TABLES = ["knowledge_documents", "knowledge_chunks"];

/**
 * Garante as tabelas da base de conhecimento curada (`pgvector` + FTS em português)
 * uma vez por processo.
 */
export function ensureKnowledgeSchema(): Promise<void> {
  ensured ??= (async () => {
    const missing = await missingTables(KNOWLEDGE_TABLES);
    if (missing.length === 0) return;

    await runDdl(async (tx) => {
      await tx`CREATE EXTENSION IF NOT EXISTS vector`;

      await tx`
        CREATE TABLE IF NOT EXISTS knowledge_documents (
          id TEXT PRIMARY KEY,
          title TEXT NOT NULL,
          category VARCHAR(32) NOT NULL,
          source TEXT NOT NULL,
          updated_at DATE NOT NULL,
          content_hash TEXT NOT NULL,
          surface_hint VARCHAR(24) DEFAULT NULL,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )
      `;

      await tx`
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
        )
      `;

      await tx`CREATE INDEX IF NOT EXISTS knowledge_chunks_doc_idx ON knowledge_chunks (document_id, chunk_index)`;
      await tx`CREATE INDEX IF NOT EXISTS knowledge_chunks_fts_idx ON knowledge_chunks USING GIN (fts)`;
      await tx`CREATE INDEX IF NOT EXISTS knowledge_chunks_vec_idx ON knowledge_chunks USING hnsw (embedding vector_cosine_ops)`;
    });
  })().catch((err) => {
    ensured = null;
    throw err;
  });
  return ensured;
}
