/**
 * Respostas do assistente Muvo sem modelo de linguagem: usa só os números
 * da carteira e atalhos conhecidos. Mantém o bot útil sem custo de API.
 */

import { reservaAdviceText, type BotAction } from "@/lib/plan-view";
import { ALTERACAO_VERBO } from "@/lib/bot-intent";
import { NUMBER_RE, parseNumber } from "@/lib/genie/calc";

export type LocalHolding = { ticker: string; kind: string; value: number };
export type LocalSource = { nome: string; tipo: string; capital: number; rendaMensal: number };
export type LocalAlert = { id: string; titulo: string; nivel: string };

export type LocalPortfolio = {
  grandTotal: number;
  totalRendaMensal: number;
  incomeGoal: number;
  holdings: LocalHolding[];
  sources: LocalSource[];
  alerts: LocalAlert[];
  /** Resultado em bolsa (valor atual − investido), quando conhecido. */
  bolsaResultado?: number | null;
  /** Só menciona caixinha Emergência se o usuário já tiver criado uma. */
  hasEmergenciaCaixinha?: boolean;
};

/** Próxima ação que o assistente oferece depois da resposta, sempre como pergunta (só o servidor a escreve). */
export type LocalOferta =
  | { tipo: "estimarParado"; valor: number | null }
  | { tipo: "rebalancear" }
  | { tipo: "diferenca"; a: string; b: string }
  | { tipo: "fontesRenda" };

export type LocalHit =
  | { kind: "intent"; intent: "visao" | "rebal" | "meta" | "avisos" | "fiis" | "whatsapp" | "perfil" | "pdf" }
  | {
      kind: "text";
      text: string;
      followups?: Array<"visao" | "rebal" | "meta" | "avisos" | "fiis">;
      actions?: BotAction[];
      /** Versão curta para responder direto primeiro; o `text` completo vem quando a pessoa pede o detalhe. */
      resumo?: string;
      oferta?: LocalOferta;
    };

function norm(raw: string): string {
  return raw.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").trim();
}

const brl = (n: number) =>
  n.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });

/** Detecta pedidos de números da carteira e devolve texto pronto ou um atalho de tela. */
export function matchLocalPortfolio(question: string, ctx: LocalPortfolio): LocalHit | null {
  const t = norm(question);
  const bolsa = ctx.holdings.filter((h) => /^(Ação|FII|ETF)$/i.test(h.kind));
  const totalBolsa = bolsa.reduce((s, h) => s + h.value, 0);
  const fiis = ctx.holdings.filter((h) => /FII/i.test(h.kind));
  const acoes = ctx.holdings.filter((h) => /Ação|Acao/i.test(h.kind));
  const turbo = ctx.sources.find((s) => /turbo/i.test(s.nome) || /turbo/i.test(s.tipo));
  const saldo = ctx.sources.find((s) => /saldo/i.test(s.nome) || /saldo/i.test(s.tipo));
  const rendaFixa = ctx.sources.filter((s) => /renda fixa|prefixad|cdb|tesouro|lci|lca|pos.?fix/i.test(`${s.nome} ${s.tipo}`));

  const alteracao = matchPedidoAlteracao(t);
  if (alteracao) return alteracao;

  if (/^(?:oi |ola )?(?:como (?:esta|ta|anda|vai) (?:a |o |as |os )?(?:minha |meu |minhas |meus )?(?:carteira|investimentos?)|(?:me )?(?:mostra|mostre|abre|abrir|ver|veja) (?:a |o )?(?:minha |meu )?(?:carteira|investimentos?))(?: (?:hoje|agora|no momento))?\??$/.test(t)) {
    return { kind: "intent", intent: "visao" };
  }

  if (/bolsa (esta|ta) negativ|por ?que .*bolsa|resultado (em )?bolsa|prejuizo (na |em )?bolsa/.test(t)) {
    if (typeof ctx.bolsaResultado === "number") {
      const sinal = ctx.bolsaResultado < 0 ? "negativo" : ctx.bolsaResultado > 0 ? "positivo" : "zerado";
      const text =
        `O resultado em bolsa está **${sinal}: ${brl(ctx.bolsaResultado)}**` +
        (totalBolsa > 0 ? ` sobre ${brl(totalBolsa)} em posições.` : ".") +
        " Queda no preço não realiza prejuízo enquanto você não vende. Vale olhar o plano de rebalanceamento antes de decidir.";
      return { kind: "text", text, followups: ["rebal", "avisos", "visao"], oferta: { tipo: "rebalancear" } };
    }
    return { kind: "intent", intent: "visao" };
  }

  if (/quanto (eu )?(tenho|esta) (na |em )?bolsa|minha bolsa|posicoes? (em )?bolsa/.test(t)) {
    if (!bolsa.length) {
      return { kind: "text", text: "Você ainda não tem posições em bolsa cadastradas.", followups: ["rebal", "fiis"] };
    }
    const linhas = [...bolsa]
      .sort((a, b) => b.value - a.value)
      .map((h) => `- **${h.ticker}** (${h.kind}): ${brl(h.value)}`);
    return {
      kind: "text",
      text: `Na bolsa você tem **${brl(totalBolsa)}** em ${bolsa.length} ${bolsa.length === 1 ? "posição" : "posições"}.\n\n${linhas.join("\n")}`,
      followups: ["avisos", "rebal"],
    };
  }

  if (/quanto (eu )?(tenho|esta) (na |em )?turbo|minha turbo|teto da turbo|turbo passou/.test(t)) {
    if (turbo) {
      return {
        kind: "text",
        text: `Na TURBO você tem **${brl(turbo.capital)}**, com renda estimada de ${brl(turbo.rendaMensal)}/mês.` +
          (ctx.alerts.some((a) => /turbo|teto/i.test(a.titulo))
            ? " Há um aviso de teto: o que passa do limite rende menos — veja em Avisos."
            : /teto/.test(t)
              ? " O teto é o valor, cadastrado na própria caixinha, até onde ela paga a taxa cheia; o que passa disso rende menos. Nenhum aviso de teto agora."
              : ""),
        followups: ["avisos", "rebal"],
      };
    }
    return { kind: "intent", intent: "visao" };
  }

  if (/renda fixa.*(variavel|bolsa)|(variavel|bolsa).*renda fixa|composicao|divisao da (minha )?carteira|como (esta|ta) (a )?(minha )?(divisao|distribuicao|alocacao)|quanto (em|de) cada|concentrad|diversificad|diversifica\w*|desbalancead|(muito|pouco) (em |de )?(renda fixa|bolsa|acoes|fiis?)/.test(t) && ctx.grandTotal > 0) {
    const rf = ctx.sources.filter((s) => /renda fixa|prefixad|cdb|tesouro|lci|lca|pos.?fix|turbo|emergencia/i.test(`${s.nome} ${s.tipo}`)).reduce((s, x) => s + x.capital, 0);
    const outros = Math.max(0, ctx.grandTotal - rf - totalBolsa);
    const pct = (v: number) => `${((v / ctx.grandTotal) * 100).toLocaleString("pt-BR", { maximumFractionDigits: 1 })}%`;
    return {
      kind: "text",
      text:
        `Sua carteira de **${brl(ctx.grandTotal)}** está assim:\n\n` +
        `- **Renda fixa e caixinhas** (Tesouro, CDB, Turbo): ${brl(rf)} (${pct(rf)})\n` +
        `- **Bolsa** (ações, FIIs, ETFs): ${brl(totalBolsa)} (${pct(totalBolsa)})\n` +
        (outros > 0 ? `- **Outros e saldo em conta**: ${brl(outros)} (${pct(outros)})\n` : "") +
        `${concentracao(t, rf, totalBolsa, outros, ctx.grandTotal)}\nPara saber se está na proporção certa para o seu perfil, veja o rebalanceamento.`,
      followups: ["rebal", "visao"],
      oferta: { tipo: "rebalancear" },
    };
  }

  if (/quanto (eu )?(tenho|esta) em (renda )?fixa|minha renda fixa|prefixad/.test(t)) {
    if (rendaFixa.length) {
      const total = rendaFixa.reduce((s, x) => s + x.capital, 0);
      const linhas = rendaFixa.map((s) => `- **${s.nome}**: ${brl(s.capital)}`);
      return {
        kind: "text",
        text: `Em renda fixa você tem cerca de **${brl(total)}**.\n\n${linhas.join("\n")}`,
        followups: ["rebal", "visao"],
      };
    }
    return { kind: "intent", intent: "visao" };
  }

  if (/quanto (eu )?(tenho|esta) (em )?fiis?|meus fiis|quais (sao )?os meus fiis/.test(t)) {
    if (!fiis.length) {
      return { kind: "text", text: "Você ainda não tem fundos imobiliários na carteira.", followups: ["fiis", "rebal"] };
    }
    const total = fiis.reduce((s, h) => s + h.value, 0);
    const linhas = fiis.map((h) => `- **${h.ticker}**: ${brl(h.value)}`);
    return {
      kind: "text",
      text: `Em FIIs você tem **${brl(total)}**.\n\n${linhas.join("\n")}`,
      followups: ["fiis", "visao"],
    };
  }

  if (/quanto (eu )?(tenho|esta) (em )?acoes|minhas acoes/.test(t)) {
    if (!acoes.length) {
      return { kind: "text", text: "Você ainda não tem ações cadastradas.", followups: ["rebal", "visao"] };
    }
    const total = acoes.reduce((s, h) => s + h.value, 0);
    const linhas = acoes.map((h) => `- **${h.ticker}**: ${brl(h.value)}`);
    return {
      kind: "text",
      text: `Em ações você tem **${brl(total)}**.\n\n${linhas.join("\n")}`,
      followups: ["avisos", "rebal"],
    };
  }

  const parado = matchDinheiroParado(t, question, Boolean(ctx.hasEmergenciaCaixinha), saldo?.capital);
  if (parado) return parado;

  if (/saldo em conta|dinheiro parado|quanto (tem|ha|tenho) (na )?conta\b/.test(t)) {
    const text = saldo
      ? `Você tem **${brl(saldo.capital)}** em saldo em conta. Esse valor não rende: o plano sugere aplicar pelo rebalanceamento.`
      : `Patrimônio total **${brl(ctx.grandTotal)}**. Para ver o saldo em conta e onde aportar, abra a visão da carteira.`;
    return { kind: "text", text, followups: ["rebal", "visao"] };
  }

  if (/renda (passiva|mensal)|quanto (eu )?recebo|proventos?|dividendos?/.test(t) && !/falta|meta/.test(t)) {
    const linhas = ctx.sources
      .filter((s) => s.rendaMensal > 0)
      .map((s) => `- **${s.nome}** (${s.tipo}): +${brl(s.rendaMensal)}/mês`);
    const text = linhas.length
      ? `Renda passiva estimada: **${brl(ctx.totalRendaMensal)}** por mês.\n\n${linhas.join("\n")}`
      : "Ainda não identifiquei fontes de renda passiva na carteira.";
    const maior = [...ctx.sources].filter((x) => x.rendaMensal > 0).sort((a, b) => b.rendaMensal - a.rendaMensal)[0];
    const resumo =
      linhas.length > 1
        ? `Você recebe cerca de **${brl(ctx.totalRendaMensal)} por mês** de renda passiva${maior ? `; a maior fonte é **${maior.nome}** (${brl(maior.rendaMensal)})` : ""}.`
        : undefined;
    return { kind: "text", text, followups: ["meta", "visao"], resumo, oferta: resumo ? { tipo: "fontesRenda" } : undefined };
  }

  if (/patrimon|total (da|da minha)? carteira|meu total|quanto esta (a|a minha) carteira|^quanto (eu )?tenho( no total| ao todo| investido| investido no total)?\??$/.test(t)) {
    const text =
      `Seu patrimônio está em **${brl(ctx.grandTotal)}**.` +
      (totalBolsa > 0 ? ` Na bolsa: ${brl(totalBolsa)} em ${bolsa.length} ${bolsa.length === 1 ? "posição" : "posições"}.` : "") +
      (ctx.totalRendaMensal > 0 ? ` Renda passiva estimada: **${brl(ctx.totalRendaMensal)}** por mês.` : "");
    return { kind: "text", text, followups: ["visao", "rebal"] };
  }

  const tick = t.toUpperCase().match(/\b([A-Z]{4}\d{1,2})\b/);
  if (/\b(?:vend[aeo]r?|vendi|vendendo|compr[aeo]r?|comprei|comprando)\b/.test(t) && tick) {
    const venda = /vend/.test(t);
    const dono = ctx.holdings.find((x) => x.ticker.toUpperCase() === tick[1]);
    const conselho = /\b(?:devo|deveria|vale|sera|compensa|melhor|posso)\b/.test(t);
    if (venda && dono && !conselho) {
      return {
        kind: "text",
        text:
          `Eu não executo a venda de **${dono.ticker}** por você e não indico vender um papel isolado: vender só para "estancar" uma queda costuma realizar o prejuízo. ` +
          `Se você já decidiu, toque em **Vender ${dono.ticker}** abaixo: abre a tela de venda, onde você revisa e confirma o registro (a ordem em si sai na sua corretora). Nada é vendido sem a sua confirmação.`,
        followups: ["avisos", "rebal"],
        actions: [{ kind: "vender", ticker: dono.ticker }],
      };
    }
    return {
      kind: "text",
      text: venda
        ? dono
          ? "Eu não indico compra ou venda de um papel isolado. Olhe o aviso de preço (se houver), o seu perfil e o rebalanceamento: vender só para 'estancar' uma queda costuma realizar o prejuízo."
          : `Você não tem **${tick[1]}** na carteira do Muvo, então não há o que vender por aqui. Eu também não executo ordens: elas saem na sua corretora.`
        : "Eu não indico compra ou venda de um papel isolado, e não faço a ordem por você: ela sai na sua corretora. Veja no rebalanceamento se a sua carteira tem espaço para essa classe de ativo antes de decidir.",
      followups: ["avisos", "rebal"],
    };
  }

  // Ticker específico na carteira
  if (tick) {
    const h = ctx.holdings.find((x) => x.ticker.toUpperCase() === tick[1]);
    if (h) {
      return {
        kind: "text",
        text: `Você tem **${h.ticker}** (${h.kind}) avaliado em **${brl(h.value)}** na carteira.`,
        followups: ["avisos", "rebal"],
      };
    }
  }

  if (/o que fazer (agora|com (o )?saldo)|proxima acao|por onde comeco|nao sei o que fazer/.test(t)) {
    if (ctx.alerts.length) return { kind: "intent", intent: "avisos" };
    return { kind: "intent", intent: "rebal" };
  }

  if (/reserva|emergencia/.test(t) && /\b(?:onde|como|quanto|guardar|guardo|coloco|colocar|invisto|investir|comecar|comeco|montar|formar)\b/.test(t) && !/^(?:o que|oque)\b|\bpoupanca\b|\bcdb\b|\bselic\b/.test(t)) {
    return {
      kind: "text",
      text:
        "A **reserva de emergência** cobre cerca de **6 meses dos seus gastos** e precisa de liquidez, porque você pode precisar dela de uma hora para outra.\n\n" +
        `${reservaAdviceText(Boolean(ctx.hasEmergenciaCaixinha))}\n\n` +
        "Monte aos poucos: separe um valor fixo todo mês assim que o salário cair, antes de gastar. Só depois de completar a reserva vale aumentar o risco com bolsa ou FIIs.",
      followups: ["visao", "rebal"],
      oferta: { tipo: "diferenca", a: "Tesouro Selic", b: "CDB" },
    };
  }

  if (/^(reserva|emergencia|reserva de emergencia|reserva emergencia|caixinha de emergencia|caixinha emergencia)$/.test(t)) {
    return {
      kind: "text",
      text:
        "A **reserva de emergência** guarda dinheiro para imprevistos: o ideal é cerca de **6 meses dos seus gastos**, sempre com liquidez.\n\n" +
        `${reservaAdviceText(Boolean(ctx.hasEmergenciaCaixinha))}\n\n` +
        "Quer comparar? Pergunte, por exemplo: *Tesouro Selic ou CDB para a reserva?*",
      followups: ["visao", "rebal"],
    };
  }

  // Reserva: Tesouro Selic vs CDB diário (e “não use poupança”) — resposta pronta, sem IA.
  const reservaChoice = matchReservaProductChoice(t, Boolean(ctx.hasEmergenciaCaixinha));
  if (reservaChoice) return reservaChoice;

  return null;
}

function emeRegisterHint(hasEme: boolean): string {
  return hasEme
    ? " Como você já tem caixinha **Emergência**, atualize o saldo nela depois de aplicar."
    : "";
}

/** Escolha objetiva para a reserva de emergência: Selic, CDB diário ou poupança. */
export function matchReservaProductChoice(
  normalizedQuestion: string,
  hasEmergenciaCaixinha = false,
): LocalHit | null {
  const t = normalizedQuestion;
  const mentionsSelic = /tesouro selic|\bselic\b/.test(t);
  const mentionsCdb = /\bcdb\b/.test(t);
  const mentionsPoupanca = /poupanca|caderneta/.test(t);
  const mentionsReserva = /reserv|emergenc/.test(t);
  const productCount = [mentionsSelic, mentionsCdb, mentionsPoupanca].filter(Boolean).length;
  const asksChoice =
    /o que (eu )?(uso|utilizo|escolho|pego)|melhor|\bou\b|\bvs\b|versus|em vez|no lugar|compensa/.test(t) ||
    /liquidez diari/.test(t) ||
    mentionsReserva;

  // "diferença entre CDB e LCI" ou "qual a Selic hoje" não são escolha de produto para a reserva.
  if (!mentionsReserva && (productCount < 2 || /\blc[ia]\b/.test(t))) return null;
  if (/\b(?:diferenca|difere|qual (?:e )?a (?:selic|taxa|rentabilidade))\b/.test(t) && !mentionsReserva) return null;
  if (!asksChoice) return null;
  if (!(mentionsSelic || mentionsCdb || mentionsPoupanca)) return null;
  // Evita engolir perguntas só de definição (“o que é CDB?”).
  if (/^o que e\b|^o que sao\b|^o que significa\b|^explica\b|^me explica\b/.test(t) && !/ou |melhor|qual /.test(t)) {
    return null;
  }

  const hint = emeRegisterHint(hasEmergenciaCaixinha);

  if (mentionsPoupanca && !(mentionsSelic || mentionsCdb)) {
    return {
      kind: "text",
      text:
        "**Não use poupança na reserva.** Ela só credita no aniversário do depósito e, com a Selic alta, rende menos que **Tesouro Selic** ou **CDB 100% do CDI com liquidez diária**, mesmo depois do Imposto de Renda.\n\n" +
        `Aplique no Selic ou no CDB diário.${hint}`,
      followups: ["rebal", "visao"],
    };
  }

  if (mentionsSelic && mentionsCdb) {
    return {
      kind: "text",
      text:
        "Para a **reserva de emergência**, os dois servem — desde que o CDB tenha **liquidez diária** (ou D+1) e pague cerca de **100% do CDI**.\n\n" +
        "- **Tesouro Selic:** mais seguro (Tesouro Nacional), resgate em dia útil. Escolha padrão do MUVO se o banco não tiver CDB diário bom.\n" +
        "- **CDB 100% CDI liquidez diária:** rendimento parecido; use se for o mais fácil de sacar no seu banco (até R$ 250 mil pelo Fundo Garantidor de Créditos).\n\n" +
        `**Não use poupança.**${hint}`,
      followups: ["rebal", "visao"],
    };
  }

  if (mentionsSelic) {
    return {
      kind: "text",
      text:
        `**Tesouro Selic** é a escolha padrão do MUVO para a reserva: acompanha a Selic, resgata rápido e é garantia do Tesouro. Alternativa equivalente: **CDB 100% do CDI com liquidez diária**. Evite poupança.${hint}`,
      followups: ["rebal", "visao"],
    };
  }

  if (mentionsCdb) {
    return {
      kind: "text",
      text:
        `Para a reserva, o CDB precisa ter **liquidez diária** (ou D+1) e preferencialmente **100% do CDI**. Se o seu banco não tiver isso, use **Tesouro Selic**. Poupança não é indicada.${hint}`,
      followups: ["rebal", "visao"],
    };
  }

  return null;
}

/** Primeiro valor em reais citado ("10 mil", "R$ 500", "2.000,50"), sem confundir com prazo ou porcentagem. */
function valorCitado(t: string): number | null {
  const re = new RegExp(String.raw`(${NUMBER_RE})(?!\s*(?:%|dias?|semanas?|mes(?:es)?|anos?|x\b|vezes))`, "g");
  for (const m of t.matchAll(re)) {
    const v = parseNumber(m[1]);
    if (v !== null && v > 0) return v;
  }
  return null;
}


/** Veredito curto de concentração quando a pergunta cita uma classe ("muito concentrada em renda fixa?"). */
function concentracao(t: string, rf: number, bolsa: number, outros: number, total: number): string {
  const pergunta = /concentrad|muito|pouco|diversific|desbalancead/.test(t);
  if (!pergunta || total <= 0) return "";
  const classes = [
    { nome: "renda fixa", valor: rf, citada: /renda fixa/.test(t) },
    { nome: "bolsa", valor: bolsa, citada: /bolsa|acoes|fiis?/.test(t) },
    { nome: "outros e saldo em conta", valor: outros, citada: false },
  ];
  const maior = [...classes].sort((a, b) => b.valor - a.valor)[0];
  const alvo = classes.find((c) => c.citada) ?? maior;
  const p = (alvo.valor / total) * 100;
  const fmt = `${p.toLocaleString("pt-BR", { maximumFractionDigits: 0 })}%`;
  const veredito =
    p >= 70 ? `**Sim, bem concentrada**: ${fmt} em ${alvo.nome}.`
    : p >= 50 ? `**Um pouco**: ${fmt} em ${alvo.nome}, a maior parte da carteira.`
    : `**Não**: ${fmt} em ${alvo.nome}, sem uma classe dominando.`;
  const nota = alvo.nome === "renda fixa" && p >= 50
    ? " Concentrar em renda fixa não é erro por si só (protege a reserva e reduz oscilação), mas limita o potencial de crescimento no longo prazo."
    : alvo.nome === "bolsa" && p >= 50
      ? " Muita bolsa aumenta a oscilação: confira se a sua reserva de emergência está completa antes de aumentar o risco."
      : "";
  return `\n${veredito}${nota}\n`;
}

/**
 * Pedido para o bot mexer em algo ("atualiza minha meta", "adiciona 500 na turbo"): ele só consulta e explica,
 * então diz isso de forma clara e aponta a tela certa, em vez de responder com outra coisa.
 */
export function matchPedidoAlteracao(t: string): LocalHit | null {
  if (!ALTERACAO_VERBO.test(t)) return null;
  const valor = valorCitado(t);
  const valorTexto = valor ? ` (${brl(valor)})` : "";

  if (/\bmeta\b/.test(t) && !/\b(?:de|do|da) (?:gasto|plano|planejamento)\b/.test(t)) {
    return {
      kind: "text",
      text:
        `Eu não altero a sua meta de renda por aqui: ela é sua e fica na tela **Investir**. Defina o novo valor${valorTexto} no campo da meta, no topo da tela, e eu recalculo na hora quanto falta e como fechar.`,
      followups: ["meta", "visao"],
    };
  }
  if (/\b(?:turbo|caixinha|saldo|reserva|emergencia|carteira|renda fixa|tesouro|cdb|lci|lca)\b/.test(t)) {
    return {
      kind: "text",
      text:
        `Eu não registro aportes, resgates nem movimento dinheiro: aqui só consulto e explico. Faça a aplicação ou o resgate no seu banco ou corretora${valorTexto} e depois atualize o saldo da caixinha na tela **Investir**, para os números do Muvo refletirem a realidade.`,
      followups: ["visao", "rebal"],
    };
  }
  if (/\b(?:acao|acoes|fiis?|etf|bdr|ticker|papel|papeis)\b|\b[a-z]{4}\d{1,2}\b/.test(t)) {
    return {
      kind: "text",
      text:
        "Eu não compro nem vendo ativos: a ordem sai na sua corretora. Eu ajudo a decidir quanto e onde aportar pelo seu perfil, no rebalanceamento.",
      followups: ["rebal", "visao"],
    };
  }
  if (/\b(?:gasto|gastos|item|itens|grupo|grupos|renda|salario|parcela|parcelamento)\b/.test(t)) {
    return {
      kind: "text",
      text:
        "Gastos, itens e rendas do mês são com o **Muvo Gênio**, na tela **Plano**: lá você diz, por exemplo, \"gastei 45 no mercado\" ou \"adiciona Netflix 55\" e ele lança com confirmação.",
      followups: ["visao"],
    };
  }
  return null;
}

/** "Tô com 10 mil parado na conta, o que eu faço?": dinheiro sem rendimento tem uma ordem de prioridades. */
export function matchDinheiroParado(t: string, original: string, hasEmergenciaCaixinha: boolean, saldoConta?: number): LocalHit | null {
  const parado =
    /\b(?:parad[oa]s?|sobrou|sobrando|sem render|sem rendimento|na conta corrente|dormindo)\b/.test(t) &&
    /\b(?:dinheiro|grana|mil|reais|valor|conta|sobra)\b|\d/.test(t);
  const consulta = /\b(?:quanto|qual|quais|saldo)\b|^(?:o que|oque) (?:e|sao)\b/.test(t);
  if (!parado || consulta) return null;
  const valor = valorCitado(original.toLowerCase());
  const parados = valor ?? (saldoConta && saldoConta > 0 ? saldoConta : null);
  const quanto = parados ? `Com ${brl(parados)} parados, a ordem é esta:` : "Dinheiro parado na conta não rende, e a inflação come o poder de compra dele. A ordem é esta:";
  const reserva = hasEmergenciaCaixinha
    ? "1. **Reserva de emergência primeiro** (cerca de 6 meses de gastos): complete a sua caixinha **Emergência** em **Tesouro Selic** ou **CDB 100% do CDI com liquidez diária**, nunca na poupança."
    : "1. **Reserva de emergência primeiro** (cerca de 6 meses de gastos) em **Tesouro Selic** ou **CDB 100% do CDI com liquidez diária**, nunca na poupança. Crie uma caixinha **Emergência** para acompanhar.";
  return {
    kind: "text",
    text:
      `${quanto}\n\n${reserva}\n2. **Dívida cara**, se houver (cartão rotativo, cheque especial): quitar rende mais que qualquer investimento.\n3. **O que passar disso** vai para onde o seu perfil manda: veja o rebalanceamento para saber quanto em renda fixa, FIIs e ações.\n\nNão dá para prometer retorno, mas essa ordem protege você antes de buscar rendimento.`,
    followups: ["rebal", "visao"],
    oferta: { tipo: "estimarParado", valor: parados },
  };
}
