/**
 * Conversa do assistente Muvo: lembra o assunto, pergunta de volta quando falta um dado e aceita respostas curtas
 * ("1", "a segunda", "o de 30 dias", "sim"). O servidor não guarda estado: o que está pendente é lido da
 * última mensagem do próprio assistente (cada pergunta tem um cabeçalho fixo e as opções numeradas), e as
 * respostas curtas das mensagens antigas são refeitas do mesmo jeito, então "e no Tesouro?" ainda acha a conta.
 * Nada aqui executa ação: só pergunta, calcula ou reescreve a fala para as regras que já existem.
 */
import { financeAnswer } from "@/lib/genie/finance-answer";
import { dayYieldReply, yieldHistory, type DayYield } from "@/lib/genie/local-answer";
import { NUMBER_RE, parseNumber } from "@/lib/genie/calc";
import { REAL_RATE_YEAR, yearToMonth } from "@/lib/finance-calc";
import type { BotPortfolioContext } from "@/lib/bot-replies";
import { limparFala } from "@/lib/server/bot-fala";

export type LocalMessage = { role: "user" | "assistant"; content: string };

export type Passo =
  | { tipo: "responde"; texto: string; rota: string }
  | { tipo: "reescreve"; texto: string }
  | { tipo: "segue"; texto: string };

export type ConversaDeps = {
  cdi: () => Promise<number>;
  /** Carteira da pessoa, só carregada quando a pergunta de volta depende dela (ex.: qual ativo vender). */
  ctx?: () => Promise<BotPortfolioContext | null>;
};

/* ───────────── formatação e leitura de números ───────────── */

const rs = (n: number) => `R$ ${n.toLocaleString("pt-BR", { maximumFractionDigits: 0 })}`;
const rs2 = (n: number) => `R$ ${n.toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

const VALOR = new RegExp(String.raw`(${NUMBER_RE})(?![\d.,])(?!\s*(?:%|dias?|semanas?|mes(?:es)?|anos?|x\b|vezes))`, "g");
const PRAZO = /\b(\d+)\s*(dias?|semanas?|meses|mes|anos?)\b/;
const PRODUTO = /\b(cdb|lci|lca|rdb|tesouro(?: selic| direto)?|poupanca)\b/;

/** Primeiro valor em reais do texto (sem confundir com prazo ou porcentagem). */
export function valorEm(t: string): number | null {
  for (const m of t.matchAll(VALOR)) {
    const v = parseNumber(m[1]);
    if (v !== null && v > 0) return v;
  }
  return null;
}

function prazoEm(t: string): string | null {
  const m = t.match(PRAZO);
  return m ? `${m[1]} ${m[2]}` : null;
}

/** "R$ 5.000" escrito pelo próprio assistente, de volta para número. */
function valorDoAssistente(texto: string): number | null {
  const m = texto.match(/R\$\s*([\d.]+(?:,\d+)?)/);
  return m ? parseNumber(m[1]) : null;
}

/* ───────────── perguntas com opções ───────────── */

type Opcao = { rotulo: string; chave?: RegExp };

function pergunta(cabecalho: string, opcoes: Opcao[]): string {
  return `${cabecalho}\n\n${opcoes.map((o, i) => `${i + 1}. ${o.rotulo}`).join("\n")}\n\nResponda com o número ou escreva do seu jeito.`;
}

const ORDINAL: Record<string, number> = { primeir: 0, segund: 1, terceir: 2, quart: 3 };

/** Qual opção a pessoa escolheu: número, ordinal ("a segunda") ou uma palavra da opção ("o de 30 dias"). */
function escolha(t: string, opcoes: Opcao[]): number | null {
  const n = opcoes.length;
  const limpo = t.replace(/[?!.,;]+/g, " ").replace(/\s+/g, " ").trim();
  const num = limpo.match(/^(?:quero |pode ser |vou (?:de|com) |me da |escolho |fico com |vai de )?(?:a |o |opcao |numero |n )?(\d)(?: por favor| pfv)?$/) ?? limpo.match(/\b(?:opcao|numero)\s*(\d)\b/);
  if (num) {
    const i = Number(num[1]) - 1;
    return i >= 0 && i < n ? i : null;
  }
  const ord = limpo.match(/\b(primeir|segund|terceir|quart|ultim)[oa]\b/);
  if (ord) return ord[1] === "ultim" ? n - 1 : ORDINAL[ord[1]] < n ? ORDINAL[ord[1]] : null;
  const achadas = opcoes.map((o, i) => (o.chave?.test(limpo) ? i : -1)).filter((i) => i >= 0);
  return achadas.length === 1 ? achadas[0] : null;
}

const SEM_PREFERENCIA = /\b(?:nao sei|tanto faz|qualquer (?:um|uma|coisa)|voce escolhe|escolhe voce|decide voce|sugere|me sugere|o que voce recomenda|sei la)\b/;

/* ───────────── as perguntas ───────────── */

const VALORES = [1000, 5000, 10000];
const Q_VALOR = "Quanto você quer investir?";
const opcoesValor: Opcao[] = [...VALORES.map((v) => ({ rotulo: rs(v), chave: undefined })), { rotulo: "Outro valor (é só digitar, ex.: 2 mil)" }];
const perguntaValor = () => pergunta(Q_VALOR, opcoesValor);

const PRAZOS: { rotulo: string; texto: string; chave: RegExp }[] = [
  { rotulo: "30 dias (dinheiro que você pode precisar logo)", texto: "30 dias", chave: /\b30 dias\b|\b1 mes\b|curto prazo|logo|rapido/ },
  { rotulo: "6 meses", texto: "6 meses", chave: /\b6 meses\b|semestre/ },
  { rotulo: "1 ano", texto: "1 ano", chave: /\b1 ano\b|\bum ano\b/ },
  { rotulo: "5 anos ou mais (longo prazo)", texto: "5 anos", chave: /\b5 anos\b|longo prazo|aposentadoria/ },
];
const RE_PRAZO_Q = /Por quanto tempo você deixaria (R\$ [\d.]+)(?: n[oa] ([^?]+?))? investido\?/;
const perguntaPrazo = (valor: number, produto?: string | null) =>
  pergunta(`Por quanto tempo você deixaria ${rs(valor)}${produto ? ` n${/^(?:poupanca|poupança)$/.test(produto) ? "a" : "o"} ${produto}` : ""} investido?`, PRAZOS.map((p) => ({ rotulo: p.rotulo, chave: p.chave })));

const Q_VENDER = "Qual ativo você quer vender?";
const Q_COMPRAR = "O que você está pensando em comprar?";
const opcoesComprar: Opcao[] = [
  { rotulo: "Fundos imobiliários (FIIs)", chave: /\bfiis?\b|fundos?/ },
  { rotulo: "Ações", chave: /\bacoes?\b|bolsa/ },
  { rotulo: "Renda fixa (Tesouro, CDB)", chave: /renda fixa|tesouro|\bcdb\b|\blci\b|\blca\b/ },
  { rotulo: "Ainda não sei: ver onde aportar este mês", chave: /nao sei|onde aportar|aportar/ },
];

const Q_OBJETIVO = "Para que é esse dinheiro?";
const opcoesObjetivo: Opcao[] = [
  { rotulo: "Reserva de emergência", chave: /reserva|emergencia|imprevisto/ },
  { rotulo: "Algo nos próximos 2 anos (viagem, carro, entrada)", chave: /viagem|carro|entrada|casa|curto|2 anos|1 ano/ },
  { rotulo: "Longo prazo (5 anos ou mais)", chave: /longo|aposent|filho|futuro|5 anos|10 anos/ },
  { rotulo: "Só quero entender a diferença entre os produtos", chave: /diferenca|entender|comparar/ },
];
const perguntaObjetivo = (comparando?: [string, string]) =>
  pergunta(`${comparando ? `**${comparando[0]} ou ${comparando[1]}?** Depende do objetivo.\n\n` : ""}${Q_OBJETIVO}`, opcoesObjetivo);

const Q_RENDA = "Qual renda você quer ver?";
const opcoesRenda: Opcao[] = [
  { rotulo: "Quanto recebo de renda passiva por mês", chave: /passiva|recebo|quanto recebo/ },
  { rotulo: "Quanto falta para a minha meta de renda", chave: /meta|falta/ },
  { rotulo: "Como aumentar a minha renda passiva", chave: /aumentar|crescer|mais renda/ },
  { rotulo: "Quanto preciso para viver de renda", chave: /viver|precisar|preciso/ },
];

const Q_AVALIAR = "Posso olhar isso por três ângulos. Qual você prefere?";
const opcoesAvaliar: Opcao[] = [
  { rotulo: "Sua renda passiva atual e a meta", chave: /renda|meta/ },
  { rotulo: "A nota e a visão completa da carteira", chave: /nota|visao|carteira|completa/ },
  { rotulo: "O dinheiro parado em conta e quanto ele perde", chave: /parado|conta|perde/ },
];

const Q_ANOS = /Em quantos anos você quer chegar a (R\$ [\d.]+)\?/;
const opcoesAnos: Opcao[] = [
  { rotulo: "10 anos", chave: /\b10 anos\b/ },
  { rotulo: "20 anos", chave: /\b20 anos\b/ },
  { rotulo: "30 anos", chave: /\b30 anos\b/ },
  { rotulo: "Outro prazo (é só digitar, ex.: 15 anos)" },
];
const perguntaAnos = (alvo: number) => pergunta(`Em quantos anos você quer chegar a ${rs(alvo)}?`, opcoesAnos);

/* ───────────── ofertas de próxima ação (sempre perguntas) ───────────── */

export const OFERTA = {
  comparar: "Quer que eu compare com o Tesouro Selic e a poupança?",
  estimarParado: (v: number) => `Quer que eu estime quanto rendem ${rs(v)} em 30 dias no CDB 100% do CDI?`,
  estimarSemValor: "Quer que eu estime o rendimento disso? Me diga o valor e eu calculo.",
  aportar: (alvo: number) => `Quer que eu estime quanto você precisa aportar por mês para juntar ${rs(alvo)}?`,
  rebalancear: "Quer ver no rebalanceamento quanto ajustar?",
  diferenca: (a: string, b: string) => `Posso explicar a diferença entre ${a} e ${b}?`,
  capitalMeta: "Quer ver quanto capital falta para fechar essa diferença?",
  fontesRenda: "Quer ver de onde vem cada parte dessa renda?",
} as const;

const RE_OFERTA = {
  comparar: /Quer que eu compare com o Tesouro Selic e a poupança\?\s*$/,
  estimarParado: /Quer que eu estime quanto rendem (R\$ [\d.]+) em 30 dias no CDB 100% do CDI\?\s*$/,
  estimarSemValor: /Quer que eu estime o rendimento disso\? Me diga o valor e eu calculo\.\s*$/,
  aportar: /Quer que eu estime quanto você precisa aportar por mês para juntar (R\$ [\d.]+)\?\s*$/,
  rebalancear: /Quer ver no rebalanceamento quanto ajustar\?\s*$/,
  diferenca: /Posso explicar a diferença entre (.+?) e (.+?)\?\s*$/,
  capitalMeta: /Quer ver quanto capital falta para fechar essa diferença\?\s*$/,
  fontesRenda: /Quer ver de onde vem cada parte dessa renda\?\s*$/,
};

const SIM = /^(?:sim|s|ss|claro|quero|quero sim|pode|pode sim|pode ser|bora|vamos|manda|manda ver|faz|faz isso|isso|isso mesmo|ok|okay|uhum|aham|com certeza|por favor|pfv|positivo|show|beleza)(?: por favor| pfv| mesmo| ai| ver| sim)?$/;
const NAO = /^(?:nao|n|nao quero|agora nao|deixa|deixa pra la|depois|nao precisa|nao obrigado|nao valeu|nope|por enquanto nao)(?: obrigado| obrigada| valeu)?$/;

const CANCELA = /^(?:cancel\w*|desist\w*|esquece|esquece isso|deixa quieto|deixa isso|deixa pra la|deixa|para|parar|pare|chega|sair|voltar|volta|fechar|encerrar|encerra|nao quero mais|nao quero|deixa de lado|melhor nao|esquece isso ai)(?: isso| tudo| por favor| pfv| obrigado| obrigada| valeu)?$/;
const CANCELADO = "Tudo bem, cancelei. Se quiser retomar, é só me dizer o que você precisa.";

function limparCurta(t: string): string {
  return t.replace(/[?!.,;]+/g, " ").replace(/\s+/g, " ").trim();
}

/* ───────────── cálculos que a conversa faz sozinha ───────────── */

function compararProdutos(base: DayYield, cdi: number): string {
  const itens: [string, DayYield][] = [
    ["CDB 100% do CDI", { ...base, product: "cdb", pct: 100, rateYear: null }],
    ["Tesouro Selic", { ...base, product: "tesouro", pct: null, rateYear: null }],
    ["Poupança", { ...base, product: "poupanca", pct: null, rateYear: null }],
  ];
  const linhas = itens.map(([nome, cmd]) => `- ${nome}: **${rs2(financeAnswer(cmd, cdi, null).raw ?? cmd.amount)}**`);
  const dias = base.businessDays ? `${base.businessDays} dias úteis` : base.days === 1 ? "1 dia" : `${base.days} dias`;
  return (
    `**Comparando ${rs2(base.amount)} por ${dias}** (valor no resgate, já sem Imposto de Renda):\n\n${linhas.join("\n")}\n\n` +
    `Estimativa com o CDI de hoje, sem taxas de corretora; na poupança o rendimento só entra no aniversário do depósito. ` +
    `CDB 100% do CDI e Tesouro Selic rendem quase o mesmo; a diferença está em quem garante (FGC até R$ 250 mil no CDB; Tesouro Nacional no Tesouro) e na liquidez de cada um. ` +
    OFERTA.diferenca("Tesouro Selic", "CDB")
  );
}

function aporteParaMeta(alvo: number, anos: number): string {
  const n = Math.round(anos * 12);
  const r = yearToMonth(REAL_RATE_YEAR);
  const aporte = (alvo * r) / (Math.pow(1 + r, n) - 1);
  return (
    `Para juntar **${rs(alvo)}** em **${anos} ${anos === 1 ? "ano" : "anos"}**, rendendo ${Math.round(REAL_RATE_YEAR * 100)}% ao ano acima da inflação (valores de hoje), ` +
    `você precisaria aportar cerca de **${rs2(aporte)} por mês**.\n\n` +
    "É uma projeção, não uma promessa: se o rendimento real vier menor, o aporte necessário sobe. Prazos mais longos pesam muito a seu favor, porque os juros trabalham por mais tempo."
  );
}

/* ───────────── resolver respostas às perguntas anteriores ───────────── */

type Pendencia =
  | { id: "valor" }
  | { id: "prazo"; valor: number; produto: string | null }
  | { id: "vender"; tickers: string[] }
  | { id: "comprar" }
  | { id: "objetivo"; comparando: [string, string] | null }
  | { id: "renda" }
  | { id: "avaliar" }
  | { id: "anos"; alvo: number }
  | { id: "oferta"; oferta: keyof typeof RE_OFERTA; args: string[] };

function pendenciaDe(assistente: string): Pendencia | null {
  const a = assistente.trim();
  if (a.startsWith(Q_VALOR)) return { id: "valor" };
  const pz = a.match(RE_PRAZO_Q);
  if (pz) return { id: "prazo", valor: valorDoAssistente(pz[1]) ?? 0, produto: pz[2] ?? null };
  if (a.startsWith(Q_VENDER)) return { id: "vender", tickers: [...a.matchAll(/^\d\. ([A-Z]{4}\d{1,2})\b/gm)].map((m) => m[1]) };
  if (a.startsWith(Q_COMPRAR)) return { id: "comprar" };
  if (a.includes(Q_OBJETIVO)) {
    const c = a.match(/^\*\*(.+?) ou (.+?)\?\*\*/);
    return { id: "objetivo", comparando: c ? [c[1], c[2]] : null };
  }
  if (a.startsWith(Q_RENDA)) return { id: "renda" };
  if (a.startsWith(Q_AVALIAR)) return { id: "avaliar" };
  const an = a.match(Q_ANOS);
  if (an) return { id: "anos", alvo: valorDoAssistente(an[1]) ?? 0 };
  for (const k of Object.keys(RE_OFERTA) as (keyof typeof RE_OFERTA)[]) {
    const m = a.match(RE_OFERTA[k]);
    if (m) return { id: "oferta", oferta: k, args: m.slice(1) };
  }
  return null;
}

/** Conta do CDB 100% do CDI, escrita na forma que as regras de rendimento já entendem. */
function pedidoRendimento(valor: number, prazo: string, produto?: string | null): string {
  const p = produto ?? "cdb";
  const taxa = /^(?:cdb|lci|lca|rdb)$/.test(p) ? " a 100% do cdi" : "";
  return `quanto rendem ${valor} no ${p}${taxa} em ${prazo}`;
}

const reescreve = (texto: string): Passo => ({ tipo: "reescreve", texto });
const responde = (texto: string, rota: string): Passo => ({ tipo: "responde", texto, rota });

async function resolver(p: Pendencia, t: string, msgs: LocalMessage[], deps: ConversaDeps): Promise<Passo | null> {
  const curta = limparCurta(t);
  const semPreferencia = SEM_PREFERENCIA.test(t);

  if (CANCELA.test(curta) || (p.id !== "oferta" && NAO.test(curta))) return responde(CANCELADO, "conversa:cancelado");

  switch (p.id) {
    case "valor": {
      const v = valorEm(t);
      const i = v !== null && !/^(?:a |o |opcao |numero )?\d$/.test(curta) ? null : escolha(t, opcoesValor);
      const valor = i !== null && i < VALORES.length ? VALORES[i] : semPreferencia ? VALORES[1] : v;
      if (/^\d$/.test(curta) && i === null) return responde(perguntaValor(), "conversa:valor");
      if (i === VALORES.length) return responde("Sem problema: digite o valor que você tem em mente, por exemplo \"2 mil\" ou \"R$ 750\".", "conversa:valor");
      if (!valor) return null;
      const prazo = prazoEm(t);
      return prazo ? reescreve(pedidoRendimento(valor, prazo)) : responde(perguntaPrazo(valor), "conversa:prazo");
    }
    case "prazo": {
      if (!p.valor) return null;
      const i = escolha(t, PRAZOS.map((x) => ({ rotulo: x.rotulo, chave: x.chave })));
      const prazo = i !== null ? PRAZOS[i].texto : semPreferencia ? "1 ano" : prazoEm(t);
      if (prazo) return reescreve(pedidoRendimento(p.valor, prazo, p.produto));
      const novo = valorEm(t);
      return novo && novo !== p.valor ? responde(perguntaPrazo(novo, p.produto), "conversa:prazo") : null;
    }
    case "vender": {
      const i = escolha(t, [...p.tickers.map((x) => ({ rotulo: x, chave: new RegExp(`\\b${x.toLowerCase()}\\b`) })), { rotulo: "outro" }]);
      if (i !== null && i < p.tickers.length) return reescreve(`quero vender ${p.tickers[i]}`);
      const tick = t.toUpperCase().match(/\b([A-Z]{4}\d{1,2})\b/);
      if (tick) return reescreve(`quero vender ${tick[1]}`);
      return i !== null ? responde("Me diga o código do ativo, por exemplo PETR4 ou HGLG11.", "conversa:vender") : null;
    }
    case "comprar": {
      const i = semPreferencia ? 3 : escolha(t, opcoesComprar);
      if (i === 0) return reescreve("fundos imobiliarios");
      if (i === 1) return responde("Eu não indico ações isoladas, mas posso mostrar quanto de bolsa cabe na sua carteira pelo seu perfil.\n\nQuer ver no rebalanceamento quanto ajustar?", "conversa:acoes");
      if (i === 2) return responde(perguntaObjetivo(["CDB", "Tesouro"]), "conversa:objetivo");
      if (i === 3) return reescreve("onde investir este mes");
      return null;
    }
    case "objetivo": {
      const i = semPreferencia ? 0 : escolha(t, opcoesObjetivo);
      if (i === 0) return reescreve("onde guardo minha reserva de emergencia");
      if (i === 1)
        return responde(
          "Para até 2 anos, priorize segurança e previsibilidade: **CDB, LCI ou LCA com vencimento perto do prazo**, ou **Tesouro Selic**. Evite bolsa, porque uma queda pode pegar você justamente na hora de usar o dinheiro.\n\n" +
            OFERTA.estimarSemValor,
          "conversa:curto-prazo",
        );
      if (i === 2)
        return responde(
          "Para 5 anos ou mais, o ponto é ganhar da inflação: **Tesouro IPCA+** e **CDB/LCA atrelados ao IPCA** protegem o poder de compra, e uma parte em **ações e FIIs** (conforme o seu perfil) pode crescer mais, aceitando oscilação no caminho.\n\n" +
            OFERTA.rebalancear,
          "conversa:longo-prazo",
        );
      if (i === 3) return reescreve("diferenca entre cdb e tesouro selic");
      return null;
    }
    case "renda": {
      const i = semPreferencia ? 0 : escolha(t, opcoesRenda);
      if (i === 0) return reescreve("quanto recebo de renda passiva");
      if (i === 1) return reescreve("quanto falta para minha meta");
      if (i === 2) return reescreve("onde investir este mes");
      if (i === 3) return reescreve("como viver de renda");
      return null;
    }
    case "avaliar": {
      const i = semPreferencia ? 1 : escolha(t, opcoesAvaliar);
      if (i === 0) return reescreve("quanto recebo de renda passiva");
      if (i === 1) return reescreve("visao da carteira");
      if (i === 2) return reescreve("to com dinheiro parado");
      return null;
    }
    case "anos": {
      if (!p.alvo) return null;
      const i = semPreferencia ? 1 : escolha(t, opcoesAnos);
      const anos = i !== null && i < 3 ? [10, 20, 30][i] : Number(t.match(/\b(\d{1,2})\s*anos?\b/)?.[1] ?? curta.match(/^\d{1,2}$/)?.[0] ?? NaN);
      if (i === 3 && !/\d/.test(t)) return responde("Diga o prazo em anos, por exemplo \"15 anos\".", "conversa:anos");
      return Number.isFinite(anos) && anos >= 1 && anos <= 60 ? responde(aporteParaMeta(p.alvo, anos), "conversa:aporte") : null;
    }
    case "oferta": {
      if (NAO.test(curta)) return responde("Tudo bem. Se mudar de ideia, é só pedir.", "conversa:recusa");
      const aceita = SIM.test(curta);
      switch (p.oferta) {
        case "comparar": {
          if (!aceita) return null;
          const cdi = await deps.cdi();
          const base = yieldHistory(msgs.slice(0, -1).filter((m) => m.role === "user").map((m) => m.content), cdi);
          return base ? responde(compararProdutos(base, cdi), "conversa:comparar") : null;
        }
        case "estimarParado": {
          if (!aceita) return null;
          const v = valorDoAssistente(p.args[0]);
          return v ? reescreve(pedidoRendimento(v, "30 dias")) : null;
        }
        case "estimarSemValor": {
          const v = valorEm(t);
          if (v) return responde(perguntaPrazo(v), "conversa:prazo");
          return aceita ? responde(perguntaValor(), "conversa:valor") : null;
        }
        case "aportar": {
          if (!aceita) return null;
          const alvo = valorDoAssistente(p.args[0]);
          return alvo ? responde(perguntaAnos(alvo), "conversa:anos") : null;
        }
        case "rebalancear":
          return aceita ? reescreve("rebalancear a carteira") : null;
        case "diferenca":
          return aceita ? reescreve(`diferenca entre ${limparFala(p.args[0])} e ${limparFala(p.args[1])}`) : null;
        case "capitalMeta":
          return aceita ? reescreve("minha meta de renda") : null;
        case "fontesRenda":
          return aceita ? reescreve("quanto recebo de renda passiva, em detalhe, de cada fonte") : null;
      }
    }
  }
}

/* ───────────── detectar uma dúvida nova e perguntar de volta ───────────── */

const INVESTIR_VERBO = /\b(?:investir|aplicar|colocar|deixar|guardar|botar|depositar|rende|rendem|renderia|render|rendendo|ganha|ganhar|ganharia)\b/;
const NAO_E_CONTA = /\b(?:onde|o que|qual|quais|meta|carteira|perfil|aporte|reserva|renda passiva|minha|meus|meu|minhas|aposentar|divida|cartao|financiamento|parcela)\b/;

const REGRAS_AMBIGUAS: { re: RegExp; fazer: (t: string, deps: ConversaDeps) => Promise<Passo | null> | Passo | null }[] = [
  {
    // "quero investir", "vc pode me ajudar a investir": falta valor e prazo.
    re: /^(?:oi |ola )?(?:(?:eu )?(?:quero|queria|gostaria de|vou|vamos|bora|preciso|posso|da para|tenho vontade de)\s+(?:comecar a )?)?(?:investir|aplicar)(?: (?:meu |um |uma |o )?(?:dinheiro|grana))?(?: agora| hoje)?\??$|\b(?:ajud\w+|ensin\w+)\b.{0,20}\b(?:investir|aplicar)\b/,
    fazer: (t) => (valorEm(t) ? null : /^(?:oi |ola )?(?:investir|aplicar)\??$/.test(t) ? responde(perguntaObjetivo(), "conversa:objetivo") : responde(perguntaValor(), "conversa:valor")),
  },
  {
    // "como começar a investir", "quero guardar dinheiro": o caminho depende do objetivo.
    re: /^(?:(?:como|por onde) (?:eu )?(?:comeco|comecar|inicio|iniciar)(?: a)? (?:investir|guardar|juntar)|(?:eu )?(?:quero|queria|gostaria de|preciso|vou)\s+(?:comecar a )?(?:guardar|poupar|juntar)(?: (?:um )?(?:dinheiro|grana))?|como (?:eu )?(?:guardo|junto|poupo) (?:dinheiro|grana)|primeiros passos(?: (?:para|pra) investir)?)\??$/,
    fazer: () => responde(perguntaObjetivo(), "conversa:objetivo"),
  },
  {
    re: /^(?:(?:eu )?(?:quero|queria|vou|preciso|posso|gostaria de)\s+)?(?:vender|desfazer)(?: algo| alguma coisa| um ativo| uma acao| um fii| meus ativos)?\??$/,
    fazer: async (_t, deps) => {
      const ctx = deps.ctx ? await deps.ctx() : null;
      const top = [...(ctx?.holdings ?? [])].sort((a, b) => b.value - a.value).slice(0, 4);
      if (!top.length) {
        return responde("Você ainda não tem ações, FIIs ou ETFs cadastrados no Muvo, então não há o que vender por aqui. Eu também não executo ordens: elas saem na sua corretora.", "conversa:vender-vazio");
      }
      return responde(
        pergunta(Q_VENDER, [
          ...top.map((h) => ({ rotulo: `${h.ticker} · ${h.kind} · ${rs(h.value)}`, chave: new RegExp(`\\b${h.ticker.toLowerCase()}\\b`) })),
          { rotulo: "Outro (me diga o código, ex.: PETR4)" },
        ]),
        "conversa:vender",
      );
    },
  },
  {
    re: /^(?:(?:eu )?(?:quero|queria|vou|preciso|posso|gostaria de)\s+)?(?:comprar|adquirir)(?: algo| alguma coisa| um ativo| uma acao| um papel)?\??$/,
    fazer: () => responde(pergunta(Q_COMPRAR, opcoesComprar), "conversa:comprar"),
  },
  {
    // "CDB ou Tesouro?": comparar produtos sem objetivo dá resposta vazia.
    re: /^(?:qual (?:e )?(?:o )?melhor[: ,]*|vale mais a pena[: ,]*)?(cdb|lci|lca|tesouro(?: direto)?|poupanca)(?: ou | x | vs | versus )(cdb|lci|lca|tesouro(?: direto)?|poupanca)\??$/,
    fazer: (t) => {
      const m = t.match(/(cdb|lci|lca|tesouro(?: direto)?|poupanca)(?: ou | x | vs | versus )(cdb|lci|lca|tesouro(?: direto)?|poupanca)/);
      if (!m || /poupanca/.test(t)) return null;
      const nome = (x: string) => (x === "cdb" || x === "lci" || x === "lca" ? x.toUpperCase() : x.startsWith("tesouro") ? "Tesouro" : x);
      return responde(perguntaObjetivo([nome(m[1]), nome(m[2])]), "conversa:objetivo");
    },
  },
  {
    re: /^(?:minha |a |de onde |qual )?(?:renda|rendas)\??$/,
    fazer: () => responde(pergunta(Q_RENDA, opcoesRenda), "conversa:renda"),
  },
  {
    re: /\b(?:meu dinheiro|minha carteira|meus investimentos|minha grana|minhas aplicacoes)\b.{0,25}\b(?:rendendo|rende)\b.{0,12}\b(?:bem|mal|pouco|direito|o suficiente)\b|\b(?:ta|esta) rendendo (?:bem|mal|pouco)\b/,
    fazer: () => responde(pergunta(Q_AVALIAR, opcoesAvaliar), "conversa:avaliar"),
  },
];

/** Pedido de investir/render com valor (e talvez prazo): calcula, ou pergunta só o prazo que falta. */
function investirComValor(t: string): Passo | null {
  if (!INVESTIR_VERBO.test(t) || NAO_E_CONTA.test(t) || /\bdinheiro parado|parado\b/.test(t)) return null;
  if (/\b(?:fiis?|acoes?|bolsa|ticker)\b|\b[a-z]{4}\d{1,2}\b/.test(t)) return null;
  const valor = valorEm(t);
  if (!valor || valor < 1) return null;
  if (/%|\bcdi\b|\bselic\b|\bipca\b/.test(t)) return null;
  const prazo = prazoEm(t);
  const produto = t.match(PRODUTO)?.[1] ?? null;
  const prod = produto ? (produto.startsWith("tesouro") ? "tesouro" : produto) : null;
  if (prazo) return reescreve(pedidoRendimento(valor, prazo, prod));
  const nomeProduto = prod === "tesouro" ? "Tesouro Selic" : prod === "poupanca" ? "poupança" : prod ? prod.toUpperCase() : null;
  return responde(perguntaPrazo(valor, nomeProduto), "conversa:prazo");
}

/** "Quanto rende?" sem valor nenhum. */
const RENDE_SEM_VALOR = /^(?:quanto (?:rende|rendem|renderia)(?: isso| ai| um investimento| um cdb| o cdb| o tesouro)?|rende quanto|quanto eu ganho(?: investindo)?)\??$/;

/* ───────────── follow-ups de outros assuntos ───────────── */

const SO_VALOR = new RegExp(String.raw`^(?:e |mas |entao )?(?:se (?:for|fosse|eu (?:ganhasse|precisasse|gastasse))|com|de|para|so)?\s*(${NUMBER_RE})(?![\d.,])(?:\s*(?:reais|por mes|ao mes|mensais))?\??$`);

function acompanhaViverDeRenda(t: string, msgs: LocalMessage[]): Passo | null {
  const m = limparCurta(t).match(SO_VALOR);
  if (!m) return null;
  const valor = parseNumber(m[1]);
  if (!valor || valor < 100) return null;
  const anterior = [...msgs.slice(0, -1)].reverse().find((x) => x.role === "user")?.content;
  if (!anterior || !/\b(?:viver de renda|independencia financeira|liberdade financeira|me aposentar|parar de trabalhar)\b/.test(limparFala(anterior))) return null;
  return reescreve(`quero viver de renda com ${valor} por mes`);
}

/* ───────────── ponto de entrada ───────────── */

/**
 * Decide o que fazer com a última mensagem: responder já (pergunta de volta, cálculo curto), reescrevê-la
 * como um pedido completo para as regras existentes, ou seguir com o texto limpo (gírias e erros corrigidos).
 */
export async function passo(msgs: LocalMessage[], deps: ConversaDeps): Promise<Passo> {
  const raw = msgs[msgs.length - 1].content;
  const t = limparFala(raw);
  const anterior = msgs.length >= 2 && msgs[msgs.length - 2].role === "assistant" ? msgs[msgs.length - 2].content : null;

  const pend = anterior ? pendenciaDe(anterior) : null;
  if (pend) {
    const r = await resolver(pend, t, msgs, deps);
    if (r) return r;
  }

  for (const regra of REGRAS_AMBIGUAS) {
    if (regra.re.test(t)) {
      const r = await regra.fazer(t, deps);
      if (r) return r;
    }
  }

  if (RENDE_SEM_VALOR.test(t)) return responde(perguntaValor(), "conversa:valor");
  const inv = investirComValor(t);
  if (inv) return inv;

  const viver = acompanhaViverDeRenda(t, msgs);
  if (viver) return viver;

  return { tipo: "segue", texto: t };
}

/**
 * Versão das mensagens do usuário com cada resposta curta já resolvida ("1" vira a conta completa),
 * para a memória de rendimento enxergar a aplicação mesmo quando ela foi montada em várias falas.
 */
export async function mensagensEfetivas(msgs: LocalMessage[], deps: ConversaDeps): Promise<LocalMessage[]> {
  const out: LocalMessage[] = [];
  for (let i = 0; i < msgs.length; i++) {
    const m = msgs[i];
    if (m.role !== "user") {
      out.push(m);
      continue;
    }
    const base = [...msgs.slice(0, i + 1)];
    base[base.length - 1] = m;
    const efetivo = i === msgs.length - 1 ? m : { ...m, content: await efetiva(base, deps) };
    out.push(efetivo);
  }
  return out;
}

async function efetiva(msgs: LocalMessage[], deps: ConversaDeps): Promise<string> {
  const p = await passo(msgs, { cdi: deps.cdi });
  return p.tipo === "responde" ? msgs[msgs.length - 1].content : p.texto;
}

/** Usado pelos testes: o texto "efetivo" de uma conta de rendimento. */
export function contaDe(texto: string, cdi: number, prev?: DayYield | null) {
  return dayYieldReply(texto, cdi, prev ?? null);
}
