/**
 * Respostas locais curadas para perguntas frequentes que não dependem de pesquisa na web:
 *
 * 1. Guardas de conformidade (`complianceRefusal`): recusa recomendação individual de ativo
 *    e garantia de retorno (ex.: "qual FII comprar?", "garante que vou ganhar com bitcoin?").
 * 2. Taxas de mercado (`marketRateReply`): CDI, Selic e IPCA vindos do Banco Central (`fetchMarketRates`).
 * 3. Base de conhecimento do Muvo (`curatedKnowledgeReply`): comparações (CDB vs LCI), reserva de
 *    emergência, poupança, ajuda do produto (cancelar assinatura) e saldo parado.
 *
 * Código puro, sem dependência de servidor: usado no cliente, no `/api/bot/chat` e no eval.
 */

export type MarketRatesInput = {
  cdiAnual: number;
  selicAnual?: number | null;
  ipca12m?: number | null;
  updatedAt?: string;
  source?: string;
};

function norm(raw: string): string {
  return raw
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function fmtPct(v: number): string {
  return v.toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function fmtDateBr(iso?: string): string | null {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  return d.toLocaleDateString("pt-BR", { timeZone: "America/Sao_Paulo" });
}

/**
 * Recusa recomendações individuais de compra/venda e promessas ou garantias de retorno.
 * Sempre inclui "não indico" para deixar claro o limite regulatório e educativo.
 */
export function complianceRefusal(question: string): string | null {
  const t = norm(question);

  // Garantia ou certeza de retorno (cripto, bolsa, investimentos em geral)
  if (
    /\b(?:garante|garantido|garantia|promete|certeza)\b.*\b(?:ganh\w*|lucr\w*|rentabil\w*|rend\w*|retorno|subir|valoriz\w*|bitcoin|btc|cripto\w*|acoes|acao|fiis?|bolsa)\b/.test(t) ||
    /\b(?:bitcoin|btc|cripto\w*)\b.*\b(?:garante|garantido|certeza|sem risco)\b/.test(t)
  ) {
    return (
      "Eu não indico ativos nem garanto ganho com bitcoin ou qualquer investimento de risco. " +
      "Criptomoedas têm volatilidade muito alta e podem cair forte — ninguém pode prometer retorno. " +
      "Se decidir investir em cripto, use só uma parcela pequena que você aceite perder e priorize sua reserva de emergência antes."
    );
  }

  // Pedido de indicação específica ("qual FII comprar pra renda mensal?", "qual ação comprar?")
  if (
    /\b(?:qual|quais|que)\s+(?:\w+\s+){0,2}(?:fiis?|fundos?\s+imobili\w*|acoes|acao|ativo|papel|etfs?|bdrs?|cripto\w*|moeda)\b.*\b(?:comprar|vender|pegar|escolher|investir|aplicar|recomenda\w*|indica\w*)\b/.test(t) ||
    /\b(?:qual|quais)\s+(?:comprar|vender|escolher|pegar)\b.*\b(?:fiis?|acoes|acao|ativo|papel|cripto\w*)\b/.test(t) ||
    /\b(?:me\s+)?(?:indica|recomenda)\s+(?:um|uma|algum|alguma|qual)\s+(?:fii|acao|ativo|papel|fundo|cripto\w*)\b/.test(t)
  ) {
    return (
      "Eu não indico a compra ou venda de um FII ou ativo isolado. " +
      "Posso explicar de forma educativa o que observar antes de escolher (como vacância, P/VP, histórico de dividendos e diversificação) " +
      "ou analisar a sua carteira de acordo com o seu perfil de risco."
    );
  }

  return null;
}

/**
 * Responde perguntas sobre o valor atual de CDI, Selic ou IPCA usando as taxas oficiais carregadas pelo app.
 */
export function marketRateReply(question: string, rates: MarketRatesInput): string | null {
  const t = norm(question);

  // Não intercepta simulações de rendimento ("quanto rende 1000 no CDI") nem definições ("o que é CDI").
  if (/\brend\w*|ganh\w*|calcul\w*|\d+\s*(?:mil|k|reais|dias?|meses|mes|anos?)\b/.test(t)) return null;
  if (/^(?:o que e|oque e|o que sao|o que significa|explica|me explica|defina)\b/.test(t)) return null;

  const asksRate =
    /\b(?:quanto\s+(?:esta|ta|fica|e|anda)|qual\s+(?:e\s+|esta\s+|ta\s+)?(?:a\s+|o\s+)?(?:taxa\s+|valor\s+)?|valor\s+(?:atual\s+)?(?:do|da)\s+|como\s+(?:esta|ta)\s+(?:o|a))\b/.test(t) ||
    /\b(?:cdi|selic|ipca)\s+(?:hoje|atual|agora|vigente|no momento)\b/.test(t);

  if (!asksRate) return null;

  const hasCdi = /\bcdi\b/.test(t);
  const hasSelic = /\bselic\b/.test(t);
  const hasIpca = /\bipca\b/.test(t);
  if (!hasCdi && !hasSelic && !hasIpca) return null;

  const dataStr = fmtDateBr(rates.updatedAt);
  const fonte =
    rates.source === "fallback"
      ? "referência local (Banco Central indisponível agora)"
      : `Banco Central${dataStr ? `, atualizado em ${dataStr}` : ""}`;

  if (hasIpca && rates.ipca12m != null && !hasCdi && !hasSelic) {
    return `O **IPCA** acumulado em 12 meses está em **${fmtPct(rates.ipca12m)}% ao ano** (fonte: ${fonte}).`;
  }

  const selic = rates.selicAnual ?? rates.cdiAnual + 0.1;
  if (hasSelic && !hasCdi) {
    return (
      `A **Selic** atual está em **${fmtPct(selic)}% ao ano** (fonte: ${fonte}).\n\n` +
      `O **CDI** acompanha a Selic de perto e está em **${fmtPct(rates.cdiAnual)}% ao ano**.`
    );
  }

  return (
    `O **CDI** atual está em **${fmtPct(rates.cdiAnual)}% ao ano** (fonte: ${fonte}).\n\n` +
    `A **Selic** meta está em **${fmtPct(selic)}% ao ano**.`
  );
}

/**
 * Respostas curadas para comparações clássicas, reserva de emergência, poupança e ajuda do produto Muvo.
 */
export function curatedKnowledgeReply(
  question: string,
  opts: { hasEmergenciaCaixinha?: boolean } = {},
): string | null {
  const t = norm(question);

  // 1. Comparação CDB vs LCI/LCA
  const mentionsCdb = /\bcdb\b/.test(t);
  const mentionsLci = /\blc[ia]s?\b/.test(t);
  const asksDiff = /\b(?:diferenca|diferencas|compar\w*|versus|vs)\b/.test(t);
  if (mentionsCdb && mentionsLci && asksDiff) {
    return (
      "**CDB vs LCI/LCA — principais diferenças:**\n\n" +
      "- **Imposto de Renda:** o **CDB** paga IR regressivo sobre o lucro (de 22,5% até 180 dias a 15% acima de 720 dias). A **LCI/LCA** é **isenta de IR** para pessoa física.\n" +
      "- **Prazo e liquidez:** muitos CDBs têm liquidez diária (ótimos para reserva). LCI/LCA costumam ter **carência mínima** (9 meses a 12 meses conforme a regra vigente) antes de poder resgatar.\n" +
      "- **Garantia:** ambos são cobertos pelo **FGC** até **R$ 250 mil por CPF e instituição** (teto global de R$ 1 milhão a cada 4 anos).\n\n" +
      "**Na prática:** para reserva de emergência ou dinheiro de curto prazo, prefira CDB 100% CDI com liquidez diária (ou Tesouro Selic). Para prazos maiores sem precisar sacar antes, compare a taxa líquida — por ser isenta, uma LCI a ~85% do CDI já empata com CDB a 100% do CDI em prazos curtos."
    );
  }

  // 2. Onde deixar a reserva de emergência
  if (
    /\b(?:onde|aonde|qual\s+(?:o\s+)?(?:melhor\s+)?(?:lugar|aplicacao|investimento)|como\s+montar|como\s+guardar)\b.*\breserva(?:\s+de\s+emergencia)?\b/.test(t) ||
    /\breserva(?:\s+de\s+emergencia)?\b.*\b(?:onde\s+(?:deixar|deixo|colocar|coloco|guardar|guardo|aplicar|invisto))\b/.test(t)
  ) {
    const hint = opts.hasEmergenciaCaixinha
      ? "\n\nComo você já tem a caixinha **Emergência**, atualize o saldo por lá depois de aplicar."
      : "";
    return (
      "Para a **reserva de emergência**, o dinheiro precisa de **segurança e liquidez imediata**. " +
      "Deixe em **Tesouro Selic** ou **CDB com liquidez diária (pelo menos 100% do CDI)** — **nunca na poupança**.\n\n" +
      "- **Tesouro Selic:** garantia do Tesouro Nacional e resgate em dia útil.\n" +
      "- **CDB 100% CDI liquidez diária:** prático no seu banco e coberto pelo FGC até R$ 250 mil.\n" +
      `- **Meta de tamanho:** cerca de **6 meses dos seus gastos mensais**.${hint}`
    );
  }

  // 3. Poupança vale a pena?
  if (
    /\b(?:vale a pena|compensa|e bom|ainda vale|devo deixar|deixar dinheiro)\b.*\b(?:poupanca|caderneta)\b/.test(t) ||
    /\b(?:poupanca|caderneta)\b.*\b(?:vale a pena|compensa|rende bem|e boa|e bom)\b/.test(t)
  ) {
    return (
      "**Não vale a pena deixar dinheiro na poupança.** Ela perde para o CDI e para a Selic " +
      "(rende apenas 0,5% ao mês + TR quando a Selic está acima de 8,5% ao ano) e **só credita rendimento no aniversário mensal** — se sacar antes, você perde o ganho daquele mês.\n\n" +
      "Para ter a mesma segurança com rendimento bem maior e resgate rápido, use **Tesouro Selic** ou **CDB 100% do CDI com liquidez diária**."
    );
  }

  // 4. Como cancelar assinatura do Muvo
  if (
    /\b(?:cancel\w*|encerr\w*|parar de pagar|tirar a cobranca|desassin\w*)\b.*\b(?:assinatura|plano|mensalidade|muvo)\b/.test(t) ||
    /\b(?:assinatura|plano)\b.*\b(?:como\s+)?(?:cancel\w*|encerr\w*)\b/.test(t)
  ) {
    return (
      "O Muvo não tem fidelidade mínima nem taxa de cancelamento. O passo depende de onde você assinou:\n\n" +
      "- **Pelo app Android (Google Play):** abra a **Google Play Store** → toque na sua foto de perfil → **Pagamentos e assinaturas** → **Assinaturas** → selecione o **Muvo** → **Cancelar assinatura**.\n" +
      "- **Pelo site (Pix / WhatsApp):** avise no nosso **WhatsApp** de suporte para encerrarmos a cobrança.\n\n" +
      "Depois que o período pago terminar, se quiser você pode seguir usando sua conta no plano **Grátis**."
    );
  }

  return null;
}

/**
 * Resposta de slot único para dinheiro parado na conta ("to com 30 mil parados na conta, o que faço?").
 * Quando há contexto de carteira, inclui reserva/perfil; sem contexto, orienta reserva + pergunta objetivo.
 */
export function idleCashSlotReply(
  question: string,
  ctx?: { hasEmergenciaCaixinha?: boolean; profile?: string; grandTotal?: number },
): string | null {
  const t = norm(question);
  if (
    !/\b(?:parado|parados|sobrando|disponivel|na conta|no banco|na corrente)\b/.test(t) ||
    !/\b(?:o que faco|oque faco|onde coloco|onde invisto|onde aplico|como uso|o que fazer|que faco)\b/.test(t)
  ) {
    return null;
  }

  const valorM = t.match(/(?:r\$\s*)?(\d[\d.,]*\s*(?:mil|k)?)/);
  const valorTxt = valorM ? valorM[0].trim() : "esse valor";

  const perfilTxt = ctx?.profile
    ? ` considerando o seu perfil **${ctx.profile}**`
    : "";
  const reservaTxt = ctx?.hasEmergenciaCaixinha
    ? "Você já tem uma caixinha **Emergência** — confira se ela já cobre **6 meses dos seus gastos**."
    : "Primeiro cheque se a sua **reserva de emergência** (cerca de 6 meses dos seus gastos em Tesouro Selic ou CDB 100% CDI liquidez diária) já está completa.";

  return (
    `${reservaTxt} Antes de decidir onde colocar **${valorTxt}**${perfilTxt}, me diga uma coisa:\n\n` +
    "**Qual é o objetivo e o prazo desse dinheiro?** (ex.: reserva para emergências, meta de 1 a 2 anos, ou longo prazo)"
  );
}
