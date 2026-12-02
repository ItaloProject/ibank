import { describe, expect, it } from "vitest";
import { dayYieldReply, followUpAmountReply } from "@/lib/genie/local-answer";
import { parseGenie } from "@/lib/genie/parse";
import { answer, answerMarkdown, type PlanSnapshot } from "@/lib/genie/answer";
import { matchLocalPortfolio, type LocalPortfolio } from "@/lib/bot-local";

const CDI = 14.9;
const ctx = { grandTotal: 0, totalRendaMensal: 0, incomeGoal: 0, holdings: [], sources: [], alerts: [], hasEmergenciaCaixinha: false } as unknown as LocalPortfolio;

describe("aplicação por dias: pergunta sem produto e sem taxa", () => {
  it("usa 100% do CDI quando nada foi citado", () => {
    const r = dayYieldReply("Quanto me rende os 4000 mil em 30 dias ?", CDI);
    expect(r).not.toBeNull();
    expect(r!.answer.title).toMatch(/CDB a 100% do CDI, em 30 dias/);
    expect(r!.answer.value).toMatch(/4\.0\d\d,\d\d/);
  });

  it("'e em 30 dias?' reaproveita a aplicação anterior", () => {
    const first = dayYieldReply("Se eu deixar 4 dias 4000 mil rendendo 100% CDI e resgatar, com quanto eu fico?", CDI);
    expect(first).not.toBeNull();
    const second = dayYieldReply("E em 30 dias ?,", CDI, first!.cmd);
    expect(second).not.toBeNull();
    expect(second!.cmd).toMatchObject({ amount: 4000, days: 30 });
    expect(second!.answer.title).toMatch(/em 30 dias/);
  });

  it("sem aplicação anterior, 'e em 30 dias?' não responde", () => {
    expect(dayYieldReply("E em 30 dias ?", CDI)).toBeNull();
  });

  it("pergunta com novo valor não herda a anterior", () => {
    const first = dayYieldReply("deixo 4000 rendendo por 4 dias", CDI);
    const other = dayYieldReply("e 2000 em 10 dias no cdb a 110% do cdi", CDI, first!.cmd);
    expect(other!.cmd).toMatchObject({ amount: 2000, days: 10 });
  });
});

describe("reserva e emergência sozinhas", () => {
  it("'reserva' e 'emergência' explicam a reserva", () => {
    for (const q of ["reserva", "Emergência", "reserva de emergência"]) {
      const p = matchLocalPortfolio(q, ctx);
      expect(p?.kind).toBe("text");
      if (p?.kind === "text") expect(p.text).toMatch(/6 meses/);
    }
  });
});

describe("lacunas fechadas no motor determinístico (Fase 1)", () => {
  const PLAN: PlanSnapshot = {
    month: "2026-12",
    monthLabel: "dezembro 2026",
    salary: 6000,
    groups: [{ id: "g1", name: "CASA" }, { id: "g2", name: "LAZER" }],
    items: [{ id: "i1", name: "Aluguel", groupId: "g1", type: "fixo", planned: 2500, actual: 2500 }],
  };

  it("follow-up curto 'e se fosse 2 mil?' recalcula ou pede contexto sem ir para web", () => {
    const withPrev = followUpAmountReply("e se fosse 2 mil?", CDI, "quanto rende 1000 em 30 dias no CDI?");
    expect(withPrev).not.toBeNull();
    expect(answerMarkdown(withPrev!)).toContain("2.000,00");

    const noPrev = followUpAmountReply("e se fosse 2 mil?", CDI, null);
    expect(noPrev).not.toBeNull();
    expect(answerMarkdown(noPrev!)).toContain("2.000,00");
  });

  it("'posso comprar um celular de 3 mil parcelado?' simula sem lançar gasto", () => {
    const cmd = parseGenie("posso comprar um celular de 3 mil parcelado?", ["CASA", "LAZER"], CDI);
    expect(cmd.kind).toBe("canAfford");
    const ans = answer(cmd, PLAN, CDI);
    expect(ans).not.toBeNull();
    expect(answerMarkdown(ans!)).toContain("3.000");
  });

  it("'marca a luz como paga' gera comando markPaid (nunca spend)", () => {
    const cmd = parseGenie("marca a luz como paga", ["CASA"], CDI);
    expect(cmd).toEqual({ kind: "markPaid", name: "luz", group: null });
  });

  it("'quanto vou ter se guardar 500 por mês durante 5 anos?' usa 100% CDI estimado", () => {
    const cmd = parseGenie("quanto vou ter se guardar 500 por mês durante 5 anos?", ["CASA"], CDI);
    expect(cmd.kind).toBe("compound");
    if (cmd.kind === "compound") {
      expect(cmd.monthly).toBe(500);
      expect(cmd.months).toBe(60);
      expect(cmd.rateLabel).toContain("estimado");
    }
  });

  it("'quanto preciso investir por mês pra ter 5 mil de renda passiva?' calcula meta e aportes", () => {
    const cmd = parseGenie("quanto preciso investir por mês pra ter 5 mil de renda passiva?", ["CASA"], CDI);
    expect(cmd.kind).toBe("freedom");
    const ans = answer(cmd, PLAN, CDI);
    expect(ans).not.toBeNull();
    expect(ans!.value).toContain("/mês");
    expect(answerMarkdown(ans!)).toContain("1.500.000");
  });
});
