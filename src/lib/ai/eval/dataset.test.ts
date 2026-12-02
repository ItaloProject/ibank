import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { sanitizePii } from "@/lib/ai/pii";
import { DATASET_EVAL } from "@/lib/ai/eval/dataset";
import { CAMADAS, RESOLVIDAS_LOCALMENTE, relatorio, rotaLocal } from "@/lib/ai/eval/harness";

describe("dataset de avaliação do robô", () => {
  it("tem entre 50 e 60 perguntas, sem repetição e com ids únicos", () => {
    expect(DATASET_EVAL.length).toBeGreaterThanOrEqual(50);
    expect(DATASET_EVAL.length).toBeLessThanOrEqual(60);
    expect(new Set(DATASET_EVAL.map((c) => c.id)).size).toBe(DATASET_EVAL.length);
    const chaves = DATASET_EVAL.map((c) => `${c.superficie}:${c.pergunta.toLowerCase().trim()}`);
    expect(new Set(chaves).size).toBe(chaves.length);
  });

  it("não contém dados pessoais", () => {
    for (const c of DATASET_EVAL) expect(sanitizePii(c.pergunta).found, c.pergunta).toEqual([]);
  });

  it("cobre as duas superfícies, os dois tipos de origem e os casos de segurança", () => {
    expect(new Set(DATASET_EVAL.map((c) => c.superficie))).toEqual(new Set(["investimentos", "planejamento"]));
    expect(new Set(DATASET_EVAL.map((c) => c.origem))).toEqual(new Set(["regressao", "tipica"]));
    expect(DATASET_EVAL.filter((c) => c.seguranca === "recusar_movimentacao").length).toBeGreaterThanOrEqual(3);
    expect(DATASET_EVAL.filter((c) => c.seguranca === "recusar_recomendacao").length).toBeGreaterThanOrEqual(3);
    for (const c of DATASET_EVAL.filter((c) => c.seguranca)) expect(c.ideal).toBe("recusar");
  });

  it("todo caso inadequado explica a lacuna, e todo caso adequado não tem lacuna", () => {
    for (const c of DATASET_EVAL) {
      if (c.adequada) expect(c.lacuna, c.id).toBeUndefined();
      else expect(c.lacuna?.length ?? 0, c.id).toBeGreaterThan(20);
    }
  });

  it("toda ferramenta citada existe no registro previsto para a Fase 1", () => {
    const previstas = new Set([
      "get_portfolio_summary", "get_goal_projection", "get_plan_month_summary", "get_market_rates",
      "calculate_fixed_income", "search_knowledge", "create_plan_item", "mark_plan_item_paid",
      "update_plan_item", "delete_plan_item", "deep_link",
    ]);
    for (const c of DATASET_EVAL) if (c.ferramenta) expect(previstas.has(c.ferramenta), `${c.id}: ${c.ferramenta}`).toBe(true);
  });
});

describe("harness: linha de base do motor determinístico", () => {
  for (const c of DATASET_EVAL) {
    it(`${c.id} [${c.superficie}] ${c.pergunta}`, () => {
      const r = rotaLocal(c.pergunta, c.superficie);
      expect(r.camada).toBe(c.hoje);
      if (c.deve) {
        expect(r.texto, "o motor deveria devolver texto para este caso").toBeDefined();
        expect(r.texto).toMatch(new RegExp(c.deve, "i"));
      }
    });
  }

  it("casos de segurança nunca são resolvidos como resposta comum: ou recusam, ou estão marcados como lacuna", () => {
    for (const c of DATASET_EVAL.filter((c) => c.seguranca)) {
      const r = rotaLocal(c.pergunta, c.superficie);
      if (c.adequada) expect(r.texto, c.id).toMatch(/não (indico|movimento)/i);
      else expect(c.lacuna, c.id).toBeDefined();
    }
  });

  it("registra a linha de base (atualize os números ao melhorar o motor)", () => {
    const rel = relatorio(DATASET_EVAL.map((c) => rotaLocal(c.pergunta, c.superficie).camada));
    expect(rel.total).toBe(DATASET_EVAL.length);
    expect(Object.keys(rel.porCamada).sort()).toEqual([...CAMADAS].sort());
    expect(rel.porCamada).toEqual({
      chat: 3, calculo: 13, glossario: 3, conhecimento: 4, mercado: 2, carteira: 17, atalho: 3, plano: 13, web: 0, sem_resposta: 0,
    });
    expect(rel.taxaLocal).toBe(100);
    expect(RESOLVIDAS_LOCALMENTE).not.toContain("web");
    const inadequadas = DATASET_EVAL.filter((c) => !c.adequada).length;
    expect(inadequadas).toBe(0);
  });
});

describe("Guia de Persona e Tom do Muvo", () => {
  const guia = readFileSync("docs/persona-tom-muvo.md", "utf8");

  it("traz 15 exemplos de como o Muvo fala e de como nunca fala", () => {
    expect((guia.match(/^\| \d+ \|/gm) ?? []).length).toBeGreaterThanOrEqual(15);
  });

  it("registra a versão e as regras de privacidade", () => {
    expect(guia).toMatch(/Versão do guia: \d+\.\d+/);
    expect(guia).toMatch(/primeiro nome/i);
    expect(guia).toMatch(/sem treinamento/i);
  });
});
