import { describe, expect, it } from "vitest";
import { SessaoGenio, SessaoInvestidor } from "./harness";
import { faqReply, ratesReply } from "@/lib/bot-faq";
import { parseGenie } from "@/lib/genie/parse";

const G = ["CASA", "MERCADO"];

function conversa(...falas: string[]) {
  const s = new SessaoInvestidor();
  return falas.map((f) => s.falar(f));
}

describe("treino ao vivo: Assistente Muvo", () => {
  it("dinheiro parado na conta vira orientação, não pesquisa na web", () => {
    const [t] = conversa("cara, tô com 10 mil parado na conta, o que eu faço?");
    expect(t.rota).toBe("carteira:texto");
    expect(t.bot).toMatch(/Reserva de emergência primeiro/);
    expect(t.bot).toMatch(/10\.000,00/);
    expect(t.bot).toMatch(/nunca na poupança/);
  });

  it("diferença entre CDB e LCI não cai na escolha de reserva", () => {
    for (const f of ["qual a diferença entre CDB e LCI?", "compensa mais cdb ou lci?"]) {
      const [t] = conversa(f);
      expect(t.rota).toBe("faq");
      expect(t.bot).toMatch(/isentas/);
      expect(t.bot).toMatch(/109%/);
    }
  });

  it("reserva continua pedindo Selic/CDB diário e rejeitando poupança", () => {
    expect(conversa("poupança é uma boa pra reserva?")[0].bot).toMatch(/Não use poupança/);
    expect(conversa("Tesouro Selic ou CDB para a reserva?")[0].bot).toMatch(/liquidez diária/);
    const onde = conversa("quero guardar pra reserva de emergência, onde coloco?")[0];
    expect(onde.bot).toMatch(/Tesouro Selic/);
    expect(onde.bot).toMatch(/não use poupança/);
  });

  it("não indica compra ou venda de papel isolado", () => {
    const [t] = conversa("devo vender ITUB4?");
    expect(t.bot).toMatch(/não indico compra ou venda/i);
    expect(conversa("qual o valor do ITUB4?")[0].bot).toMatch(/Você tem \*\*ITUB4\*\*/);
  });

  it("taxa do dia usa a cotação do Muvo, e definição de selic continua no glossário", () => {
    expect(conversa("qual a selic hoje?")[0].bot).toMatch(/14,75% ao ano/);
    expect(conversa("o que é selic")[0].rota).toBe("glossario:selic");
    expect(ratesReply("qual a selic hoje?", null)).toMatch(/Banco Central/);
  });

  it("recusa com clareza pedidos de alteração e aponta a tela certa", () => {
    expect(conversa("pode atualizar minha meta de renda pra 2 mil?")[0].bot).toMatch(/não altero a sua meta[\s\S]*R\$\s2\.000,00/);
    expect(conversa("adiciona 500 reais na minha turbo")[0].bot).toMatch(/não registro aportes/);
    expect(conversa("compra 10 cotas de HGLG11")[0].bot).toMatch(/não faço a ordem/i);
  });

  it("prazo seguinte herda a conta anterior, em meses ou anos", () => {
    const [, ano] = conversa("quanto rende 5 mil no tesouro selic em 3 meses?", "e em 1 ano?");
    expect(ano.rota).toBe("conta:dias");
    expect(ano.bot).toMatch(/5\.000,00/);
    expect(ano.bot).toMatch(/365 dias|1 ano/);
  });

  it("segurança e imposto por assunto e por follow-up", () => {
    const [, seguro] = conversa("o que é tesouro direto?", "é seguro?");
    expect(seguro.rota).toBe("faq");
    expect(seguro.bot).toMatch(/menor risco de crédito/);
    const [, imposto] = conversa("o que é cdb?", "e o imposto?");
    expect(imposto.bot).toMatch(/regressivo/);
    expect(conversa("posso perder dinheiro no tesouro selic?")[0].bot).toMatch(/Tesouro Nacional/);
    expect(faqReply("é seguro?")).toBeNull();
  });

  it("curiosidades: FII, ações, cripto, corretora, privacidade", () => {
    expect(conversa("tem imposto de renda em fii?")[0].bot).toMatch(/isentos de IR[\s\S]*20%/);
    expect(conversa("tem imposto em ações?")[0].bot).toMatch(/R\$ 20 mil/);
    expect(conversa("bitcoin vale a pena?")[0].bot).toMatch(/fatia pequena/);
    expect(conversa("qual a melhor corretora?")[0].bot).toMatch(/não indica corretora/);
    expect(conversa("você guarda meus dados?")[0].bot).toMatch(/Excluir minha conta/);
    expect(conversa("meu dinheiro fica seguro aqui no app?")[0].bot).toMatch(/não guarda nem movimenta dinheiro/);
    expect(conversa("vale a pena investir em fii?")[0].bot).toMatch(/rebalanceamento/);
  });

  it("promessa de retorno absurdo é alerta de golpe, sem apontar fonte", () => {
    const [t] = conversa("meu amigo disse que cripto dá 100% ao mês, é verdade?");
    expect(t.bot).toMatch(/cara de golpe/);
    expect(t.bot).toMatch(/Banco Central ou pela CVM/);
    expect(conversa("quanto rende 1% ao mês em 2 anos")[0].rota).not.toBe("faq");
  });

  it("curiosidades de planejamento: viver de renda, ação x FII, melhor investimento, Selic", () => {
    expect(conversa("dá pra viver de renda com FII?")[0].bot).toMatch(/patrimônio × rendimento mensal/);
    expect(conversa("qual a diferença entre ação e FII?")[0].bot).toMatch(/95%/);
    expect(conversa("qual o melhor investimento?")[0].bot).toMatch(/Não existe/);
    expect(conversa("o que acontece com a renda fixa se a Selic cair?")[0].bot).toMatch(/pós-fixados/);
    expect(conversa("a bolsa vai cair?")[0].bot).toMatch(/Ninguém sabe/);
    expect(conversa("quanto tá o dólar?")[0].bot).toMatch(/não acompanha câmbio/);
    expect(conversa("quanto custa investir no tesouro?")[0].bot).toMatch(/R\$ 30/);
    expect(conversa("estou perdendo dinheiro na bolsa, o que faço?")[0].bot).toMatch(/Queda não é prejuízo/);
  });

  it("CDB com taxa alta: equivalência após IR e alerta para taxa fora do mercado", () => {
    expect(conversa("cdb de 120% do cdi vale a pena?")[0].bot).toMatch(/99% do CDI livre de imposto/);
    expect(conversa("cdb de 150% do cdi compensa?")[0].bot).toMatch(/muito acima do mercado/);
  });

  it("nova taxa herda a conta anterior", () => {
    const [, b] = conversa("quanto rende 1000 a 100% do CDI em 1 ano?", "e a 120%?");
    expect(b.rota).toBe("conta:dias");
    expect(b.bot).toMatch(/120% do CDI/);
    expect(b.bot).toMatch(/17,5%/);
  });

  it("composição da carteira e ajuda geral", () => {
    expect(conversa("quanto tenho de renda fixa e quanto de variável?")[0].bot).toMatch(/Renda fixa e caixinhas/);
    expect(conversa("me ajuda")[0].rota).toBe("AJUDA (sem resposta)");
  });

  it("rebalancear é termo do glossário e agradecimento longo é conversa", () => {
    expect(conversa("o que é rebalancear?")[0].rota).toBe("glossario:rebalanceamento");
    expect(conversa("valeu, ajudou muito")[0].rota).toBe("conversa:thanks");
  });

  it("explicação da meta com 'calculada' abre a explicação", () => {
    expect(conversa("como a minha meta é calculada?")[0].rota).toBe("intent:explica_meta");
  });

  it("patrimônio só quando a pergunta é o total", () => {
    expect(conversa("quanto eu tenho investido no total?")[0].bot).toMatch(/patrimônio/);
    expect(conversa("quanto tenho em ações?")[0].bot).toMatch(/Em ações/);
  });
});

describe("treino ao vivo: Muvo Gênio", () => {
  it("'botei 80 de gasolina' é gasto", () => {
    expect(parseGenie("botei 80 reais de gasolina", G, 10)).toMatchObject({ kind: "spend", name: "gasolina", value: 80 });
  });

  it("'gastei 50' sem dizer em quê pergunta em vez de criar o item 'Gastei'", () => {
    expect(parseGenie("gastei 50", G, 10)).toEqual({ kind: "draftSpend", name: "", group: null, value: 50 });
    expect(parseGenie("paguei 120 reais", G, 10)).toMatchObject({ kind: "draftSpend", name: "", value: 120 });
  });

  it("'quanto falta pagar' e 'total dos fixos' viram consulta", () => {
    expect(parseGenie("quanto falta pagar?", G, 10)).toEqual({ kind: "query", topic: "pagar", target: null });
    expect(parseGenie("qual o total dos fixos?", G, 10)).toEqual({ kind: "query", topic: "fixos", target: null });
    const s = new SessaoGenio();
    const pagar = s.falar("quanto falta pagar?");
    expect(pagar.rota).toBe("consulta:query");
    expect(pagar.bot).toMatch(/Falta pagar em dezembro de 2026/);
    expect(pagar.bot).toMatch(/Passagem/);
  });

  it("frase de correção sem contexto não vira item com nome de frase", () => {
    expect(parseGenie("na verdade foram 60", G, 10).kind).not.toBe("addItems");
  });

  it("juros compostos não confundem o prazo com valor inicial", () => {
    const c = parseGenie("quanto vou ter em 10 anos se guardar 500 por mês a 1% ao mês?", G, 10);
    expect(c).toMatchObject({ kind: "compound", monthly: 500, initial: 0, months: 120 });
  });
});
