import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import { z } from "zod";
import { PostgresCheckpointSaver } from "@/lib/ai/checkpointer";
import { buildLegacyPendingMigration, parsePendingTask } from "@/lib/ai/slots";
import {
  deleteAgentThread,
  ensureAgentThread,
  findLatestAgentThread,
  getAgentThreadForUser,
  getThreadPendingTask,
  setThreadPendingTask,
} from "@/lib/server/agent-schema";
import { requireBotUser } from "@/lib/server/bot-auth";

export const dynamic = "force-dynamic";

const SurfaceSchema = z.enum(["investimentos", "planejamento", "whatsapp", "voz"]);

const MigrateBodySchema = z.object({
  surface: SurfaceSchema.default("planejamento"),
  threadId: z.string().trim().min(4).max(120).optional(),
  month: z.string().regex(/^\d{4}-\d{2}$/).optional(),
  legacyPending: z.unknown().optional(),
});

async function loadCheckpointMessages(threadId: string): Promise<{ role: "user" | "assistant"; content: string; ts?: string }[]> {
  try {
    const saver = new PostgresCheckpointSaver();
    const tuple = await saver.getTuple({ configurable: { thread_id: threadId } });
    const raw = (tuple?.checkpoint?.channel_values as { messages?: unknown } | undefined)?.messages;
    if (!Array.isArray(raw)) return [];
    return raw
      .filter(
        (m): m is { role: "user" | "assistant"; content: string; ts?: string } =>
          Boolean(m) &&
          typeof m === "object" &&
          ((m as { role?: unknown }).role === "user" || (m as { role?: unknown }).role === "assistant") &&
          typeof (m as { content?: unknown }).content === "string",
      )
      .slice(-20);
  } catch {
    return [];
  }
}

export async function GET(request: Request) {
  const auth = await requireBotUser();
  if (auth instanceof NextResponse) return auth;

  const url = new URL(request.url);
  const surfaceRaw = url.searchParams.get("surface") ?? "investimentos";
  const surfaceParsed = SurfaceSchema.safeParse(surfaceRaw);
  const surface = surfaceParsed.success ? surfaceParsed.data : "investimentos";
  const threadIdParam = url.searchParams.get("threadId")?.trim();

  if (threadIdParam) {
    const found = await getAgentThreadForUser(threadIdParam, auth.userId);
    if (!found) {
      return NextResponse.json({ error: "Thread não encontrada." }, { status: 404 });
    }
    const messages = await loadCheckpointMessages(found.threadId);
    return NextResponse.json({
      threadId: found.threadId,
      surface: found.surface,
      pendingTask: found.pendingTask,
      lastMessageAt: found.lastMessageAt,
      messages,
    });
  }

  const latest = await findLatestAgentThread(auth.userId, surface);
  if (!latest) {
    return NextResponse.json({
      threadId: null,
      surface,
      pendingTask: null,
      lastMessageAt: null,
      messages: [],
    });
  }

  const messages = await loadCheckpointMessages(latest.threadId);
  return NextResponse.json({
    threadId: latest.threadId,
    surface,
    pendingTask: latest.pendingTask,
    lastMessageAt: latest.lastMessageAt,
    messages,
  });
}

export async function POST(request: Request) {
  const auth = await requireBotUser();
  if (auth instanceof NextResponse) return auth;

  const rawBody = await request.json().catch(() => null);
  const parsed = MigrateBodySchema.safeParse(rawBody);
  if (!parsed.success) {
    return NextResponse.json({ error: "Requisição inválida." }, { status: 400 });
  }

  const surface = parsed.data.surface;
  const threadId = parsed.data.threadId ?? randomUUID();
  const ownership = await ensureAgentThread(threadId, auth.userId, surface, "Sessão migrada");
  if (!ownership.ok) {
    return NextResponse.json({ error: "Thread não encontrada ou sem permissão." }, { status: 403 });
  }

  const existingPending = await getThreadPendingTask(threadId, auth.userId);
  let migrated = false;
  let pendingTask = existingPending;

  if (!existingPending && parsed.data.legacyPending != null) {
    const converted =
      parsePendingTask(parsed.data.legacyPending) ??
      buildLegacyPendingMigration(parsed.data.legacyPending, {
        month: parsed.data.month ?? new Date().toISOString().slice(0, 7),
        surface,
      });
    if (converted) {
      await setThreadPendingTask(threadId, auth.userId, converted);
      pendingTask = converted;
      migrated = true;
    }
  }

  return NextResponse.json({ threadId, surface, pendingTask, migrated });
}

export async function DELETE(request: Request) {
  const auth = await requireBotUser();
  if (auth instanceof NextResponse) return auth;

  const url = new URL(request.url);
  const threadId = url.searchParams.get("threadId")?.trim();
  if (!threadId) {
    return NextResponse.json({ error: "Informe threadId." }, { status: 400 });
  }

  const deleted = await deleteAgentThread(threadId, auth.userId);
  if (!deleted) {
    return NextResponse.json({ error: "Thread não encontrada." }, { status: 404 });
  }
  return NextResponse.json({ ok: true, threadId });
}
