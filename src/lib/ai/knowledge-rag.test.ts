import { describe, expect, it } from "vitest";
import {
  chunkKnowledgeDocument,
  loadLocalKnowledgeDocs,
  parseKnowledgeMarkdown,
} from "./knowledge-ingest";
import { formatKnowledgeReply, searchKnowledgeBase, searchLocalKnowledge } from "./knowledge-rag";
import { executeAgentTool, TOOL_RISK } from "./agent-tools";
import type { UserSnapshot } from "@/lib/server/portfolio-snapshot";

describe("knowledge-ingest + knowledge-rag", () => {
  it("carrega o conjunto inicial de documentos da pasta knowledge/ com frontmatter válido e updated_at", () => {
    const docs = loadLocalKnowledgeDocs();
    expect(docs.length).toBeGreaterThanOrEqual(6);
    for (const d of docs) {
      expect(d.id).toMatch(/^[a-z0-9-]+$/);
      expect(d.updatedAt).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(d.source.length).toBeGreaterThan(2);
      const chunks = chunkKnowledgeDocument(d);
      expect(chunks.length).toBeGreaterThan(0);
    }
  });

  it("faz parsing de frontmatter e rejeita markdown sem metadados", () => {
    expect(() => parseKnowledgeMarkdown("# Sem frontmatter\nTexto")).toThrow();
    const doc = parseKnowledgeMarkdown(
      `---
id: teste-ir
title: Tabela IR Teste
category: tributacao_br
source: Receita Federal
updated_at: 2026-12-01
---

## Alíquotas

Acima de 720 dias é 15%.
`,
      "teste-ir.md",
    );
    expect(doc.id).toBe("teste-ir");
    expect(doc.category).toBe("tributacao_br");
    expect(chunkKnowledgeDocument(doc)[0]?.heading).toBe("Alíquotas");
  });

  it("busca documentos locais com citação e data de atualização", () => {
    const hits = searchLocalKnowledge("qual o limite de cobertura do FGC por CPF?");
    expect(hits.length).toBeGreaterThan(0);
    expect(hits[0].documentId).toBe("fgc-garantia-limites");
    expect(hits[0].citationLabel).toContain("Atualizado em");
    const reply = formatKnowledgeReply(hits);
    expect(reply).toContain("250.000");
    expect(reply).toContain("Fontes consultadas");
  });

  it("retorna tributação de FIIs e ações via searchKnowledgeBase (fallback local)", async () => {
    const res = await searchKnowledgeBase("qual a alíquota de IR na venda de FIIs e isenção de 20 mil em ações?", {
      preferLocalOnly: true,
    });
    expect(res.backend).toBe("local_fallback");
    expect(res.hits[0]?.documentId).toBe("ir-acoes-fiis-etfs");
    expect(res.hits[0]?.citationLabel).toContain("Receita Federal");
  });

  it("tool search_knowledge é read-only e retorna citações datadas", async () => {
    expect(TOOL_RISK.search_knowledge).toBe("read");
    const res = await executeAgentTool(
      "search_knowledge",
      { pergunta: "como funciona o IOF na renda fixa?" },
      {
        userId: "u-1",
        loadUserSnapshot: async () => ({}) as UserSnapshot,
      },
    );
    expect(res.ok).toBe(true);
    expect(res.output).toContain("Atualizado em");
    expect(res.output).toContain("ir-renda-fixa-br");
  });
});
