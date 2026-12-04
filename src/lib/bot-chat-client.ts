import type { Intent } from "@/lib/bot-intent";
import type { BotAction } from "@/lib/plan-view";

export type TurnoChat = { role: "user" | "assistant"; content: string };

export type RespostaServidor = {
  reply: string;
  actions: BotAction[];
  /** De onde veio a resposta: "conversa:*", "local", "carteira", "tela:<intent>" ou "sem_resposta". */
  rota: string;
  answered: boolean;
  /** Em respostas "tela:*", a tela que o site monta com os próprios blocos, e a fala que a pediu. */
  intent: Intent | null;
  fala: string | null;
};

const MAX_TURNOS = 12;

/** Histórico no formato da rota: só texto, começando e terminando numa fala da pessoa. */
export function historicoParaServidor(turnos: TurnoChat[]): TurnoChat[] {
  const limpos = turnos.filter((t) => t.content.trim() !== "").slice(-MAX_TURNOS);
  while (limpos.length && limpos[0].role !== "user") limpos.shift();
  return limpos;
}

/**
 * Pergunta ao /api/bot/chat, a mesma decisão de resposta dos apps nativos (perguntas de volta, follow-ups,
 * ofertas). Devolve null se o servidor não respondeu, para o site seguir com as respostas locais.
 */
export async function perguntarAoServidor(turnos: TurnoChat[], doFetch: typeof fetch = fetch): Promise<RespostaServidor | null> {
  const messages = historicoParaServidor(turnos);
  if (!messages.length || messages[messages.length - 1].role !== "user") return null;
  const res = await doFetch("/api/bot/chat", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ messages, origem: "web" }),
  }).catch(() => null);
  if (!res?.ok) return null;
  const d = (await res.json().catch(() => null)) as Partial<RespostaServidor> | null;
  if (!d || typeof d.reply !== "string" || !d.reply) return null;
  return {
    reply: d.reply,
    actions: Array.isArray(d.actions) ? d.actions : [],
    rota: d.rota ?? "local",
    answered: d.answered !== false,
    intent: d.intent ?? null,
    fala: d.fala ?? null,
  };
}
