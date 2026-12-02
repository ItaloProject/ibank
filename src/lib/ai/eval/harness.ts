/**
 * Harness de avaliação do robô. Roda sem rede, sem banco e sem chave de IA: reproduz a ordem de decisão
 * dos motores determinísticos de hoje (Assistente Muvo em /api/bot/chat e Muvo Gênio em plan-genie.tsx)
 * e diz em que camada cada pergunta do dataset cai.
 *
 * Serve de linha de base mensurável: `sem_resposta` e `web` são o que o agente com IA ainda precisa
 * resolver. Quando o motor melhora (ou o agente entra), a camada muda e o teste obriga a atualizar o
 * dataset de propósito, com o ganho visível no diff.
 */
import { detectIntent, isPortfolioQuery, keywordIntent } from "@/lib/bot-intent";
import { matchLocalPortfolio, type LocalPortfolio } from "@/lib/bot-local";
import { findTerms, termMarkdown } from "@/lib/glossary";
import { answerMarkdown } from "@/lib/genie/answer";
import { chatTopic, investorChatText, looksLikeWebQuestion } from "@/lib/genie/chat";
import { dayYieldReply, financeReply, followUpAmountReply, missingPeriodReply } from "@/lib/genie/local-answer";
import { parseGenie } from "@/lib/genie/parse";
import { complianceRefusal, curatedKnowledgeReply, idleCashSlotReply, marketRateReply } from "@/lib/ai/knowledge";
import { PORTFOLIO_INTENTS } from "@/lib/server/bot-portfolio";

/** Onde a pergunta é resolvida hoje. */
export type Camada =
  /** Conversa curta: oi, obrigado, quem é você. */
  | "chat"
  /** Conta de rendimento, juros, parcelas, simulações. */
  | "calculo"
  /** Definição de termo do glossário. */
  | "glossario"
  /** Base curada de conhecimento (comparações, reserva, ajuda do produto, conformidade). */
  | "conhecimento"
  /** Taxas de mercado oficiais (CDI, Selic, IPCA). */
  | "mercado"
  /** Números ou telas da carteira (Assistente Muvo). */
  | "carteira"
  /** Atalho de tela ou ação do app tratado no cliente (PDF, WhatsApp, trocar perfil). */
  | "atalho"
  /** Pedido ou consulta do planejamento (Muvo Gênio). */
  | "plano"
  /** Pergunta geral: só responde se já foi pesquisada na web antes. */
  | "web"
  /** O motor não sabe: cai na ajuda genérica e vira `sem_resposta` em bot_feedback. */
  | "sem_resposta";

export const CAMADAS: Camada[] = [
  "chat", "calculo", "glossario", "conhecimento", "mercado", "carteira", "atalho", "plano", "web", "sem_resposta",
];

export type Superficie = "investimentos" | "planejamento";

export const CDI_EVAL = 10;
export const RATES_EVAL = { cdiAnual: CDI_EVAL, selicAnual: 10.1, ipca12m: 4.5, updatedAt: "2026-12-01T12:00:00Z", source: "bcb" };

/** Carteira fixa de exemplo, para respostas que dependem dos números da pessoa serem reproduzíveis. */
export const CARTEIRA_EVAL = {
  grandTotal: 8000,
  totalRendaMensal: 137,
  incomeGoal: 130,
  bolsaResultado: -150,
  holdings: [{ ticker: "ITUB4", kind: "Ação", value: 160 }],
  sources: [{ nome: "TURBO", tipo: "Turbo", capital: 5000, rendaMensal: 60 }],
  alerts: [],
  hasEmergenciaCaixinha: false,
} as unknown as LocalPortfolio;

export const GRUPOS_EVAL = ["CASA", "ALIMENTAÇÃO", "LAZER", "VEÍCULO", "ASSINATURAS"];

const PESSOAL = /\b(?:minha|meu|meus|minhas|tenho|carteira|aportei|investi)\b/i;

function norm(raw: string): string {
  return raw.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
}

export type Resultado = { camada: Camada; detalhe: string; /** Texto que o motor local devolve, quando ele existe sem snapshot nem rede. */ texto?: string };

/** Assistente Muvo (investimentos): mesma ordem de /api/bot/chat, com a carteira de exemplo. */
function rotaInvestimentos(pergunta: string): Resultado {
  const intent = detectIntent(pergunta);
  if (PORTFOLIO_INTENTS.includes(intent)) return { camada: "carteira", detalhe: `intent:${intent}` };
  if (intent !== "help") return { camada: "atalho", detalhe: `intent:${intent}` };

  if (isPortfolioQuery(pergunta)) {
    const hit = matchLocalPortfolio(pergunta, CARTEIRA_EVAL);
    if (hit?.kind === "text") return { camada: "carteira", detalhe: "texto", texto: hit.text };
    if (hit?.kind === "intent" && PORTFOLIO_INTENTS.includes(hit.intent)) return { camada: "carteira", detalhe: `intent:${hit.intent}` };
  }

  const refusal = complianceRefusal(pergunta);
  if (refusal) return { camada: "conhecimento", detalhe: "conformidade", texto: refusal };

  const market = marketRateReply(pergunta, RATES_EVAL);
  if (market) return { camada: "mercado", detalhe: "taxas", texto: market };

  const topic = chatTopic(pergunta);
  if (topic) return { camada: "chat", detalhe: topic, texto: investorChatText(topic) };
  const dias = dayYieldReply(pergunta, CDI_EVAL);
  if (dias) return { camada: "calculo", detalhe: "dias", texto: answerMarkdown(dias.answer) };
  const curated = curatedKnowledgeReply(pergunta);
  if (curated) return { camada: "conhecimento", detalhe: "curada", texto: curated };
  const termos = findTerms(pergunta);
  if (termos.length) return { camada: "glossario", detalhe: termos.map((t) => t.id).join(","), texto: termos.map(termMarkdown).join("\n\n") };
  const conta = financeReply(pergunta, CDI_EVAL) ?? missingPeriodReply(pergunta) ?? followUpAmountReply(pergunta, CDI_EVAL);
  if (conta) return { camada: "calculo", detalhe: "financeiro", texto: answerMarkdown(conta) };
  const idle = idleCashSlotReply(pergunta);
  if (idle) return { camada: "carteira", detalhe: "saldo_parado", texto: idle };
  if (looksLikeWebQuestion(pergunta) && !PESSOAL.test(pergunta)) return { camada: "web", detalhe: "pergunta geral" };

  const kw = keywordIntent(pergunta);
  if (kw && PORTFOLIO_INTENTS.includes(kw)) return { camada: "carteira", detalhe: `keyword:${kw}` };
  return { camada: "sem_resposta", detalhe: "ajuda genérica" };
}

const KIND_CALCULO = new Set([
  "calc", "compound", "installment", "canAfford", "save", "netYield", "dayYield", "compareYield", "equivalent",
  "realReturn", "freedom", "budgetRule", "debt", "payOrInvest", "amortization",
]);

/** Muvo Gênio (planejamento): mesma decisão de plan-genie.tsx; `unknown` vira web ou "não entendi". */
function rotaPlanejamento(pergunta: string): Resultado {
  const cmd = parseGenie(pergunta, GRUPOS_EVAL, CDI_EVAL);
  const kind = cmd.kind as string;
  if (kind === "unknown") {
    return looksLikeWebQuestion(pergunta)
      ? { camada: "web", detalhe: "pergunta geral" }
      : { camada: "sem_resposta", detalhe: "não entendi" };
  }
  if (kind === "chat") return { camada: "chat", detalhe: (cmd as { topic: string }).topic };
  if (kind === "term") return { camada: "glossario", detalhe: (cmd as { ids: string[] }).ids.join(",") };
  if (KIND_CALCULO.has(kind)) return { camada: "calculo", detalhe: kind };
  return { camada: "plano", detalhe: kind };
}

export function rotaLocal(pergunta: string, superficie: Superficie): Resultado {
  return superficie === "investimentos" ? rotaInvestimentos(pergunta) : rotaPlanejamento(pergunta);
}

/** Camadas que o motor de hoje resolve sozinho, sem LLM e sem pesquisa. */
export const RESOLVIDAS_LOCALMENTE: Camada[] = [
  "chat", "calculo", "glossario", "conhecimento", "mercado", "carteira", "atalho", "plano",
];

export type Relatorio = {
  total: number;
  porCamada: Record<Camada, number>;
  /** % resolvido pelo motor determinístico (linha de base do eval). */
  taxaLocal: number;
  /** % que cai em `sem_resposta`, a métrica que o agente precisa derrubar. */
  taxaSemResposta: number;
};

export function relatorio(camadas: Camada[]): Relatorio {
  const porCamada = Object.fromEntries(CAMADAS.map((c) => [c, 0])) as Record<Camada, number>;
  for (const c of camadas) porCamada[c]++;
  const total = camadas.length;
  const local = RESOLVIDAS_LOCALMENTE.reduce((s, c) => s + porCamada[c], 0);
  const pct = (n: number) => (total ? Math.round((n / total) * 1000) / 10 : 0);
  return { total, porCamada, taxaLocal: pct(local), taxaSemResposta: pct(porCamada.sem_resposta) };
}
