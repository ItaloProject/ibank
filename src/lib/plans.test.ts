import { describe, expect, it } from "vitest";
import { entitlementsFor, normalizePlan, upgradeMessage } from "@/lib/plans";

describe("direitos por plano", () => {
  it("Assinante é pago mas não tem o assistente nem a pesquisa de mercado", () => {
    const ent = entitlementsFor({ plan: "assinante" });
    expect(ent).toMatchObject({ appAccess: true, bot: false, marketAi: false, impostos: true, label: "Assinante" });
    expect(ent.quotas).toEqual({ botMessagesPerDay: 0, marketSearchesPerDay: 0, aiTurnsPerDay: 0 });
  });

  it("bot e marketAi andam juntos em todos os planos", () => {
    const casos = [
      entitlementsFor({ plan: "gratuito" }),
      entitlementsFor({ plan: "assinante" }),
      entitlementsFor({ plan: "completo" }),
      entitlementsFor({ plan: "assinante", bot_enabled: true }),
      entitlementsFor({ plan: "teste", trialActive: true }),
      entitlementsFor({ plan: "teste" }),
      entitlementsFor({ plan: "gratuito", is_admin: true }),
    ];
    for (const ent of casos) expect(ent.marketAi).toBe(ent.bot);
  });

  it("assinante com bot_enabled vira Completo, com as cotas do Completo", () => {
    const ent = entitlementsFor({ plan: "assinante", bot_enabled: true });
    expect(ent.plan).toBe("completo");
    expect(ent.quotas.botMessagesPerDay).toBe(60);
  });

  it("teste ativo libera tudo, com IA e pesquisa mais conservadoras que o Completo", () => {
    const teste = entitlementsFor({ plan: "teste", trialActive: true });
    const completo = entitlementsFor({ plan: "completo" });
    expect(teste).toMatchObject({ bot: true, marketAi: true, impostos: true, label: "Teste grátis" });
    expect(teste.quotas.aiTurnsPerDay).toBeGreaterThanOrEqual(15);
    expect(teste.quotas.aiTurnsPerDay).toBeLessThanOrEqual(20);
    expect(teste.quotas.aiTurnsPerDay).toBeLessThan(completo.quotas.aiTurnsPerDay);
    expect(teste.quotas.marketSearchesPerDay).toBeLessThan(completo.quotas.marketSearchesPerDay);
    expect(teste.quotas.botMessagesPerDay).toBe(completo.quotas.botMessagesPerDay);
  });

  it("teste vencido e grátis não têm cota nenhuma", () => {
    for (const ent of [entitlementsFor({ plan: "teste" }), entitlementsFor({ plan: "gratuito" })]) {
      expect(ent.bot).toBe(false);
      expect(ent.quotas).toEqual({ botMessagesPerDay: 0, marketSearchesPerDay: 0, aiTurnsPerDay: 0 });
    }
  });

  it("admin tem as cotas do Completo", () => {
    const ent = entitlementsFor({ plan: "gratuito", is_admin: true });
    expect(ent).toMatchObject({ bot: true, label: "Admin" });
    expect(ent.quotas).toEqual(entitlementsFor({ plan: "completo" }).quotas);
  });

  it("plano desconhecido cai em Assinante", () => {
    expect(normalizePlan("xyz")).toBe("assinante");
  });
});

describe("mensagens de bloqueio", () => {
  it("citam os nomes reais dos planos, nunca 'planos pagos'", () => {
    expect(upgradeMessage("bot")).toContain("plano Completo");
    expect(upgradeMessage("marketAi")).toContain("plano Completo");
    expect(upgradeMessage("impostos")).toMatch(/Assinante e Completo/);
    for (const f of ["bot", "marketAi", "impostos"] as const) expect(upgradeMessage(f)).not.toMatch(/planos pagos/i);
  });
});
