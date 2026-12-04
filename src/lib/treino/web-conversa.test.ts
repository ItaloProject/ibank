import { describe, expect, it, vi } from "vitest";
import { CARTEIRA_TREINO, SessaoServidor, TAXAS_TREINO } from "./harness";
import { corpoDaResposta, responderChat } from "@/lib/server/bot-chat-core";
import { historicoParaServidor, perguntarAoServidor, type TurnoChat } from "@/lib/bot-chat-client";
import { markdownParaTexto, ofertaDe, partirOpcoes, respostaDaOpcao } from "@/lib/bot-opcoes";

/** fetch que responde como a rota /api/bot/chat, com a mesma decisão de resposta (sem rede nem banco). */
function servidorFalso() {
  const chamadas: { messages: TurnoChat[]; origem?: string }[] = [];
  const fetchFalso = vi.fn(async (_url: unknown, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body));
    chamadas.push(body);
    const r = await responderChat(body.messages, {
      rates: async () => TAXAS_TREINO,
      ctx: async () => CARTEIRA_TREINO,
      tela: async (intent) => `[tela: ${intent}]`,
    });
    return new Response(JSON.stringify(corpoDaResposta(r)), { status: 200 });
  }) as unknown as typeof fetch;
  return { fetchFalso, chamadas };
}

/** O que o site faz: manda o histórico, guarda a resposta e devolve o que ele mostra (texto, botões, rota). */
function clienteWeb() {
  const { fetchFalso, chamadas } = servidorFalso();
  const turnos: TurnoChat[] = [];
  async function falar(texto: string, enviar = texto) {
    turnos.push({ role: "user", content: enviar });
    const r = await perguntarAoServidor(turnos, fetchFalso);
    if (!r) throw new Error("servidor não respondeu");
    turnos.push({ role: "assistant", content: r.reply });
    const partes = partirOpcoes(r.reply);
    const botoes = partes?.opcoes ?? ofertaDe(r.reply) ?? [];
    return { ...r, enunciado: partes?.enunciado ?? r.reply, botoes };
  }
  return { falar, chamadas, turnos };
}

describe("site: alternativas numeradas tocáveis", () => {
  it("separa o enunciado das opções e some com o rodapé", () => {
    const p = partirOpcoes("Quanto você quer investir?\n\n1. R$ 1.000\n2. R$ 5.000\n3. R$ 10.000\n4. Outro valor (é só digitar, ex.: 2 mil)\n\nResponda com o número ou escreva do seu jeito.");
    expect(p?.enunciado).toBe("Quanto você quer investir?");
    expect(p?.opcoes.map((o) => o.n)).toEqual([1, 2, 3, 4]);
    expect(p?.opcoes[1].rotulo).toBe("R$ 5.000");
  });

  it("lista numerada comum (sem o rodapé do robô) não vira botão", () => {
    expect(partirOpcoes("Faça assim:\n\n1. Reserva\n2. Dívida\n3. Investir")).toBeNull();
    expect(partirOpcoes("Sem lista nenhuma.")).toBeNull();
  });

  it("oferta de próximo passo vira Sim / Agora não, e só ela", () => {
    expect(ofertaDe("Resultado.\n\nQuer que eu compare com o Tesouro Selic e a poupança?")?.map((o) => respostaDaOpcao(o))).toEqual(["sim", "agora nao"]);
    expect(ofertaDe("Posso explicar a diferença entre Tesouro Selic e CDB?")).not.toBeNull();
    expect(ofertaDe("Qual é o seu nome?")).toBeNull();
    expect(ofertaDe("Resultado sem pergunta.")).toBeNull();
  });

  it("o botão responde com o número da alternativa", () => {
    expect(respostaDaOpcao({ n: 2, rotulo: "R$ 5.000" })).toBe("2");
  });

  it("markdownParaTexto tira o negrito para telas sem markdown", () => {
    expect(markdownParaTexto("Faltam **R$ 588,00 por mês** de renda")).toBe("Faltam R$ 588,00 por mês de renda");
  });
});

describe("site: ida e volta com o servidor", () => {
  it("'quero investir' -> toca na opção 2 -> pergunta o prazo com R$ 5.000", async () => {
    const c = clienteWeb();
    const a = await c.falar("quero investir");
    expect(a.rota).toBe("conversa:valor");
    expect(a.enunciado).toBe("Quanto você quer investir?");
    expect(a.botoes).toHaveLength(4);

    const toque = a.botoes[1];
    const b = await c.falar(toque.rotulo, respostaDaOpcao(toque));
    expect(b.rota).toBe("conversa:prazo");
    expect(b.enunciado).toMatch(/R\$\s5\.000/);
    expect(b.botoes.map((o) => o.rotulo)).toContain("6 meses");

    const d = await c.falar("6 meses", "2");
    expect(d.rota).toBe("local");
    expect(d.reply).toMatch(/R\$\s5\.000,00/);
    expect(d.reply).toMatch(/6 meses/);
    expect(ofertaDe(d.reply)).not.toBeNull();
  });

  it("manda origem 'web' e o histórico completo a cada fala", async () => {
    const c = clienteWeb();
    await c.falar("quero investir");
    await c.falar("2");
    expect(c.chamadas.every((x) => x.origem === "web")).toBe(true);
    expect(c.chamadas[1].messages.map((m) => m.role)).toEqual(["user", "assistant", "user"]);
  });

  it("oferta: o botão Sim compara os produtos; Agora não encerra", async () => {
    const c = clienteWeb();
    const a = await c.falar("quanto rende 2000 no cdb em 6 meses");
    expect(a.botoes.map((o) => o.rotulo)).toEqual(["Sim", "Agora não"]);
    const sim = await c.falar("Sim", respostaDaOpcao(a.botoes[0]));
    expect(sim.rota).toBe("conversa:comparar");

    const c2 = clienteWeb();
    const b = await c2.falar("quanto rende 2000 no cdb em 6 meses");
    const nao = await c2.falar("Agora não", respostaDaOpcao(b.botoes[1]));
    expect(nao.rota).toBe("conversa:recusa");
  });

  it("'cancelar' encerra a pergunta pendente", async () => {
    const c = clienteWeb();
    await c.falar("quero vender");
    const r = await c.falar("cancelar");
    expect(r.rota).toBe("conversa:cancelado");
    expect(r.botoes).toHaveLength(0);
  });

  it("follow-ups com memória: 'e se for 2000?' e 'e no tesouro?'", async () => {
    const c = clienteWeb();
    await c.falar("quanto rende 1000 no cdb em 30 dias");
    await c.falar("e se for 2000?");
    const r = await c.falar("e no tesouro?");
    expect(r.reply).toMatch(/Tesouro Selic/);
    expect(r.reply).toMatch(/R\$\s2\.000,00/);
  });

  it("telas da carteira vêm com a intenção, para o site montar com os próprios blocos", async () => {
    const c = clienteWeb();
    const r = await c.falar("quero ver o rebalanceamento");
    expect(r.rota).toMatch(/^tela:/);
    expect(r.intent).toBe("rebal");
    expect(r.fala).toBe("quero ver o rebalanceamento");
  });

  it("'quanto falta pra minha meta?' dá o número primeiro", async () => {
    const r = await clienteWeb().falar("quanto falta pra minha meta?");
    expect(r.reply).toMatch(/^Faltam \*\*R\$\s588,00 por mês\*\*/);
    expect(r.botoes.map((o) => o.rotulo)).toEqual(["Sim", "Agora não"]);
  });
});

describe("site: cliente do servidor", () => {
  it("histórico: começa e termina numa fala da pessoa, sem turnos vazios", () => {
    const h = historicoParaServidor([
      { role: "assistant", content: "Oi!" },
      { role: "user", content: "oi" },
      { role: "assistant", content: " " },
      { role: "assistant", content: "Olá" },
      { role: "user", content: "quero investir" },
    ]);
    expect(h.map((t) => t.content)).toEqual(["oi", "Olá", "quero investir"]);
  });

  it("sem resposta do servidor (erro, 403, rede) devolve null e o site segue local", async () => {
    const turnos: TurnoChat[] = [{ role: "user", content: "oi" }];
    expect(await perguntarAoServidor(turnos, (async () => new Response("{}", { status: 403 })) as typeof fetch)).toBeNull();
    expect(await perguntarAoServidor(turnos, (async () => { throw new Error("offline"); }) as typeof fetch)).toBeNull();
    expect(await perguntarAoServidor(turnos, (async () => new Response("não é json", { status: 200 })) as typeof fetch)).toBeNull();
    expect(await perguntarAoServidor([{ role: "assistant", content: "x" }], fetch)).toBeNull();
  });

  it("resposta não entendida volta com answered=false, para o site tentar o resto", async () => {
    const r = await clienteWeb().falar("blablabla xyz qwerty");
    expect(r.answered).toBe(false);
  });
});

describe("servidor: 'dá um exemplo' depois de um termo", () => {
  it("usa o termo da fala anterior", async () => {
    const s = new SessaoServidor();
    await s.falar("o que é CDB?");
    const t = await s.falar("dá um exemplo");
    expect(t.rota).toBe("local");
    expect(t.bot).toMatch(/CDB na prática/);
  });

  it("sem termo antes, não inventa", async () => {
    const t = await new SessaoServidor().falar("dá um exemplo");
    expect(t.bot).not.toMatch(/na prática/);
  });
});
