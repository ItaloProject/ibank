import sql from "@/lib/db";
import {
  chunkKnowledgeDocument,
  generateOpenAiEmbedding,
  loadLocalKnowledgeDocs,
  type KnowledgeChunk,
  type KnowledgeDocument,
} from "@/lib/ai/knowledge-ingest";
import { ensureKnowledgeSchema } from "@/lib/server/knowledge-schema";

export type KnowledgeHit = {
  documentId: string;
  title: string;
  category: string;
  heading: string;
  snippet: string;
  source: string;
  updatedAt: string;
  citationLabel: string;
  score: number;
};

const PT_STOPWORDS = new Set([
  "de", "da", "do", "das", "dos", "a", "o", "as", "os", "e", "em", "no", "na", "nos", "nas",
  "um", "uma", "uns", "umas", "para", "pra", "por", "com", "sem", "que", "qual", "quais",
  "como", "onde", "quando", "sobre", "entre", "isso", "esse", "essa", "este", "esta",
  "me", "meu", "minha", "seu", "sua", "ter", "tem", "sao", "eh", "ser", "foi", "vai",
]);

function normText(raw: string): string {
  return raw
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function tokenizeQuery(query: string): string[] {
  return [
    ...new Set(
      normText(query)
        .split(" ")
        .filter((t) => t.length >= 2 && !PT_STOPWORDS.has(t)),
    ),
  ];
}

export function formatUpdatedDateBr(isoDate: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(isoDate);
  if (m) return `${m[3]}/${m[2]}/${m[1]}`;
  const d = new Date(isoDate);
  if (Number.isNaN(d.getTime())) return isoDate;
  return d.toLocaleDateString("pt-BR", { timeZone: "America/Sao_Paulo" });
}

export function buildCitationLabel(source: string, updatedAt: string): string {
  return `Fonte: ${source} · Atualizado em ${formatUpdatedDateBr(updatedAt)}`;
}

let cachedLocalIndex: { doc: KnowledgeDocument; chunk: KnowledgeChunk; haystack: string; titleHay: string }[] | null = null;

function getLocalIndex(dir?: string) {
  if (!dir && cachedLocalIndex) return cachedLocalIndex;
  const docs = loadLocalKnowledgeDocs(dir);
  const entries: { doc: KnowledgeDocument; chunk: KnowledgeChunk; haystack: string; titleHay: string }[] = [];
  for (const doc of docs) {
    for (const chunk of chunkKnowledgeDocument(doc)) {
      entries.push({
        doc,
        chunk,
        titleHay: normText(`${doc.title} ${chunk.heading}`),
        haystack: normText(`${doc.title} ${chunk.heading} ${chunk.content}`),
      });
    }
  }
  if (!dir) cachedLocalIndex = entries;
  return entries;
}

/** Busca lexical determinística sobre os arquivos `knowledge/*.md` (fallback quando DB/pgvector indisponível). */
export function searchLocalKnowledge(
  query: string,
  opts?: { limit?: number; category?: string; dir?: string; minScore?: number },
): KnowledgeHit[] {
  const tokens = tokenizeQuery(query);
  if (tokens.length === 0) return [];
  const limit = Math.min(Math.max(opts?.limit ?? 3, 1), 8);
  const minScore = opts?.minScore ?? 0.25;

  const entries = getLocalIndex(opts?.dir).filter((e) => !opts?.category || e.doc.category === opts.category);
  const scored: KnowledgeHit[] = [];

  for (const e of entries) {
    let matched = 0;
    let bonus = 0;
    for (const tok of tokens) {
      if (e.haystack.includes(tok)) {
        matched += 1;
        if (e.titleHay.includes(tok)) bonus += 0.35;
      }
    }
    if (matched === 0) continue;
    const coverage = matched / tokens.length;
    const score = Math.round((coverage + bonus) * 1000) / 1000;
    if (score < minScore) continue;

    scored.push({
      documentId: e.doc.id,
      title: e.doc.title,
      category: e.doc.category,
      heading: e.chunk.heading,
      snippet: e.chunk.content,
      source: e.doc.source,
      updatedAt: e.doc.updatedAt,
      citationLabel: buildCitationLabel(e.doc.source, e.doc.updatedAt),
      score,
    });
  }

  // Deduplica por documento mantendo o melhor chunk de cada documento primeiro
  scored.sort((a, b) => b.score - a.score);
  const seenDocs = new Set<string>();
  const top: KnowledgeHit[] = [];
  for (const hit of scored) {
    if (seenDocs.has(hit.documentId)) continue;
    seenDocs.add(hit.documentId);
    top.push(hit);
    if (top.length >= limit) break;
  }
  return top;
}

/**
 * Busca híbrida no Postgres (`pgvector` + `tsvector` PT-BR).
 * Faz fallback automático e transparente para `searchLocalKnowledge` se o banco não tiver chunks
 * ou se a consulta SQL não estiver disponível (ex.: ambiente local / testes).
 */
export async function searchKnowledgeBase(
  query: string,
  opts?: {
    limit?: number;
    category?: string;
    preferLocalOnly?: boolean;
    embedFn?: (text: string) => Promise<number[] | null>;
  },
): Promise<{ hits: KnowledgeHit[]; backend: "pgvector_hybrid" | "postgres_fts" | "local_fallback" }> {
  const limit = Math.min(Math.max(opts?.limit ?? 3, 1), 8);

  if (opts?.preferLocalOnly || !process.env.DATABASE_URL) {
    return { hits: searchLocalKnowledge(query, { limit, category: opts?.category }), backend: "local_fallback" };
  }

  try {
    await ensureKnowledgeSchema();
    const embedFn = opts?.embedFn ?? ((t: string) => generateOpenAiEmbedding(t));
    const embedding = await embedFn(query).catch(() => null);
    const vecLiteral = embedding ? `[${embedding.join(",")}]` : null;

    if (vecLiteral) {
      const rows = await sql`
        WITH fts_hits AS (
          SELECT
            c.id,
            ts_rank_cd(c.fts, plainto_tsquery('portuguese', ${query})) AS fts_score
          FROM knowledge_chunks c
          JOIN knowledge_documents d ON d.id = c.document_id
          WHERE c.fts @@ plainto_tsquery('portuguese', ${query})
            ${opts?.category ? sql`AND d.category = ${opts.category}` : sql``}
          ORDER BY fts_score DESC
          LIMIT 20
        ),
        vec_hits AS (
          SELECT
            c.id,
            1 - (c.embedding <=> ${vecLiteral}::vector) AS vec_score
          FROM knowledge_chunks c
          JOIN knowledge_documents d ON d.id = c.document_id
          WHERE c.embedding IS NOT NULL
            ${opts?.category ? sql`AND d.category = ${opts.category}` : sql``}
          ORDER BY c.embedding <=> ${vecLiteral}::vector ASC
          LIMIT 20
        )
        SELECT
          d.id AS document_id,
          d.title,
          d.category,
          c.heading,
          c.content,
          d.source,
          d.updated_at::text AS updated_at,
          (COALESCE(v.vec_score, 0) * 0.65 + COALESCE(f.fts_score, 0) * 0.35) AS combined_score
        FROM knowledge_chunks c
        JOIN knowledge_documents d ON d.id = c.document_id
        LEFT JOIN vec_hits v ON v.id = c.id
        LEFT JOIN fts_hits f ON f.id = c.id
        WHERE v.id IS NOT NULL OR f.id IS NOT NULL
        ORDER BY combined_score DESC
        LIMIT ${limit}
      `;
      if (rows.length > 0) {
        return {
          backend: "pgvector_hybrid",
          hits: rows.map((r) => {
            const source = String(r.source);
            const updatedAt = String(r.updated_at).slice(0, 10);
            return {
              documentId: String(r.document_id),
              title: String(r.title),
              category: String(r.category),
              heading: String(r.heading ?? ""),
              snippet: String(r.content),
              source,
              updatedAt,
              citationLabel: buildCitationLabel(source, updatedAt),
              score: Number(r.combined_score ?? 0),
            };
          }),
        };
      }
    }

    const ftsRows = await sql`
      SELECT
        d.id AS document_id,
        d.title,
        d.category,
        c.heading,
        c.content,
        d.source,
        d.updated_at::text AS updated_at,
        ts_rank_cd(c.fts, plainto_tsquery('portuguese', ${query})) AS score
      FROM knowledge_chunks c
      JOIN knowledge_documents d ON d.id = c.document_id
      WHERE c.fts @@ plainto_tsquery('portuguese', ${query})
        ${opts?.category ? sql`AND d.category = ${opts.category}` : sql``}
      ORDER BY score DESC
      LIMIT ${limit}
    `;
    if (ftsRows.length > 0) {
      return {
        backend: "postgres_fts",
        hits: ftsRows.map((r) => {
          const source = String(r.source);
          const updatedAt = String(r.updated_at).slice(0, 10);
          return {
            documentId: String(r.document_id),
            title: String(r.title),
            category: String(r.category),
            heading: String(r.heading ?? ""),
            snippet: String(r.content),
            source,
            updatedAt,
            citationLabel: buildCitationLabel(source, updatedAt),
            score: Number(r.score ?? 0),
          };
        }),
      };
    }
  } catch {
    // Fallback automático para a base local em disco
  }

  return {
    hits: searchLocalKnowledge(query, { limit, category: opts?.category }),
    backend: "local_fallback",
  };
}

/** Formata resposta educativa curta acompanhada de citações e data de atualização. */
export function formatKnowledgeReply(hits: KnowledgeHit[]): string | null {
  if (hits.length === 0) return null;
  const primary = hits[0];
  const citations = hits.map((h) => `- ${h.title} (${h.citationLabel})`).join("\n");
  return `**${primary.title}** — ${primary.heading}\n\n${primary.snippet}\n\n**Fontes consultadas:**\n${citations}`;
}
