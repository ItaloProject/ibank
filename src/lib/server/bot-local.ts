import { asksExample, findTerms, termExample, termMarkdown } from "@/lib/glossary";
import { dayYieldReply, financeKind, financeReply, missingPeriodReply, withPendingPeriod, yieldHistory } from "@/lib/genie/local-answer";
import { OFERTA } from "@/lib/server/bot-conversa";
import { answerMarkdown } from "@/lib/genie/answer";
import { chatTopic, investorChatText, looksLikeWebQuestion } from "@/lib/genie/chat";
import { faqReply, ratesReply, type RatesLite } from "@/lib/bot-faq";
import { matchPedidoAlteracao } from "@/lib/bot-local";
import { recall } from "@/lib/server/genie-knowledge";

export type LocalMessage = { role: "user" | "assistant"; content: string };
export type LocalReply = { text: string; answered: boolean };

/** Pergunta sobre a carteira da pessoa: não vai para a memória de pesquisas gerais. */
const PESSOAL = /\b(?:minha|meu|meus|minhas|tenho|carteira|aportei|investi)\b/i;

const AJUDA_EXEMPLOS = [
  "**Um termo**: \"o que é CDB?\", \"explica FGC\", \"diferença entre CDB e LCI\".",
  "**Uma conta de rendimento**: \"quanto rendem 4 mil com 100% CDI em 30 dias?\"",
  "**A sua carteira**: \"visão da carteira\", \"quanto tenho em ações?\", \"o que fazer agora?\".",
  "**Sua meta de renda**: \"quanto falta para a minha meta?\", \"como a meta é calculada?\".",
  "**Dúvidas comuns**: \"isso é golpe?\", \"dá para viver de renda?\", \"qual a Selic hoje?\".",
  "**Onde aportar**: \"onde investir este mês?\", \"rebalancear a carteira\".",
  "**Avisos e proventos**: \"tenho algum aviso?\", \"quanto recebo de renda passiva?\".",
];

const AJUDA_ABERTURAS = [
  "Não entendi bem essa. Veja o que eu sei responder sem inteligência artificial:",
  "Essa eu ainda não sei responder. Tente algo como:",
  "Não achei uma resposta para isso. Posso ajudar com:",
];

/** Ajuda de fallback: abertura e exemplos variam de uma mensagem para outra, mas são estáveis para a mesma frase. */
export function ajuda(pergunta: string): string {
  let h = 0;
  for (const c of pergunta) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  const exemplos = [0, 1, 2].map((k) => AJUDA_EXEMPLOS[(h + k * 3) % AJUDA_EXEMPLOS.length]);
  const unicos = [...new Set(exemplos)];
  for (const e of AJUDA_EXEMPLOS) if (unicos.length < 3 && !unicos.includes(e)) unicos.push(e);
  return `${AJUDA_ABERTURAS[h % AJUDA_ABERTURAS.length]}\n\n${unicos.map((e) => `- ${e}`).join("\n")}`;
}

/**
 * Resposta do assistente só com o que o Muvo já sabe fazer localmente, sem modelo de linguagem:
 * conversa curta, conta de rendimento, glossário e a memória de pesquisas gerais.
 * Segue a mesma ordem do assistente da tela (investor-bot.tsx).
 */
export async function localBotReply(messages: LocalMessage[], cdi: number, rates?: RatesLite | null): Promise<LocalReply> {
  const last = messages[messages.length - 1].content;
  const anterior = messages.slice(0, -1).reverse().find((m) => m.role === "user")?.content ?? null;

  // Prazo que chega na mensagem seguinte ("e 1 semana?") completa a pergunta de rendimento anterior.
  const pendente = anterior && missingPeriodReply(anterior) ? anterior : null;
  const full = withPendingPeriod(pendente, last);
  // Só um prazo ("e em 30 dias?") herda a aplicação da pergunta anterior.
  const diaAnterior = yieldHistory(messages.slice(0, -1).filter((m) => m.role === "user").map((m) => m.content), cdi);

  const topic = chatTopic(last);
  if (topic) return { text: investorChatText(topic), answered: true };

  const alteracao = matchPedidoAlteracao(last.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").trim());
  if (alteracao?.kind === "text") return { text: alteracao.text, answered: true };

  if (asksExample(last)) {
    const termo = messages.slice(0, -1).filter((m) => m.role === "user").reverse().slice(0, 3).map((m) => findTerms(m.content).at(-1)).find(Boolean);
    if (termo) {
      const exemplo = termExample(termo);
      return { text: exemplo ? `**${termo.name.replace(/\s*\(.*\)$/, "")} na prática**\n\n${exemplo}` : termMarkdown(termo), answered: true };
    }
  }

  const termoAnterior = anterior ? findTerms(anterior).at(-1)?.id ?? null : null;
  const faq = faqReply(last, termoAnterior);
  if (faq) return { text: faq, answered: true };
  const taxas = ratesReply(last, rates);
  if (taxas) return { text: taxas, answered: true };

  const byDays = dayYieldReply(full, cdi, diaAnterior);
  if (byDays) return { text: `${answerMarkdown(byDays.answer)}\n\n${OFERTA.comparar}`, answered: true };

  const terms = findTerms(last);
  if (terms.length) return { text: terms.map(termMarkdown).join("\n\n"), answered: true };

  const calc = financeReply(full, cdi) ?? missingPeriodReply(full);
  if (calc) {
    const kind = financeKind(full, cdi);
    const oferta = kind === "netYield" ? OFERTA.comparar : kind === "freedom" && calc.raw ? OFERTA.aportar(calc.raw) : null;
    return { text: oferta ? `${answerMarkdown(calc)}\n\n${oferta}` : answerMarkdown(calc), answered: true };
  }

  if (looksLikeWebQuestion(last) && !PESSOAL.test(last)) {
    const known = await recall(last).catch(() => null);
    if (known) {
      return {
        text: `${known.answer}\n\nResposta que o Muvo aprendeu numa pesquisa anterior na web: pode conter erros.`,
        answered: true,
      };
    }
  }

  return { text: ajuda(last), answered: false };
}
