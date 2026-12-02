import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import { z } from "zod";
import { runAgentGraph } from "@/lib/ai/agent-graph";
import { formatSseEvent, type AgentSurface } from "@/lib/ai/agent-sse";
import { firstName, redactPii } from "@/lib/ai/pii";
import { consumeDailyQuota } from "@/lib/bot-schema";
import sql from "@/lib/db";
import { limitar } from "@/lib/rate-limit";
import { ensureAgentThread } from "@/lib/server/agent-schema";
import { requireBotUser } from "@/lib/server/bot-auth";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

const BodySchema = z.object({
  message: z.string().trim().min(1).max(2000).optional(),
  messages: z
    .array(
      z.object({
        role: z.enum(["user", "assistant"]),
        content: z.string().trim().min(1).max(2000),
      }),
    )
    .max(20)
    .optional(),
  threadId: z.string().trim().min(4).max(120).optional(),
  surface: z.enum(["investimentos", "planejamento", "whatsapp", "voz"]).optional(),
  stream: z.boolean().optional(),
});

function splitDeltas(text: string): string[] {
  if (!text) return [];
  const tokens = text.match(/\S+\s*/g);
  if (!tokens || tokens.length <= 1) return [text];
  const chunks: string[] = [];
  for (let i = 0; i < tokens.length; i += 4) {
    chunks.push(tokens.slice(i, i + 4).join(""));
  }
  return chunks;
}

export async function POST(request: Request) {
  const auth = await requireBotUser();
  if (auth instanceof NextResponse) return auth;

  const rajada = await limitar({ chave: `agent-chat:${auth.userId}`, max: 20, janelaSeg: 60 });
  if (!rajada.ok) {
    return NextResponse.json(
      { error: "Muitas perguntas em pouco tempo. Espere um instante." },
      { status: 429, headers: { "Retry-After": String(rajada.retryAfter) } },
    );
  }

  const rawBody = await request.json().catch(() => null);
  const parsed = BodySchema.safeParse(rawBody);
  if (!parsed.success) {
    return NextResponse.json({ error: "Requisição inválida." }, { status: 400 });
  }

  const question =
    parsed.data.message ??
    [...(parsed.data.messages ?? [])].reverse().find((m) => m.role === "user")?.content ??
    "";
  if (!question) {
    return NextResponse.json({ error: "Mensagem vazia." }, { status: 400 });
  }

  const dailyLimit = auth.quotas.botMessagesPerDay;
  if (!(await consumeDailyQuota(auth.userId, "chat", dailyLimit))) {
    return NextResponse.json(
      { error: `Você chegou ao limite de ${dailyLimit} perguntas por dia. Volte amanhã.` },
      { status: 429 },
    );
  }

  const surface: AgentSurface = parsed.data.surface ?? "investimentos";
  const threadId = parsed.data.threadId ?? randomUUID();

  const ownership = await ensureAgentThread(threadId, auth.userId, surface, redactPii(question));
  if (!ownership.ok) {
    return NextResponse.json({ error: "Thread não encontrada ou sem permissão." }, { status: 403 });
  }

  const userRows = await sql`SELECT name FROM app_users WHERE user_id = ${auth.userId} LIMIT 1`;
  const fullName = typeof userRows[0]?.name === "string" ? userRows[0].name : undefined;

  const canRunLlm = async () => {
    const aiLimit = auth.quotas.aiTurnsPerDay;
    if (aiLimit <= 0) {
      return {
        allowed: false,
        reason: "Seu plano atual não inclui turnos do agente com IA. Você pode seguir usando os cálculos e consultas locais.",
      };
    }
    const ok = await consumeDailyQuota(auth.userId, "ai", aiLimit);
    if (!ok) {
      return {
        allowed: false,
        reason: `Você atingiu o limite diário de ${aiLimit} consultas com IA do seu plano. Volte amanhã.`,
      };
    }
    return { allowed: true };
  };

  const wantStream = parsed.data.stream !== false;
  if (!wantStream) {
    const result = await runAgentGraph(
      { userId: auth.userId, threadId, surface, question },
      {
        userFirstName: firstName(fullName),
        userFullName: fullName,
        canRunLlm,
      },
    );
    return NextResponse.json({
      threadId,
      route: result.route,
      layer: result.layer,
      reply: result.reply,
      cards: result.cards,
      actions: result.actions,
      status: result.status,
      offline: result.status === "offline",
    });
  }

  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    async start(controller) {
      const send = (payload: Parameters<typeof formatSseEvent>[0]) => {
        controller.enqueue(encoder.encode(formatSseEvent(payload)));
      };

      try {
        const result = await runAgentGraph(
          { userId: auth.userId, threadId, surface, question },
          {
            userFirstName: firstName(fullName),
            userFullName: fullName,
            canRunLlm,
            onStatus: (stage, label, tool) => {
              send({ event: "status", data: { stage, label, ...(tool ? { tool } : {}) } });
            },
          },
        );

        for (const card of result.cards) {
          send({ event: "card", data: card });
        }
        for (const action of result.actions) {
          send({ event: "action", data: action });
        }
        for (const chunk of splitDeltas(result.reply)) {
          send({ event: "delta", data: { text: chunk } });
        }
        send({
          event: "done",
          data: {
            threadId,
            route: result.route,
            layer: result.layer,
            status: result.status,
            offline: result.status === "offline",
          },
        });
      } catch (err) {
        console.error("[POST /api/agent/chat]", err);
        send({
          event: "error",
          data: { error: "O assistente está indisponível agora. Tente de novo em instantes." },
        });
      } finally {
        controller.close();
      }
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    },
  });
}
