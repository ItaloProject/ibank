import { NextResponse } from "next/server";
import { consumeDailyQuota, recordBotFeedback } from "@/lib/bot-schema";
import { feedbackText, looksUnanswered } from "@/lib/bot-feedback";
import { msgToMarkdown } from "@/lib/bot-markdown";
import { requireBotUser } from "@/lib/server/bot-auth";
import { corpoDaResposta, responderChat, type ChatResult } from "@/lib/server/bot-chat-core";
import type { LocalMessage } from "@/lib/server/bot-local";
import { botContextFromSnapshot, portfolioReply } from "@/lib/server/bot-portfolio";
import { getCachedSnapshot } from "@/lib/server/portfolio-snapshot";
import { fetchMarketRates } from "@/lib/market-research";
import { LIMITE_DIARIO_CHAT, msgLimiteChat } from "@/lib/bot-limites";
import { limitar } from "@/lib/rate-limit";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

const MAX_TURNS = 12;
/** Os números da carteira vêm do banco: aceita no máximo alguns segundos de cache, para a meta e o saldo recém-editados aparecerem. */
const SNAPSHOT_MAX_AGE_MS = 10_000;

function parseMessages(body: unknown): LocalMessage[] | null {
  const raw = (body as { messages?: unknown })?.messages;
  if (!Array.isArray(raw)) return null;
  const msgs = raw
    .filter((m): m is LocalMessage => (m?.role === "user" || m?.role === "assistant") && typeof m?.content === "string" && m.content.trim() !== "")
    .map((m) => ({ role: m.role, content: m.content.slice(0, 2000) }))
    .slice(-MAX_TURNS);
  while (msgs.length && msgs[0].role !== "user") msgs.shift();
  return msgs.length && msgs[msgs.length - 1].role === "user" ? msgs : null;
}

/**
 * Assistente sem inteligência artificial, com as mesmas respostas do site: os números da carteira
 * vêm do snapshot da pessoa, e o resto (glossário, contas, memória) das respostas locais.
 */
export async function POST(request: Request) {
  const auth = await requireBotUser();
  if (auth instanceof NextResponse) return auth;

  // Limite curto além da cota diária: evita rajada que satura o servidor.
  const rajada = await limitar({ chave: `bot-chat:${auth.userId}`, max: 20, janelaSeg: 60 });
  if (!rajada.ok) {
    return NextResponse.json(
      { error: "Muitas perguntas em pouco tempo. Espere um instante." },
      { status: 429, headers: { "Retry-After": String(rajada.retryAfter) } },
    );
  }

  const body = await request.json().catch(() => null);
  const messages = parseMessages(body);
  if (!messages) return NextResponse.json({ error: "Mensagem inválida." }, { status: 400 });
  // O site conversa com o robô sem custo e registra as próprias lacunas; a cota diária (LIMITE_DIARIO_CHAT) vale para os apps.
  const doSite = (body as { origem?: unknown })?.origem === "web";
  if (!doSite && !(await consumeDailyQuota(auth.userId, "chat", LIMITE_DIARIO_CHAT))) {
    return NextResponse.json({ error: msgLimiteChat() }, { status: 429 });
  }

  const pergunta0 = messages[messages.length - 1].content;
  const userId0 = auth.userId;

  try {
    const r = await responderChat(messages, {
      rates: () => fetchMarketRates().catch(() => null),
      ctx: async () => botContextFromSnapshot(await getCachedSnapshot(auth.userId, SNAPSHOT_MAX_AGE_MS)),
      tela: async (intent, fala) => msgToMarkdown(await portfolioReply(intent, await getCachedSnapshot(auth.userId, SNAPSHOT_MAX_AGE_MS), fala)),
    });
    return ok(r);
  } catch (err) {
    console.error("[POST /api/bot/chat]", err);
    return NextResponse.json({ error: "O assistente está indisponível agora. Tente de novo em instantes." }, { status: 502 });
  }

  function ok(r: ChatResult) {
    if (!doSite && (!r.answered || looksUnanswered(r.text))) {
      const pergunta = feedbackText(pergunta0);
      void recordBotFeedback(userId0, "sem_resposta", pergunta, feedbackText(r.text)).catch(() => {});
    }
    return NextResponse.json(corpoDaResposta(r));
  }
}
