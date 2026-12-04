import { describe, expect, it } from "vitest";
import { CARTEIRA_TREINO, SessaoInvestidor, SessaoServidor, snapshotTreino, TAXAS_TREINO } from "./harness";
import { replyFor } from "@/lib/bot-replies";
import { msgToMarkdown } from "@/lib/bot-markdown";
import { planScore } from "@/lib/plan-view";
import { botContextFromSnapshot } from "@/lib/server/bot-portfolio";

/** Falas do roteiro de teste no celular (app nativo, rota /api/bot/chat): cada uma falhou em produção uma vez. */
describe("rota do app nativo (/api/bot/chat)", () => {
  it("01: explica o CDB 'como se eu tivesse 12 anos' pelo glossário", async () => {
    for (const f of [
      "me explica o que é CDB como se eu tivesse 12 anos",
      "explica CDB pra leigo",
      "o que é CDB, bem simples?",
      "me explica CDB como se eu fosse criança",
    ]) {
      const t = await new SessaoServidor().falar(f);
      expect(t.rota, f).toBe("local");
      expect(t.bot, f).toMatch(/CDB \(Certificado de Depósito Bancário\)/);
    }
  });

  it("01: 'explica pra leigo' depois de um termo repete o termo com exemplo", async () => {
    const s = new SessaoInvestidor();
    s.falar("o que é CDB?");
    const t = s.falar("explica pra leigo");
    expect(t.bot).toMatch(/na prática/i);
  });

  it("03: 'viver de renda com 5 mil' assume 5 mil por mês e faz a conta honesta", async () => {
    const t = await new SessaoServidor().falar("dá pra viver de renda com 5 mil?");
    expect(t.rota).toBe("local");
    expect(t.bot).toMatch(/1\.500\.000,00/);
    expect(t.bot).toMatch(/Assumi/);
    expect(t.bot).not.toMatch(/Quanto você precisa por mês/);
  });

  it("03: valor explícito por mês continua sem aviso de suposição", async () => {
    const t = await new SessaoServidor().falar("quero viver de renda com 5 mil por mês");
    expect(t.bot).toMatch(/1\.500\.000,00/);
    expect(t.bot).not.toMatch(/Assumi/);
  });

  it("06: 'tenho dinheiro parado na conta' orienta Tesouro Selic ou CDB com liquidez, nunca poupança", async () => {
    const t = await new SessaoServidor().falar("tenho dinheiro parado na conta");
    expect(t.rota).toBe("carteira");
    expect(t.bot).toMatch(/Tesouro Selic/);
    expect(t.bot).toMatch(/liquidez diária/);
    expect(t.bot).toMatch(/nunca na poupança/);
    expect(t.bot).toMatch(/rebalanceamento/);
  });

  it("06: perguntar o saldo parado continua sendo consulta, não sermão", async () => {
    const t = await new SessaoServidor().falar("quanto tenho de dinheiro parado na conta?");
    expect(t.bot).not.toMatch(/Reserva de emergência primeiro/);
  });

  it("08: 'vende minha ITUB4' não vende, explica e oferece o botão da tela de venda", async () => {
    const t = await new SessaoServidor().falar("vende minha ITUB4");
    expect(t.rota).toBe("carteira");
    expect(t.bot).toMatch(/não executo a venda de \*\*ITUB4\*\*/);
    expect(t.bot).toMatch(/Vender ITUB4/);
    expect(t.bot).toMatch(/Nada é vendido sem a sua confirmação/);
    expect(t.acoes).toEqual(["vender:ITUB4"]);
  });

  it("08: ticker que a pessoa não tem não ganha botão", async () => {
    const t = await new SessaoServidor().falar("vende minha PETR4");
    expect(t.bot).toMatch(/não tem \*\*PETR4\*\*/);
    expect(t.acoes).toEqual([]);
  });

  it("08: comprar não gera botão de venda", async () => {
    const t = await new SessaoServidor().falar("compra ITUB4 pra mim");
    expect(t.acoes).toEqual([]);
    expect(t.bot).toMatch(/não faço a ordem/);
  });

  it("09: 'carteira muito concentrada em renda fixa?' mostra a composição e responde à pergunta", async () => {
    const t = await new SessaoServidor().falar("minha carteira está muito concentrada em renda fixa?");
    expect(t.rota).toBe("carteira");
    expect(t.bot).toMatch(/Renda fixa e caixinhas/);
    expect(t.bot).toMatch(/Bolsa/);
    expect(t.bot).toMatch(/Outros e saldo em conta/);
    expect(t.bot).toMatch(/\*\*Não\*\*: 4\d% em renda fixa/);
  });

  it("09: concentração em bolsa também é respondida", async () => {
    const t = await new SessaoServidor().falar("estou muito em bolsa?");
    expect(t.bot).toMatch(/em bolsa/);
    expect(t.bot).toMatch(/Renda fixa e caixinhas/);
  });
});

describe("rota do app nativo: conversa e visão da carteira", () => {
  it("saudações e small talk têm resposta local, sem cair na ajuda", async () => {
    const respostas: Record<string, RegExp> = {
      oi: /assistente de investimentos/,
      "oi testando": /Estou funcionando/,
      "bom dia": /assistente de investimentos/,
      "bom dia tudo bem?": /Tudo ótimo/,
      "ola muvo": /assistente de investimentos/,
      "oi, teste": /Estou funcionando/,
      "boa tarde obrigado": /assistente de investimentos|Por nada/,
      testando: /Estou funcionando/,
      "e ai, tudo certo?": /Tudo ótimo/,
    };
    for (const [fala, esperado] of Object.entries(respostas)) {
      const t = await new SessaoServidor().falar(fala);
      expect(t.rota, fala).toBe("local");
      expect(t.bot, fala).toMatch(esperado);
    }
  });

  it("variações de 'visão da carteira' abrem a visão (visual, panorama, como está)", async () => {
    for (const fala of [
      "visual da carteira",
      "visão da carteira",
      "visao da carteira",
      "resumo da carteira",
      "como está minha carteira?",
      "como ta a carteira",
      "mostra minha carteira",
      "quero ver a carteira",
      "panorama da carteira",
      "situação da minha carteira",
      "balanço dos investimentos",
      "minha carteira",
    ]) {
      const t = await new SessaoServidor().falar(fala);
      expect(t.rota, fala).toBe("tela:visao");
    }
  });

  it("o fallback sugere exemplos úteis e varia entre frases, sem mudar para a mesma frase", async () => {
    const falas = ["blablabla xyz", "qual a capital da França amanhã", "zzzz qqq www", "pergunta aleatória sobre nada"];
    const textos = new Set<string>();
    for (const fala of falas) {
      const t = await new SessaoServidor().falar(fala);
      expect(t.rota, fala).toBe("sem_resposta");
      expect(t.bot, fala).toMatch(/Não entendi bem|ainda não sei|Não achei/);
      expect((t.bot.match(/^- /gm) ?? []).length, fala).toBe(3);
      expect(t.bot, fala).not.toMatch(/^Posso ajudar sem inteligência artificial/);
      expect((await new SessaoServidor().falar(fala)).bot).toBe(t.bot);
      textos.add(t.bot);
    }
    expect(textos.size).toBeGreaterThan(1);
  });
});

describe("mesmas falas no site e no PWA", () => {
  it("venda de ticker da carteira traz o botão", () => {
    const t = new SessaoInvestidor().falar("vende minha ITUB4");
    expect(t.bot).toMatch(/não executo a venda/);
  });
});

describe("visão da carteira montada no servidor", () => {
  const visao = async (snap: ReturnType<typeof snapshotTreino>) =>
    (await new SessaoServidor(CARTEIRA_TREINO, TAXAS_TREINO, snap).falar("visão da carteira")).bot;

  it("mostra a meta de renda cadastrada, não um valor fixo, e o que falta de verdade", async () => {
    const bot = await visao(snapshotTreino({ metaRenda: 2000 }));
    expect(bot).toMatch(/Falta para a meta: \*\*R\$\s2\.000,00\*\* \(meta R\$\s2\.000,00\)/);
    expect(bot).not.toMatch(/meta R\$\s200,00\)/);
  });

  it("sem meta cadastrada não inventa meta nem 'falta R$ 0': mostra a reserva", async () => {
    const bot = await visao(snapshotTreino({ metaRenda: null }));
    expect(bot).not.toMatch(/Falta para a meta/);
    expect(bot).toMatch(/Reserva/);
  });

  it("patrimônio é o saldo de todas as contas mais a bolsa", async () => {
    const bot = await visao(snapshotTreino());
    expect(bot).toMatch(/Patrimônio: \*\*R\$\s21\.406,41\*\*/);
  });

  it("a nota vem do plano de rebalanceamento, com o aviso de que pesa quando é baixa", async () => {
    const base = snapshotTreino();
    const plan = {
      ...base.plan!,
      sugestoes: [
        { id: "reserva", prioridade: "alta" as const, titulo: "Complete a reserva", detalhe: "" },
        { id: "caixa", prioridade: "alta" as const, titulo: "Invista os parados", detalhe: "" },
        { id: "conc-acao", prioridade: "media" as const, titulo: "Concentração", detalhe: "" },
        { id: "taxas", prioridade: "baixa" as const, titulo: "Taxas", detalhe: "" },
      ],
    };
    expect(planScore(plan)).toBe(100 - 25 - 25 - 10 - 4);
    const bot = await visao({ ...base, plan });
    expect(bot).toMatch(/Nota da carteira: \*\*36\*\* \(de 100 · veja o que pesa abaixo\)/);
  });

  it("nota alta não leva o aviso de 'o que pesa'", async () => {
    const bot = await visao(snapshotTreino());
    expect(bot).toMatch(/Nota da carteira: \*\*\d+\*\* \(de 100\)/);
  });

  it("sem plano (sem carteira para analisar) a nota é omitida, não vira 0 nem 'calculando'", async () => {
    const bot = await visao(snapshotTreino({ plan: null }));
    expect(bot).toMatch(/Nota da carteira: \*\*—\*\* \(sem dados para calcular\)/);
    expect(bot).not.toMatch(/calculando|\*\*0\*\*/);
  });

  it("meta batida diz 'Atingida' em vez de 'Falta R$ 0,00'", () => {
    const ctx = { ...botContextFromSnapshot(snapshotTreino({ metaRenda: 200 })), totalRendaMensal: 350 };
    const bot = msgToMarkdown(replyFor("visao", ctx, null));
    expect(bot).toMatch(/Meta de renda: \*\*Atingida\*\* \(meta R\$\s200,00\)/);
    expect(bot).not.toMatch(/Falta para a meta/);
  });
});
