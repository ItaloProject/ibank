import type { RiskProfile } from "@/lib/rebalance";

export type Intent = "visao" | "rebal" | "fiis" | "meta" | "explica_meta" | "aporte_prazo" | "whatsapp" | "perfil" | "transicao" | "pdf" | "avisos" | "help";

function normalize(raw: string): string {
  return raw.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").trim();
}

/** Perfil citado na mensagem, aceitando sinônimos ("agressivo" é o arrojado). */
export function profileTarget(raw: string): RiskProfile | null {
  const t = normalize(raw);
  if (/arrojad|agressiv|mais arriscad|mais risco/.test(t)) return "arrojado";
  if (/conservador|mais segur|menos risco/.test(t)) return "conservador";
  if (/moderad/.test(t)) return "moderado";
  return null;
}

const CHANGE = /mud|troc|pass(ar|o) (a|pro|para)|virar|ir (pro|para)|quero ser|e se|fosse|seria|como fica|ajust|migr|ficar|trocar|novo perfil/;
const DEFINITION = /^(o que|oque|qual a diferenca|diferenca|explica|me explica)\b/;

/** Assunto indicado por palavra-chave, sem olhar se é pergunta ou pedido. */
export function keywordIntent(raw: string): Intent | null {
  const t = normalize(raw);
  // Só "meta" ou "minha meta de renda", sem outras palavras.
  if (/^(minha |a )?meta( de renda)?$/.test(t)) return "meta";
  // Quanto aportar para chegar até um ano: "aporte para 2027", "em 2027 preciso aumentar meu aporte para quanto".
  if (/\b(?:aporte|aportar|aportes)\b/.test(t) && /\b20\d{2}\b/.test(t) && (/quanto|preciso|precis|aument|devo|chegar/.test(t) || t.split(" ").length <= 4)) return "aporte_prazo";
  if (/\bmeta\b/.test(t) && /explic|explique|explica|como (funciona|e calculad|eh calculad)|como voce calcula|de onde vem|por que/.test(t)) return "explica_meta";
  if (/quanto falta|qnto falta|minha meta|quando chego|que ano|prazo da meta|ritmo atual/.test(t)) return "meta";
  if (/pdf|baixar|download|imprim/.test(t)) return "pdf";
  if (/whats|zap|wpp/.test(t)) return "whatsapp";
  if (profileTarget(t) && CHANGE.test(t) && !DEFINITION.test(t)) return "transicao";
  if (/perfil|conservador|moderado|arrojado|agressivo/.test(t)) return "perfil";
  if (/aviso|alerta/.test(t)) return "avisos";
  if (/\bfiis?\b|fundos? imobili/.test(t)) return "fiis";
  // Plano de aporte/rebalanceamento — inclui “onde investir este mês/hoje”, sem virar tip de mercado.
  if (
    /rebalanc|rebalanse|equilibr|aloca/.test(t) ||
    /onde (devo |posso )?(aportar|investir|aplicar|colocar)/.test(t) ||
    /(o que|oque) (devo |posso )?(aportar|investir|aplicar)/.test(t) ||
    /(aportar|investir|aplicar).{0,24}(este|esse|nesta|nessa|hoje|agora|neste|nesse).{0,12}(mes|mês|semana)?/.test(t) ||
    /(este|esse|neste|nesse) mes.{0,20}(aportar|investir|aplicar)/.test(t)
  ) {
    return "rebal";
  }
  // "Quero a visão completa da carteira", "quero ver a visão da carteira": o pedido pode começar com qualquer verbo.
  if (/\bvisao\b/.test(t) && /carteira/.test(t)) return "visao";
  if (/^(visao|resumo|diagnostico|score|minha carteira)/.test(t)) return "visao";
  // Reserva, Turbo, caixinhas, saldo, renda e bolsa: a visão da carteira mostra tudo isso com os números.
  if (
    /reserva|emergencia|turbo|caixinha|saldo|patrimonio|renda passiva|quanto (eu )?(recebo|tenho)|proventos|dividend|bolsa|minhas acoes|meus fiis/.test(t) &&
    !/expli|o que|oque|como|por ?que|significa|diferenca/.test(t)
  ) return "visao";
  return null;
}

const QUESTION = /\?\s*$|^(o que|oque|como|por ?que|pq|qual|quais|quanto|quando|onde|devo|vale|posso|sera|e se|explica|me explica|me fala|diferenca)\b/;

/** Perguntas que as respostas prontas respondem melhor que a IA (números já calculados). */
const TEMPLATE_QUESTION =
  /quanto falta|qnto falta|quando chego|que ano chego|onde (devo |posso )?(aportar|investir|aplicar|colocar)|(o que|oque) (devo |posso )?(aportar|investir|aplicar)|(aportar|investir|aplicar).{0,24}(este|esse|hoje|agora)|tenho (algum )?aviso|tem (algum )?(aviso|alerta)|avisos?\b|alerta|como rebalanc|equilibrar|alocar|fundos? imobili|\bfiis?\b|manda no (zap|wpp|whats)|baixar|gera o pdf|meu pdf|\bvisao\b|\bmeu perfil\b/;

const ASKING_RECOMMENDATION =
  /\b(?:qual|quais|que)\s+(?:\w+\s+){0,2}(?:fiis?|fundos?\s+imobili\w*|acoes|acao|ativo|papel|etfs?|bdrs?|cripto\w*)\b.*\b(?:comprar|vender|pegar|escolher|investir|aplicar|recomenda\w*|indica\w*)\b|\b(?:qual|quais)\s+(?:comprar|vender|escolher|pegar)\b/;

/**
 * Atalhos para pedidos curtos e diretos ("rebalancear", "meu PDF"); perguntas e mensagens longas vão para a IA ("help").
 * Mudança para um perfil citado ("quero mudar para arrojado", "e se eu fosse agressivo?") abre o caminho calculado.
 */
export function detectIntent(raw: string): Intent {
  const t = normalize(raw);
  const words = t.split(/\s+/).length;
  if (ASKING_RECOMMENDATION.test(t)) return "help";
  if (words <= 16 && keywordIntent(t) === "transicao") return "transicao";
  // Antes da checagem de pergunta: "como é calculada a minha meta?" é pergunta, mas pede a explicação da meta.
  if (keywordIntent(t) === "explica_meta") return "explica_meta";
  if (keywordIntent(t) === "aporte_prazo") return "aporte_prazo";
  if (words <= 3 && profileTarget(t) && !DEFINITION.test(t)) return "transicao";
  if (words > 7) return "help";
  if (QUESTION.test(t) && !TEMPLATE_QUESTION.test(t)) return "help";
  return keywordIntent(t) ?? "help";
}

/** Pergunta que pode falar da carteira da pessoa: só nesses casos o servidor carrega o snapshot. */
export const SOBRE_CARTEIRA = /\b(minha|meu|minhas|meus|tenho|quanto|carteira|renda|reserva|turbo|caixinha|saldo|parados?|bolsa|fiis?|acoes|patrimonio|aviso|alerta|meta|rebalanc|aporte|onde|visao|resumo|score|proventos?|dividend\w*|prejuizo|resultado|vender|fazer|proxima|comeco|ajuda|fixa|prefixad)\b|\b[a-z]{4}\d{1,2}\b/;

/** Exclui pedidos de suporte/assinatura que citam "minha" ("como cancelo minha assinatura?") sem falar de carteira. */
export function isPortfolioQuery(raw: string): boolean {
  const t = normalize(raw);
  if (/\b(?:assinatura|mensalidade|desassin\w*)\b/.test(t)) return false;
  if (/\b(?:cancel\w*|encerr\w*|parar de pagar)\b.*\b(?:plano|muvo)\b/.test(t)) return false;
  return SOBRE_CARTEIRA.test(t);
}
