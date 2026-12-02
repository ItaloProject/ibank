import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
import sql from "@/lib/db";
import { ensureKnowledgeSchema } from "@/lib/server/knowledge-schema";

export const KnowledgeCategorySchema = z.enum([
  "ajuda_muvo",
  "educacao_financeira",
  "tributacao_br",
]);

export const KnowledgeFrontmatterSchema = z.object({
  id: z.string().trim().min(2).max(80).regex(/^[a-z0-9-]+$/),
  title: z.string().trim().min(3).max(180),
  category: KnowledgeCategorySchema,
  source: z.string().trim().min(2).max(160),
  updated_at: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  surface_hint: z.enum(["investimentos", "planejamento", "geral"]).optional(),
});

export type KnowledgeDocument = {
  id: string;
  title: string;
  category: z.infer<typeof KnowledgeCategorySchema>;
  source: string;
  updatedAt: string;
  surfaceHint: "investimentos" | "planejamento" | "geral" | null;
  body: string;
  contentHash: string;
};

export type KnowledgeChunk = {
  id: string;
  documentId: string;
  chunkIndex: number;
  heading: string;
  content: string;
};

/** Faz parsing do frontmatter YAML simples e valida os campos obrigatórios. */
export function parseKnowledgeMarkdown(raw: string, fileLabel = "documento.md"): KnowledgeDocument {
  const normalized = raw.replace(/\r\n/g, "\n");
  const match = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/.exec(normalized);
  if (!match) {
    throw new Error(`${fileLabel}: frontmatter YAML ausente.`);
  }

  const meta: Record<string, string> = {};
  for (const line of match[1].split("\n")) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const colon = trimmed.indexOf(":");
    if (colon <= 0) continue;
    const k = trimmed.slice(0, colon).trim();
    const v = trimmed.slice(colon + 1).trim().replace(/^["']|["']$/g, "");
    meta[k] = v;
  }

  const parsed = KnowledgeFrontmatterSchema.parse(meta);
  const body = match[2].trim();
  if (!body) {
    throw new Error(`${fileLabel}: corpo vazio.`);
  }

  const contentHash = createHash("sha256").update(normalized).digest("hex");

  return {
    id: parsed.id,
    title: parsed.title,
    category: parsed.category,
    source: parsed.source,
    updatedAt: parsed.updated_at,
    surfaceHint: parsed.surface_hint ?? null,
    body,
    contentHash,
  };
}

/** Quebra o documento por seções `##`/`###`, respeitando limite de caracteres por chunk. */
export function chunkKnowledgeDocument(doc: KnowledgeDocument, maxChars = 900): KnowledgeChunk[] {
  const sections: { heading: string; lines: string[] }[] = [];
  let currentHeading = doc.title;
  let currentLines: string[] = [];

  for (const line of doc.body.split("\n")) {
    const hMatch = /^#{2,3}\s+(.+)$/.exec(line.trim());
    if (hMatch) {
      if (currentLines.join("\n").trim()) {
        sections.push({ heading: currentHeading, lines: currentLines });
      }
      currentHeading = hMatch[1].trim();
      currentLines = [];
    } else {
      currentLines.push(line);
    }
  }
  if (currentLines.join("\n").trim()) {
    sections.push({ heading: currentHeading, lines: currentLines });
  }

  const chunks: KnowledgeChunk[] = [];
  let chunkIndex = 0;

  for (const sec of sections) {
    const paragraphs = sec.lines
      .join("\n")
      .split(/\n{2,}/)
      .map((p) => p.trim())
      .filter(Boolean);

    let buffer = "";
    const flush = () => {
      const content = buffer.trim();
      if (!content) return;
      chunks.push({
        id: `${doc.id}::${chunkIndex}`,
        documentId: doc.id,
        chunkIndex,
        heading: sec.heading,
        content,
      });
      chunkIndex += 1;
      buffer = "";
    };

    for (const para of paragraphs) {
      if (buffer && buffer.length + 2 + para.length > maxChars) {
        flush();
      }
      if (para.length > maxChars) {
        if (buffer) flush();
        for (let i = 0; i < para.length; i += maxChars) {
          chunks.push({
            id: `${doc.id}::${chunkIndex}`,
            documentId: doc.id,
            chunkIndex,
            heading: sec.heading,
            content: para.slice(i, i + maxChars).trim(),
          });
          chunkIndex += 1;
        }
      } else {
        buffer = buffer ? `${buffer}\n\n${para}` : para;
      }
    }
    flush();
  }

  return chunks;
}

export function resolveKnowledgeDir(customDir?: string): string {
  return customDir ?? path.resolve(process.cwd(), "knowledge");
}

export function loadLocalKnowledgeDocs(customDir?: string): KnowledgeDocument[] {
  const dir = resolveKnowledgeDir(customDir);
  if (!fs.existsSync(dir)) return [];
  const files = fs
    .readdirSync(dir)
    .filter((f) => f.endsWith(".md") && f.toLowerCase() !== "readme.md")
    .sort();
  return files.map((file) => {
    const raw = fs.readFileSync(path.join(dir, file), "utf8");
    return parseKnowledgeMarkdown(raw, file);
  });
}

export async function generateOpenAiEmbedding(
  text: string,
  opts?: { apiKey?: string; model?: string },
): Promise<number[] | null> {
  const apiKey = opts?.apiKey ?? process.env.OPENAI_API_KEY?.trim();
  if (!apiKey) return null;
  const model = opts?.model ?? "text-embedding-3-small";

  const res = await fetch("https://api.openai.com/v1/embeddings", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ model, input: text.slice(0, 8000) }),
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) return null;
  const data = (await res.json().catch(() => null)) as { data?: { embedding?: number[] }[] } | null;
  const vec = data?.data?.[0]?.embedding;
  return Array.isArray(vec) && vec.length === 1536 ? vec : null;
}

export type IngestResult = {
  totalDocs: number;
  ingestedDocs: number;
  skippedDocs: number;
  totalChunks: number;
  withEmbeddings: boolean;
};

/** Ingere os documentos markdown da pasta `knowledge/` no Postgres de forma idempotente. */
export async function ingestKnowledgeDocuments(opts?: {
  dir?: string;
  force?: boolean;
  dryRun?: boolean;
  embedFn?: (text: string) => Promise<number[] | null>;
}): Promise<IngestResult> {
  const docs = loadLocalKnowledgeDocs(opts?.dir);
  const embedFn = opts?.embedFn ?? ((t: string) => generateOpenAiEmbedding(t));
  let ingestedDocs = 0;
  let skippedDocs = 0;
  let totalChunks = 0;
  let usedEmbeddings = false;

  if (opts?.dryRun) {
    for (const doc of docs) {
      totalChunks += chunkKnowledgeDocument(doc).length;
    }
    return { totalDocs: docs.length, ingestedDocs: 0, skippedDocs: 0, totalChunks, withEmbeddings: false };
  }

  await ensureKnowledgeSchema();

  for (const doc of docs) {
    const existing = await sql`
      SELECT content_hash FROM knowledge_documents WHERE id = ${doc.id} LIMIT 1
    `;
    if (!opts?.force && existing[0]?.content_hash === doc.contentHash) {
      skippedDocs += 1;
      continue;
    }

    const chunks = chunkKnowledgeDocument(doc);
    const embeddings: (number[] | null)[] = [];
    for (const c of chunks) {
      const vec = await embedFn(`${doc.title}\n${c.heading}\n${c.content}`).catch(() => null);
      if (vec) usedEmbeddings = true;
      embeddings.push(vec);
    }

    await sql.begin(async (tx) => {
      await tx`
        INSERT INTO knowledge_documents (id, title, category, source, updated_at, content_hash, surface_hint)
        VALUES (
          ${doc.id},
          ${doc.title},
          ${doc.category},
          ${doc.source},
          ${doc.updatedAt},
          ${doc.contentHash},
          ${doc.surfaceHint}
        )
        ON CONFLICT (id) DO UPDATE SET
          title = EXCLUDED.title,
          category = EXCLUDED.category,
          source = EXCLUDED.source,
          updated_at = EXCLUDED.updated_at,
          content_hash = EXCLUDED.content_hash,
          surface_hint = EXCLUDED.surface_hint
      `;

      await tx`DELETE FROM knowledge_chunks WHERE document_id = ${doc.id}`;

      for (let i = 0; i < chunks.length; i++) {
        const c = chunks[i];
        const vec = embeddings[i];
        const vecLiteral = vec ? `[${vec.join(",")}]` : null;
        await tx`
          INSERT INTO knowledge_chunks (id, document_id, chunk_index, heading, content, embedding)
          VALUES (
            ${c.id},
            ${c.documentId},
            ${c.chunkIndex},
            ${c.heading},
            ${c.content},
            ${vecLiteral}::vector
          )
        `;
      }
    });

    ingestedDocs += 1;
    totalChunks += chunks.length;
  }

  return {
    totalDocs: docs.length,
    ingestedDocs,
    skippedDocs,
    totalChunks,
    withEmbeddings: usedEmbeddings,
  };
}
