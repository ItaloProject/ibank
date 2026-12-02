// Ingere os documentos markdown da pasta knowledge/ no Postgres/Supabase (pgvector + FTS).
// Uso:
//   node scripts/ingest-knowledge.mjs --dry-run
//   DATABASE_URL="postgresql://..." node scripts/ingest-knowledge.mjs [--force]
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import postgres from "postgres";

const __dirname = dirname(fileURLToPath(import.meta.url));
const rootDir = join(__dirname, "..");
const knowledgeDir = join(rootDir, "knowledge");
const args = new Set(process.argv.slice(2));
const dryRun = args.has("--dry-run");
const force = args.has("--force");

function parseDoc(raw, fileName) {
  const normalized = raw.replace(/\r\n/g, "\n");
  const m = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/.exec(normalized);
  if (!m) throw new Error(`${fileName}: frontmatter YAML ausente.`);
  const meta = {};
  for (const line of m[1].split("\n")) {
    const t = line.trim();
    if (!t || t.startsWith("#")) continue;
    const idx = t.indexOf(":");
    if (idx <= 0) continue;
    meta[t.slice(0, idx).trim()] = t.slice(idx + 1).trim().replace(/^["']|["']$/g, "");
  }
  for (const req of ["id", "title", "category", "source", "updated_at"]) {
    if (!meta[req]) throw new Error(`${fileName}: campo obrigatório '${req}' ausente no frontmatter.`);
  }
  return {
    id: meta.id,
    title: meta.title,
    category: meta.category,
    source: meta.source,
    updatedAt: meta.updated_at,
    surfaceHint: meta.surface_hint ?? null,
    body: m[2].trim(),
    contentHash: createHash("sha256").update(normalized).digest("hex"),
  };
}

function chunkDoc(doc, maxChars = 900) {
  const sections = [];
  let heading = doc.title;
  let lines = [];
  for (const line of doc.body.split("\n")) {
    const h = /^#{2,3}\s+(.+)$/.exec(line.trim());
    if (h) {
      if (lines.join("\n").trim()) sections.push({ heading, lines });
      heading = h[1].trim();
      lines = [];
    } else {
      lines.push(line);
    }
  }
  if (lines.join("\n").trim()) sections.push({ heading, lines });

  const chunks = [];
  let idx = 0;
  for (const sec of sections) {
    const paras = sec.lines.join("\n").split(/\n{2,}/).map((p) => p.trim()).filter(Boolean);
    let buf = "";
    const flush = () => {
      if (!buf.trim()) return;
      chunks.push({ id: `${doc.id}::${idx}`, documentId: doc.id, chunkIndex: idx, heading: sec.heading, content: buf.trim() });
      idx += 1;
      buf = "";
    };
    for (const p of paras) {
      if (buf && buf.length + 2 + p.length > maxChars) flush();
      buf = buf ? `${buf}\n\n${p}` : p;
    }
    flush();
  }
  return chunks;
}

async function embed(text) {
  const key = process.env.OPENAI_API_KEY?.trim();
  if (!key) return null;
  const res = await fetch("https://api.openai.com/v1/embeddings", {
    method: "POST",
    headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
    body: JSON.stringify({ model: "text-embedding-3-small", input: text.slice(0, 8000) }),
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) return null;
  const data = await res.json().catch(() => null);
  const vec = data?.data?.[0]?.embedding;
  return Array.isArray(vec) && vec.length === 1536 ? vec : null;
}

const files = readdirSync(knowledgeDir)
  .filter((f) => f.endsWith(".md") && f.toLowerCase() !== "readme.md")
  .sort();

const docs = files.map((f) => parseDoc(readFileSync(join(knowledgeDir, f), "utf8"), f));

if (dryRun) {
  const totalChunks = docs.reduce((s, d) => s + chunkDoc(d).length, 0);
  console.log(`[dry-run] ${docs.length} documentos válidos, ${totalChunks} chunks prontos.`);
  process.exit(0);
}

const DATABASE_URL = process.env.DATABASE_URL;
if (!DATABASE_URL) {
  console.error("Defina DATABASE_URL no ambiente (ou use --dry-run).");
  process.exit(1);
}

const sql = postgres(DATABASE_URL, { prepare: false, max: 1, onnotice: () => {} });
const schemaSql = readFileSync(join(rootDir, "supabase/knowledge.sql"), "utf8");
for (const stmt of schemaSql.split("\n").filter((l) => !l.trimStart().startsWith("--")).join("\n").split(";").map((s) => s.trim()).filter(Boolean)) {
  await sql.unsafe(stmt);
}

let ingested = 0;
let skipped = 0;
let totalChunks = 0;

for (const doc of docs) {
  const existing = await sql`SELECT content_hash FROM knowledge_documents WHERE id = ${doc.id} LIMIT 1`;
  if (!force && existing[0]?.content_hash === doc.contentHash) {
    skipped += 1;
    continue;
  }
  const chunks = chunkDoc(doc);
  const embeddings = await Promise.all(chunks.map((c) => embed(`${doc.title}\n${c.heading}\n${c.content}`).catch(() => null)));

  await sql.begin(async (tx) => {
    await tx`
      INSERT INTO knowledge_documents (id, title, category, source, updated_at, content_hash, surface_hint)
      VALUES (${doc.id}, ${doc.title}, ${doc.category}, ${doc.source}, ${doc.updatedAt}, ${doc.contentHash}, ${doc.surfaceHint})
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
        VALUES (${c.id}, ${c.documentId}, ${c.chunkIndex}, ${c.heading}, ${c.content}, ${vecLiteral}::vector)
      `;
    }
  });
  ingested += 1;
  totalChunks += chunks.length;
  console.log(`✓ ${doc.id} (${chunks.length} chunks)`);
}

console.log(`Concluído: ${ingested} ingeridos, ${skipped} sem alteração, ${totalChunks} chunks gravados.`);
await sql.end();
