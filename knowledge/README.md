# Base de Conhecimento Curada do Muvo

> **Importante — Escopo desta entrega:**
> Os 6 arquivos `.md` aqui presentes são um **conjunto inicial de exemplo** para validar o schema SQL (`supabase/knowledge.sql`), o pipeline de ingestão (`scripts/ingest-knowledge.mjs`) e o RAG híbrido com citações datadas (`src/lib/ai/knowledge-rag.ts`).
> **A curadoria completa dos 40–60 documentos (ajuda completa do produto Muvo + educação financeira e tributária BR) deve ser produzida e revisada pelo time.**

## Formato dos documentos

Cada arquivo `.md` nesta pasta deve começar com frontmatter YAML:

```markdown
---
id: slug-unico-do-documento
title: Título legível para exibição
category: ajuda_muvo | educacao_financeira | tributacao_br
source: Fonte oficial ou interna (ex: Receita Federal, B3, Ajuda Muvo)
updated_at: 2026-12-01
surface_hint: investimentos | planejamento | geral
---
```

## Como ingerir no Postgres / Supabase (`pgvector`)

```bash
# Simula parsing e chunking sem gravar no banco
node scripts/ingest-knowledge.mjs --dry-run

# Ingere documentos modificados (idempotente por SHA-256)
# Se OPENAI_API_KEY estiver configurada, também gera embeddings (text-embedding-3-small, 1536d).
node scripts/ingest-knowledge.mjs

# Reprocessa todos os documentos mesmo sem mudança de hash
node scripts/ingest-knowledge.mjs --force
```
