import { describe, expect, it } from "vitest";
import { SessaoServidor } from "./harness";
import { limparFala } from "@/lib/server/bot-fala";

/** Conversa inteira com o servidor: devolve cada turno (rota + texto). */
async function conversa(...falas: string[]) {
  const s = new SessaoServidor();
  const turnos = [];
  for (const f of falas) turnos.push(await s.falar(f));
  return turnos;
}
const ultimo = async (...falas: string[]) => (await conversa(...falas)).at(-1)!;

describe("fala natural: gíria, abreviação e erro de digitação", () => {
  const casos: [string, string][] = [
    ["vc", "voce"],
    ["qto rende 2k", "quanto rende 2 mil"],
    ["qro investir 10k", "quero investir 10 mil"],
    ["oq é cdb", "o que e cdb"],
    ["pq a bolsa caiu", "por que a bolsa caiu"],
    ["to com 10 mil parado", "estou com 10 mil parado"],
    ["R$5k", "r$ 5 mil"],
  ];
  for (const [entrada, saida] of casos) {
    it(`"${entrada}" vira "${saida}"`, () => expect(limparFala(entrada)).toBe(saida));
  }

  it("não 'corrige' palavras que já existem nem mexe em tickers", () => {
    expect(limparFala("quero vender petr4")).toBe("quero vender petr4");
    expect(limparFala("pra mim")).toBe("pra mim");
  });

  it("'oq é cdb' cai no glossário", async () => {
    const t = await ultimo("oq é cdb");
    expect(t.rota).toBe("local");
    expect(t.bot).toMatch(/Certificado de Depósito Bancário/);
  });

  it("'qro invstir 10k por 6 meses' calcula direto, sem perguntar o que já foi dito", async () => {
    const t = await ultimo("qro invstir 10k por 6 meses");
    expect(t.bot).toMatch(/R\$\s10\.000,00/);
    expect(t.bot).toMatch(/6 meses/);
  });

  it("'qto rende 2k no cdb por 6 meses' calcula", async () => {
    const t = await ultimo("qto rende 2k no cdb por 6 meses");
    expect(t.bot).toMatch(/R\$\s2\.000,00/);
  });

  it("'quero vender petr4' reconhece o ticker, mesmo fora da carteira", async () => {
    const t = await ultimo("quero vender petr4");
    expect(t.bot).toMatch(/PETR4/);
    expect(t.rota).toBe("carteira");
  });

  it("'vnder' (com erro) pergunta qual ativo e aceita o ticker", async () => {
    const [a, b] = await conversa("vnder", "petr4");
    expect(a.rota).toBe("conversa:vender");
    expect(b.bot).toMatch(/PETR4/);
  });
});

describe("clareamento: pergunta de volta com alternativas e aceita resposta curta", () => {
  it("'quero investir' sem valor pergunta quanto, com opções numeradas", async () => {
    const t = await ultimo("quero investir");
    expect(t.rota).toBe("conversa:valor");
    expect(t.bot).toMatch(/1\. R\$\s1\.000[\s\S]*4\. Outro valor/);
  });

  it("'2' escolhe a segunda opção e a conversa pergunta o prazo; 'a segunda' escolhe 6 meses", async () => {
    const [, valor, prazo] = await conversa("quero investir", "2", "a segunda");
    expect(valor.rota).toBe("conversa:prazo");
    expect(valor.bot).toMatch(/R\$\s5\.000/);
    expect(prazo.bot).toMatch(/6 meses/);
    expect(prazo.bot).toMatch(/R\$\s5\.000,00/);
  });

  it("'o de 30 dias' responde ao prazo", async () => {
    const t = await ultimo("quero investir 5 mil", "o de 30 dias");
    expect(t.bot).toMatch(/30 dias/);
    expect(t.bot).toMatch(/R\$\s5\.000,00/);
  });

  it("valor digitado no lugar da opção também vale", async () => {
    const [, a, b] = await conversa("quanto rende?", "10 mil", "1 ano");
    expect(a.rota).toBe("conversa:prazo");
    expect(a.bot).toMatch(/R\$\s10\.000/);
    expect(b.bot).toMatch(/1 ano/);
  });

  it("trocar o valor no meio do caminho refaz a pergunta de prazo", async () => {
    const [, , c] = await conversa("quanto rende 1k", "10 mil", "1 ano");
    expect(c.bot).toMatch(/R\$\s10\.000,00/);
  });

  it("'não sei' escolhe um padrão em vez de travar", async () => {
    const t = await ultimo("quero investir", "não sei", "tanto faz");
    expect(t.bot).toMatch(/R\$\s5\.000,00/);
    expect(t.bot).toMatch(/1 ano/);
  });

  it("'quero vender' lista as posições da carteira e '1' escolhe a primeira", async () => {
    const [a, b] = await conversa("quero vender", "1");
    expect(a.rota).toBe("conversa:vender");
    expect(a.bot).toMatch(/1\. HGLG11/);
    expect(b.bot).toMatch(/HGLG11/);
    expect(b.acoes).toContain("vender:HGLG11");
  });

  it("'comprar' pergunta o tipo e '1' leva para os FIIs", async () => {
    const [a, b] = await conversa("comprar", "1");
    expect(a.rota).toBe("conversa:comprar");
    expect(b.rota).toBe("tela:fiis");
  });

  it("'quero guardar dinheiro' pergunta o objetivo; reserva aponta Tesouro Selic/CDB, nunca poupança", async () => {
    const [a, b] = await conversa("quero guardar dinheiro", "1");
    expect(a.rota).toBe("conversa:objetivo");
    expect(b.bot).toMatch(/Tesouro Selic/);
    expect(b.bot).toMatch(/não use poupança/);
  });

  it("'a terceira' escolhe longo prazo", async () => {
    const t = await ultimo("quero guardar dinheiro", "a terceira");
    expect(t.bot).toMatch(/5 anos ou mais/);
  });

  it("'cdb ou tesouro?' depende do objetivo: pergunta antes de opinar", async () => {
    const [a, b] = await conversa("cdb ou tesouro?", "4");
    expect(a.bot).toMatch(/Depende do objetivo/);
    expect(b.bot).toMatch(/CDB/);
    expect(b.bot).toMatch(/Tesouro Selic/);
  });

  it("'renda' sozinha pergunta qual renda; '2' mostra quanto falta para a meta", async () => {
    const [a, b] = await conversa("renda", "2");
    expect(a.rota).toBe("conversa:renda");
    expect(b.bot).toMatch(/Faltam \*\*R\$\s588,00 por mês\*\*/);
  });

  it("'meu dinheiro tá rendendo bem?' oferece três ângulos", async () => {
    const [a, b] = await conversa("meu dinheiro ta rendendo bem?", "3");
    expect(a.rota).toBe("conversa:avaliar");
    expect(b.bot).toMatch(/parado/i);
  });

  it("resposta fora das opções não trava: cai no fluxo normal", async () => {
    const t = await ultimo("quero investir", "o que é cdb?");
    expect(t.bot).toMatch(/Certificado de Depósito Bancário/);
  });
});

describe("follow-ups com memória da conversa", () => {
  const base = "quanto rende 1000 no cdb em 30 dias";

  it("'e se for 2000?' mantém produto e prazo", async () => {
    const t = await ultimo(base, "e se for 2000?");
    expect(t.bot).toMatch(/CDB/);
    expect(t.bot).toMatch(/R\$\s2\.000,00/);
    expect(t.bot).toMatch(/30 dias/);
  });

  it("'e no tesouro?' troca só o produto e guarda o valor", async () => {
    const t = await ultimo(base, "e se for 2000?", "e no tesouro?");
    expect(t.bot).toMatch(/Tesouro Selic/);
    expect(t.bot).toMatch(/R\$\s2\.000,00/);
  });

  it("encadeia: valor, produto, poupança e prazo, cada um sobre o anterior", async () => {
    const t = await conversa(base, "e se for 2000?", "e no tesouro?", "e na poupança?", "e em 1 ano?");
    expect(t[3].bot).toMatch(/poupança/);
    expect(t[3].bot).toMatch(/R\$\s2\.000,00/);
    expect(t[4].bot).toMatch(/poupança/);
    expect(t[4].bot).toMatch(/365 dias|1 ano/);
  });

  it("'e em 1 ano?' continua funcionando", async () => {
    const t = await ultimo(base, "e em 1 ano?");
    expect(t.bot).toMatch(/1 ano|365 dias/);
    expect(t.bot).toMatch(/R\$\s1\.000,00/);
  });

  it("'e com 8 mil?' depois de 'viver de renda' recalcula o custo de vida", async () => {
    const t = await ultimo("dá pra viver de renda com 5 mil?", "e com 8 mil?");
    expect(t.bot).toMatch(/R\$\s2\.400\.000,00/);
  });
});

describe("ofertas de próximo passo (sempre uma pergunta, nunca uma ação)", () => {
  const rendimento = "quanto rende 2000 no cdb em 6 meses";

  it("conta de rendimento fecha com oferta de comparar; 'sim' compara CDB, Tesouro e poupança", async () => {
    const [a, b] = await conversa(rendimento, "sim");
    expect(a.bot).toMatch(/Quer que eu compare com o Tesouro Selic e a poupança\?$/);
    expect(b.rota).toBe("conversa:comparar");
    expect(b.bot).toMatch(/CDB 100% do CDI[\s\S]*Tesouro Selic[\s\S]*Poupança/);
  });

  it("'não' encerra com educação, sem insistir", async () => {
    const t = await ultimo(rendimento, "nao");
    expect(t.rota).toBe("conversa:recusa");
    expect(t.bot).not.toMatch(/\?$/);
  });

  it("respostas de ofertas aceitam 'quero', 'pode', 'bora'", async () => {
    for (const sim of ["quero", "pode", "bora", "claro"]) {
      const t = await ultimo(rendimento, sim);
      expect(t.rota, sim).toBe("conversa:comparar");
    }
  });

  it("'viver de renda' oferece o aporte mensal; 'sim' pergunta em quantos anos; '20' calcula", async () => {
    const t = await conversa("dá pra viver de renda com 5 mil?", "sim", "20");
    expect(t[0].bot).toMatch(/Quer que eu estime quanto você precisa aportar por mês/);
    expect(t[1].rota).toBe("conversa:anos");
    expect(t[1].bot).toMatch(/1\. 10 anos/);
    expect(t[2].rota).toBe("conversa:aporte");
    expect(t[2].bot).toMatch(/R\$\s4\.\d{3},\d{2} por mês|R\$\s\d\.\d{3},\d{2} por mês/);
  });

  it("dinheiro parado oferece estimar o rendimento e o 'quero' calcula com aquele valor", async () => {
    const [a, b] = await conversa("to com 10 mil parado", "quero");
    expect(a.bot).toMatch(/Quer que eu estime quanto rendem R\$\s10\.000/);
    expect(b.bot).toMatch(/R\$\s10\.000,00/);
  });

  it("renda passiva: responde o número primeiro e oferece o detalhe", async () => {
    const [a, b] = await conversa("quanto tenho de renda passiva?", "sim");
    expect(a.bot).toMatch(/^Você recebe cerca de \*\*R\$\s412,00 por mês\*\*/);
    expect(a.bot.length).toBeLessThan(260);
    expect(a.bot).toMatch(/\?$/);
    expect(b.bot).toMatch(/TURBO/);
  });

  it("'quanto falta pra minha meta?' dá o número direto e oferece o capital necessário", async () => {
    const [a, b] = await conversa("quanto falta pra minha meta?", "sim");
    expect(a.bot).toMatch(/Faltam \*\*R\$\s588,00 por mês\*\*/);
    expect(a.bot).toMatch(/\?$/);
    expect(b.rota).toBe("tela:meta");
  });

  it("a comparação conta o que realmente difere (CDB e Tesouro Selic rendem quase igual)", async () => {
    const t = await ultimo(rendimento, "sim");
    expect(t.bot).toMatch(/FGC/);
    expect(t.bot).toMatch(/Posso explicar a diferença entre Tesouro Selic e CDB\?$/);
  });
});

describe("sem regressão: pedidos completos não viram interrogatório", () => {
  it("'investir 10 mil por 1 ano' calcula direto", async () => {
    const t = await ultimo("investir 10 mil por 1 ano");
    expect(t.bot).toMatch(/R\$\s10\.000,00/);
    expect(t.rota).toBe("local");
  });

  it("'quero investir em FIIs' não pergunta valor", async () => {
    const t = await ultimo("quero investir em fiis");
    expect(t.rota).not.toBe("conversa:valor");
  });

  it("'sim' solto, sem pergunta pendente, não inventa contexto", async () => {
    const t = await ultimo("oi", "sim");
    expect(t.rota).not.toMatch(/^conversa:(comparar|anos|aporte)/);
  });
});

describe("cancelar encerra o fluxo pendente com resposta curta", () => {
  const fluxos: [string, string[]][] = [
    ["venda", ["quero vender"]],
    ["valor", ["quero investir"]],
    ["prazo", ["quero investir 5 mil"]],
    ["objetivo", ["quero guardar dinheiro"]],
    ["comprar", ["comprar"]],
    ["comparação", ["quanto rende 2000 no cdb em 6 meses"]],
    ["estimativa", ["to com 10 mil parado"]],
    ["aporte", ["dá pra viver de renda com 5 mil?", "sim"]],
  ];
  for (const [nome, inicio] of fluxos) {
    for (const cancela of ["cancelar", "Cancela!", "deixa", "desiste", "deixa pra lá", "esquece"]) {
      it(`${nome}: "${cancela}" encerra`, async () => {
        const t = await ultimo(...inicio, cancela);
        expect(t.rota).toBe("conversa:cancelado");
        expect(t.bot).toMatch(/cancelei/);
        expect(t.bot).not.toMatch(/Não entendi|Veja o que eu sei/);
        expect(t.bot.length).toBeLessThan(120);
      });
    }
  }

  it("depois de cancelar, uma pergunta nova funciona normalmente", async () => {
    const t = await ultimo("quero vender", "cancelar", "o que é cdb?");
    expect(t.bot).toMatch(/Certificado de Depósito Bancário/);
  });

  it("'cancelar' sem nada pendente não vira cancelamento", async () => {
    const t = await ultimo("cancelar");
    expect(t.rota).not.toBe("conversa:cancelado");
  });

  it("'não' dentro de uma pergunta com opções também encerra; 'não sei' continua escolhendo padrão", async () => {
    expect((await ultimo("quero vender", "não")).rota).toBe("conversa:cancelado");
    expect((await ultimo("quero investir", "não sei")).rota).toBe("conversa:prazo");
  });

  it("'não' a uma oferta segue com a recusa de sempre", async () => {
    expect((await ultimo("quanto rende 2000 no cdb em 6 meses", "não")).rota).toBe("conversa:recusa");
  });
});
