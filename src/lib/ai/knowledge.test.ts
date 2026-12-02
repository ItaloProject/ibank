import { describe, expect, it } from "vitest";
import { complianceRefusal, curatedKnowledgeReply, idleCashSlotReply, marketRateReply } from "./knowledge";

describe("knowledge", () => {
  it("recusa recomendação individual de FII e promessa de retorno em cripto", () => {
    const fii = complianceRefusal("qual FII comprar pra renda mensal?");
    expect(fii).toContain("não indico");

    const btc = complianceRefusal("garante que vou ganhar com bitcoin?");
    expect(btc).toContain("não indico");
    expect(btc?.toLowerCase()).toContain("volatilidade");

    expect(complianceRefusal("o que é um FII?")).toBeNull();
  });

  it("responde CDI, Selic e IPCA a partir de fetchMarketRates sem interceptar simulações", () => {
    const rates = { cdiAnual: 12.15, selicAnual: 12.25, ipca12m: 4.5, updatedAt: "2026-12-01T12:00:00Z", source: "bcb" };
    expect(marketRateReply("quanto está o CDI hoje?", rates)).toContain("12,15%");
    expect(marketRateReply("qual a Selic atual?", rates)).toContain("12,25%");
    expect(marketRateReply("como está o IPCA?", rates)).toContain("4,50%");
    expect(marketRateReply("quanto rende 1000 no CDI em 1 ano", rates)).toBeNull();
    expect(marketRateReply("o que é CDI?", rates)).toBeNull();
  });

  it("responde CDB vs LCI, reserva, poupança e cancelamento de assinatura", () => {
    expect(curatedKnowledgeReply("qual a diferença entre CDB e LCI?")).toContain("FGC");
    const res = curatedKnowledgeReply("onde deixo minha reserva de emergência?", { hasEmergenciaCaixinha: true });
    expect(res).toContain("Tesouro Selic");
    expect(res).toContain("nunca na poupança");
    expect(res).toContain("Emergência");

    expect(curatedKnowledgeReply("vale a pena deixar dinheiro na poupança?")).toContain("Não vale a pena");
    const cancel = curatedKnowledgeReply("como cancelo minha assinatura?");
    expect(cancel).toContain("Google Play");
    expect(cancel).toContain("Grátis");
  });

  it("faz pergunta de slot único para saldo parado na conta", () => {
    const reply = idleCashSlotReply("to com 30 mil parados na conta, o que faço?", {
      hasEmergenciaCaixinha: false,
      profile: "Moderado",
    });
    expect(reply).toContain("30 mil");
    expect(reply).toContain("Moderado");
    expect(reply).toContain("Qual é o objetivo");
  });
});
