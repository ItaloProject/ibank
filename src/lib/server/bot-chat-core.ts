import { detectIntent, keywordIntent, type Intent } from "@/lib/bot-intent";
import type { BotPortfolioContext } from "@/lib/bot-replies";
import type { RatesLite } from "@/lib/bot-faq";
import type { BotAction } from "@/lib/plan-view";
import { FALLBACK_CDI } from "@/lib/investment-rates";
import { mensagensEfetivas, OFERTA, passo } from "@/lib/server/bot-conversa";
import { localBotReply, type LocalMessage } from "@/lib/server/bot-local";
import { localPortfolioHit, PORTFOLIO_INTENTS, SOBRE_CARTEIRA } from "@/lib/server/bot-portfolio";

export type ChatDeps = {
  /** Taxas do dia (CDI, Selic): só buscadas quando a resposta precisa delas. */
  rates: () => Promise<RatesLite | null>;
  /** Números da carteira da pessoa (só carregados quando a resposta depende deles). */
  ctx: () => Promise<BotPortfolioContext>;
  /** Tela da carteira montada (visão, meta, rebalanceamento...). */
  tela: (intent: Intent, fala: string) => Promise<string>;
};

export type ChatResult = {
  text: string;
  answered: boolean;
  rota: string;
  actions: BotAction[];
  /** Nas rotas "tela:*", a tela pedida e a fala que a pediu: o site monta a tela com os próprios blocos. */
  intent?: Intent;
  fala?: string;
};

const norm = (raw: string) => raw.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
const brl = (n: number) => n.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });

/** "Quanto falta para a minha meta?": o número primeiro; a tela com prazo e capital só se a pessoa quiser. */
function metaDireta(fala: string, ctx: BotPortfolioContext): string | null {
  if (!/\b(?:quanto|qnto|qto) (?:ainda )?falta|\bfalta quanto\b/.test(norm(fala))) return null;
  if (!(ctx.incomeGoal > 0)) return null;
  const falta = Math.max(0, ctx.incomeGoal - ctx.totalRendaMensal);
  if (falta === 0) return `Sua meta de **${brl(ctx.incomeGoal)} por mês** já está coberta: hoje você recebe cerca de ${brl(ctx.totalRendaMensal)} de renda passiva.`;
  return `Faltam **${brl(falta)} por mês** de renda passiva para a sua meta de ${brl(ctx.incomeGoal)} (hoje você recebe cerca de ${brl(ctx.totalRendaMensal)}).\n\n${OFERTA.capitalMeta}`;
}

/**
 * Decisão de resposta do /api/bot/chat, a mesma da rota e da bancada de treino: conversa (perguntas de volta,
 * respostas curtas, follow-ups), números da carteira e respostas locais, nesta ordem. Sem modelo de linguagem.
 */
export async function responderChat(messages: LocalMessage[], deps: ChatDeps): Promise<ChatResult> {
  let taxas: Promise<RatesLite | null> | null = null;
  const rates = () => (taxas ??= deps.rates());
  const cdi = async () => (await rates())?.cdiAnual ?? FALLBACK_CDI;
  const conv = { cdi, ctx: () => deps.ctx() };
  const efetivas = await mensagensEfetivas(messages, conv);
  const p = await passo(efetivas, conv);
  if (p.tipo === "responde") return { text: p.texto, answered: true, rota: p.rota, actions: [] };

  const last = p.texto;
  const msgs: LocalMessage[] = [...efetivas.slice(0, -1), { role: "user", content: last }];
  const intent = detectIntent(last);
  const pronto = (text: string, rota: string, actions: BotAction[] = []): ChatResult => ({ text, answered: true, rota, actions });
  const tela = async (i: Intent): Promise<ChatResult> => ({ ...pronto(await deps.tela(i, last), `tela:${i}`), intent: i, fala: last });

  if (PORTFOLIO_INTENTS.includes(intent)) {
    if (intent === "meta") {
      const direta = metaDireta(last, await deps.ctx());
      if (direta) return pronto(direta, "carteira:meta");
    }
    return tela(intent);
  }

  if (intent === "help" && SOBRE_CARTEIRA.test(norm(last))) {
    const hit = localPortfolioHit(last, await deps.ctx());
    if (hit?.kind === "text") return pronto(hit.text, "carteira", hit.actions);
    if (hit?.kind === "intent" && PORTFOLIO_INTENTS.includes(hit.intent)) return tela(hit.intent);
  }

  const taxasDia = await rates();
  const local = await localBotReply(msgs, taxasDia?.cdiAnual ?? FALLBACK_CDI, taxasDia);
  if (local.answered) return pronto(local.text, "local");

  const kw: Intent | null = keywordIntent(last);
  if (kw && PORTFOLIO_INTENTS.includes(kw)) return tela(kw);

  return { text: local.text, answered: false, rota: "sem_resposta", actions: [] };
}

/** Corpo JSON que a rota devolve; o site lê estes campos (mesmo formato, para os testes usarem a mesma função). */
export const corpoDaResposta = (r: ChatResult) => ({
  reply: r.text,
  actions: r.actions,
  rota: r.rota,
  answered: r.answered,
  intent: r.intent ?? null,
  fala: r.fala ?? null,
});
