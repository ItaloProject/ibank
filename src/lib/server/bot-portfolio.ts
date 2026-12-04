/**
 * Respostas da carteira no servidor (app Android e iOS): o mesmo contexto e as mesmas funções
 * de resposta do site (investor-bot), montados a partir do snapshot da pessoa.
 */
import type { Intent } from "@/lib/bot-intent";
import { matchLocalPortfolio, type LocalHit, type LocalOferta } from "@/lib/bot-local";
import { OFERTA } from "@/lib/server/bot-conversa";
import { alertsReply, aporteDeadlineReply, goalExplainReply, rebalReply, replyFor, type BotPortfolioContext, type Msg } from "@/lib/bot-replies";
import { buildMarketResearch } from "@/lib/market-research";
import { computeMonthlyPassiveIncome } from "@/lib/passive-income";
import { planInsights, planScore, type AnalysisPayload } from "@/lib/plan-view";
import type { UserSnapshot } from "@/lib/server/portfolio-snapshot";

/** Telas da carteira que o servidor responde com os números. */
export const PORTFOLIO_INTENTS: Intent[] = ["visao", "rebal", "fiis", "meta", "avisos", "explica_meta", "aporte_prazo"];

const TIPO_FONTE: Record<string, string> = {
  turbo: "TURBO",
  fii: "FII",
  rf: "Renda Fixa",
  dividendo: "Ação",
  provento: "Provento",
};

/** Análise da carteira no formato de /api/bot/analysis (usada pela resposta de rebalanceamento). */
export function analysisFromSnapshot(s: UserSnapshot): AnalysisPayload {
  return {
    nome: s.nome,
    profile: s.profile,
    profileDefinido: s.profileDefinido,
    aporte: s.aporte,
    aporteOrigem: s.aporteOrigem,
    gastoMensal: s.gastoMensal,
    metaRenda: s.metaRenda,
    plan: s.plan,
    rows: s.portfolio?.rows ?? [],
    alerts: s.alerts,
    goal: s.goal,
    rates: {
      selic: s.rates.selicAnual,
      cdi: s.rates.cdiAnual,
      ipca12m: s.rates.ipca12m ?? null,
      source: s.rates.source,
      focusData: s.rates.focus?.data ?? null,
    },
  };
}

/** Contexto da carteira igual ao que a tela Investir passa ao assistente. */
export function botContextFromSnapshot(s: UserSnapshot): BotPortfolioContext {
  const plan = s.plan;
  const passive = computeMonthlyPassiveIncome(s.raw.accounts, s.raw.investments, s.raw.trades, s.rates.cdiAnual, s.raw.proventos);
  const covered = new Set(s.raw.proventos.map((p) => p.ticker.toUpperCase()));
  const somaAtual = (lista: { valorAtual: number }[]) => lista.reduce((t, x) => t + x.valorAtual, 0);

  const capitalDe = (kind: string, label: string): number => {
    if (kind === "turbo") return s.raw.accounts.find((a) => a.name === label && a.is_turbo)?.current_balance ?? 0;
    if (kind === "rf") return s.accounts.find((a) => a.nome === label && a.grupo !== "saldo")?.saldo ?? 0;
    if (kind === "provento") return s.stocks.find((p) => p.ticker.toUpperCase() === label.toUpperCase())?.valorAtual ?? 0;
    if (kind === "fii") return somaAtual(s.stocks.filter((p) => p.tipo === "FII" && !covered.has(p.ticker.toUpperCase())));
    return somaAtual(s.stocks.filter((p) => ["Ação", "BDR", "ETF"].includes(p.tipo) && !covered.has(p.ticker.toUpperCase())));
  };

  const sources = passive.sources.map((src) => ({
    nome: src.label,
    tipo: TIPO_FONTE[src.kind] ?? src.kind,
    capital: capitalDe(src.kind, src.label),
    rendaMensal: src.value,
  }));

  // Patrimônio = saldo de todas as contas + valor atual das ações (mesma conta da tela Investir).
  const grandTotal = s.accounts.reduce((t, a) => t + a.saldo, 0) + somaAtual(s.stocks);
  const incomeGoal = s.metaRenda ?? 0;

  return {
    score: plan ? planScore(plan) : null,
    totalRendaMensal: passive.total,
    incomeGoal,
    grandTotal,
    emerTotal: plan ? plan.reserva.atual : null,
    insights: plan
      ? planInsights(plan).map((i) => ({ level: i.level, title: i.title, detail: i.detail }))
      : [],
    sources,
    alerts: s.alerts,
    goal: s.goal && s.metaRenda === incomeGoal ? { ...s.goal, aporte: s.aporte, aporteOrigem: s.aporteOrigem } : null,
    holdings: s.stocks.map((p) => ({ ticker: p.ticker, kind: p.tipo, value: p.valorAtual })),
    bolsaResultado: s.stocks.reduce((t, p) => t + p.resultado, 0),
    hasEmergenciaCaixinha: s.accounts.some((a) => a.grupo === "emergencia"),
    semBase: !plan,
  };
}

/** Resposta da tela da carteira, com os números da pessoa. */
export async function portfolioReply(intent: Intent, s: UserSnapshot, text: string): Promise<Msg> {
  if (intent === "rebal") return rebalReply(analysisFromSnapshot(s));
  const ctx = botContextFromSnapshot(s);
  if (intent === "avisos") return alertsReply(ctx.alerts);
  if (intent === "aporte_prazo") return aporteDeadlineReply(text, ctx);
  const research = await buildMarketResearch().catch(() => null);
  if (intent === "explica_meta") return goalExplainReply(ctx, research);
  return replyFor(intent, ctx, research);
}

function ofertaTexto(o: LocalOferta): string {
  switch (o.tipo) {
    case "estimarParado": return o.valor ? OFERTA.estimarParado(o.valor) : OFERTA.estimarSemValor;
    case "rebalancear": return OFERTA.rebalancear;
    case "diferenca": return OFERTA.diferenca(o.a, o.b);
    case "fontesRenda": return OFERTA.fontesRenda;
  }
}

const PEDE_DETALHE = /\b(?:detalh\w*|cada (?:parte|fonte|uma)|de onde (?:vem|vem)|fontes?|lista\w*)\b/;

/**
 * Pergunta que o site responde com os números (matchLocalPortfolio), sem chamar nada externo.
 * No servidor a resposta vem direta e curta quando a pergunta é simples, e fecha com uma próxima ação em forma de pergunta.
 */
export function localPortfolioHit(text: string, ctx: BotPortfolioContext): LocalHit | null {
  const hit = matchLocalPortfolio(text, {
    grandTotal: ctx.grandTotal,
    totalRendaMensal: ctx.totalRendaMensal,
    incomeGoal: ctx.incomeGoal,
    holdings: ctx.holdings,
    sources: ctx.sources,
    alerts: ctx.alerts,
    bolsaResultado: ctx.bolsaResultado ?? null,
    hasEmergenciaCaixinha: Boolean(ctx.hasEmergenciaCaixinha),
  });
  if (hit?.kind !== "text") return hit;
  const detalhe = PEDE_DETALHE.test(text.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, ""));
  const corpo = hit.resumo && !detalhe ? hit.resumo : hit.text;
  const oferta = hit.oferta && !(detalhe && hit.oferta.tipo === "fontesRenda") ? ofertaTexto(hit.oferta) : null;
  return { ...hit, text: oferta ? `${corpo}\n\n${oferta}` : corpo };
}

/** Pergunta que pode falar da carteira da pessoa: só nesses casos o servidor carrega o snapshot. */
export const SOBRE_CARTEIRA = /\b(minha|meu|minhas|meus|tenho|quanto|carteira|renda|reserva|turbo|caixinha|saldo|bolsa|fiis?|acoes|patrimonio|aviso|alerta|meta|rebalanc|aporte|onde|visao|resumo|score|proventos?|dividend\w*|prejuizo|resultado|vender|fazer|proxima|comeco|ajuda|fixa|prefixad|parad[oa]s?|sobrou|sobrando|atualiz\w*|adicion\w*|deposit\w*|resgat\w*)\b|\b[a-z]{4}\d{1,2}\b/;
