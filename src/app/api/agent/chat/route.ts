import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import { z } from "zod";
import { runAgentGraph } from "@/lib/ai/agent-graph";
import { formatSseEvent, type AgentSurface } from "@/lib/ai/agent-sse";
import { firstName, redactPii } from "@/lib/ai/pii";
import { buildLegacyPendingMigration, parsePendingTask, type PendingTask } from "@/lib/ai/slots";
import { feedbackText } from "@/lib/bot-feedback";
import { consumeDailyQuota, recordBotFeedback } from "@/lib/bot-schema";
import sql from "@/lib/db";
import { limitar } from "@/lib/rate-limit";
import { ensureAgentThread, recordAgentRun, setThreadPendingTask } from "@/lib/server/agent-schema";
import { requireBotUser } from "@/lib/server/bot-auth";
import { loadPlanSnapshotForUser } from "@/lib/server/plan-agent-actions";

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
  pageContext: z.record(z.string(), z.unknown()).optional(),
  confirmAction: z
    .object({
      approved: z.boolean(),
      actionId: z.string().trim().max(120).optional(),
    })
    .optional(),
  discardPending: z.boolean().optional(),
  pendingTaskMigration: z.unknown().optional(),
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
    (parsed.data.confirmAction ? (parsed.data.confirmAction.approved ? "confirmar" : "cancelar") : "");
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

  let pendingTaskOverride: PendingTask | null | undefined;
  if (parsed.data.discardPending) {
    pendingTaskOverride = null;
  } else if (parsed.data.pendingTaskMigration) {
    const month =
      typeof parsed.data.pageContext?.month === "string"
        ? parsed.data.pageContext.month
        : new Date().toISOString().slice(0, 7);
    pendingTaskOverride =
      parsePendingTask(parsed.data.pendingTaskMigration) ??
      buildLegacyPendingMigration(parsed.data.pendingTaskMigration, { month, surface }) ??
      undefined;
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

  const persistRun = async (params: {
    route: string;
    layer: string;
    provider?: string | null;
    model?: string | null;
    tokensIn?: number;
    tokensOut?: number;
    estimatedCostUsd?: number;
    latencyMs: number;
    ttftMs?: number | null;
    tools?: unknown[];
    status: string;
    error?: string | null;
    replyText: string;
  }): Promise<number | null> => {
    let feedbackId: number | null = null;
    if (params.status === "offline" && params.layer === "offline_fallback") {
      feedbackId = await recordBotFeedback(
        auth.userId,
        "sem_resposta",
        feedbackText(question),
        feedbackText(params.replyText),
      ).catch(() => null);
    }
    return recordAgentRun({
      threadId,
      userId: auth.userId,
      surface,
      route: params.route,
      layer: params.layer,
      provider: params.provider ?? null,
      model: params.model ?? null,
      tokensIn: params.tokensIn ?? 0,
      tokensOut: params.tokensOut ?? 0,
      estimatedCostUsd: params.estimatedCostUsd ?? 0,
      latencyMs: params.latencyMs,
      ttftMs: params.ttftMs ?? null,
      tools: params.tools ?? [],
      status: params.status,
      error: params.error ?? null,
      questionPreview: feedbackText(question),
      feedbackId,
    }).catch(() => null);
  };

  const wantStream = parsed.data.stream !== false;
  if (!wantStream) {
    const t0 = Date.now();
    const result = await runAgentGraph(
      { userId: auth.userId, threadId, surface, question },
      {
        userFirstName: firstName(fullName),
        userFullName: fullName,
        canRunLlm,
        getPlanSnapshot: loadPlanSnapshotForUser,
        pageContext: parsed.data.pageContext ?? null,
        confirmAction: parsed.data.confirmAction ?? null,
        ...(pendingTaskOverride !== undefined ? { pendingTaskOverride } : {}),
      },
    );
    await setThreadPendingTask(threadId, auth.userId, result.pendingTask ?? null).catch(() => {});
    const latencyMs = Date.now() - t0;
    const runId = await persistRun({
      route: result.route,
      layer: result.layer,
      provider: result.provider,
      model: result.model,
      tokensIn: result.tokensIn,
      tokensOut: result.tokensOut,
      estimatedCostUsd: result.estimatedCostUsd,
      latencyMs,
      ttftMs: latencyMs,
      tools: result.toolsUsed,
      status: result.status,
      error: result.error,
      replyText: result.reply,
    });
    return NextResponse.json({
      threadId,
      runId,
      route: result.route,
      layer: result.layer,
      reply: result.reply,
      cards: result.cards,
      actions: result.actions,
      status: result.status,
      offline: result.status === "offline",
      pendingTask: result.pendingTask ?? null,
      pendingConfirm: result.pendingConfirm ?? null,
      planMutated: Boolean(result.planMutated),
    });
  }

  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    async start(controller) {
      const t0 = Date.now();
      let ttftMs: number | null = null;
      const send = (payload: Parameters<typeof formatSseEvent>[0]) => {
        if (ttftMs === null && payload.event === "delta") {
          ttftMs = Date.now() - t0;
        }
        controller.enqueue(encoder.encode(formatSseEvent(payload)));
      };

      try {
        const result = await runAgentGraph(
          { userId: auth.userId, threadId, surface, question },
          {
            userFirstName: firstName(fullName),
            userFullName: fullName,
            canRunLlm,
            getPlanSnapshot: loadPlanSnapshotForUser,
            pageContext: parsed.data.pageContext ?? null,
            confirmAction: parsed.data.confirmAction ?? null,
            ...(pendingTaskOverride !== undefined ? { pendingTaskOverride } : {}),
            onStatus: (stage, label, tool) => {
              send({ event: "status", data: { stage, label, ...(tool ? { tool } : {}) } });
            },
          },
        );
        await setThreadPendingTask(threadId, auth.userId, result.pendingTask ?? null).catch(() => {});

        for (const card of result.cards) {
          send({ event: "card", data: card });
        }
        for (const action of result.actions) {
          send({ event: "action", data: action });
        }
        for (const chunk of splitDeltas(result.reply)) {
          send({ event: "delta", data: { text: chunk } });
        }
        const latencyMs = Date.now() - t0;
        const runId = await persistRun({
          route: result.route,
          layer: result.layer,
          provider: result.provider,
          model: result.model,
          tokensIn: result.tokensIn,
          tokensOut: result.tokensOut,
          estimatedCostUsd: result.estimatedCostUsd,
          latencyMs,
          ttftMs: ttftMs ?? latencyMs,
          tools: result.toolsUsed,
          status: result.status,
          error: result.error,
          replyText: result.reply,
        });
        send({
          event: "done",
          data: {
            threadId,
            runId,
            route: result.route,
            layer: result.layer,
            status: result.status,
            offline: result.status === "offline",
            pendingTask: result.pendingTask ?? null,
            pendingConfirm: result.pendingConfirm ?? null,
            planMutated: Boolean(result.planMutated),
          },
        });
      } catch (err) {
        console.error("[POST /api/agent/chat]", err);
        const msg = err instanceof Error ? err.message : "Erro interno";
        await persistRun({
          route: "graph",
          layer: "error",
          latencyMs: Date.now() - t0,
          status: "error",
          error: msg,
          replyText: "",
        });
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
