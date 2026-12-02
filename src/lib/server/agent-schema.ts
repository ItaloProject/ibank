import sql from "@/lib/db";
import { ensureBotSchema } from "@/lib/bot-schema";
import { missingTables, runDdl } from "@/lib/schema-check";
import { parsePendingTask, type PendingTask } from "@/lib/ai/slots";

let ensured: Promise<void> | null = null;

const AGENT_TABLES = [
  "agent_threads",
  "agent_checkpoints",
  "agent_checkpoint_writes",
  "agent_runs",
];

/** Garante as tabelas do agente no Postgres/Supabase uma vez por processo, sem bloquear se já existirem. */
export function ensureAgentSchema(): Promise<void> {
  ensured ??= (async () => {
    await ensureBotSchema();
    const missing = await missingTables(AGENT_TABLES);
    if (missing.length === 0) return;
    await runDdl(async (tx) => {
      await tx`
        CREATE TABLE IF NOT EXISTS agent_threads (
          thread_id TEXT PRIMARY KEY,
          user_id TEXT NOT NULL,
          surface VARCHAR(24) NOT NULL DEFAULT 'investimentos',
          title TEXT NOT NULL DEFAULT '',
          summary TEXT NOT NULL DEFAULT '',
          pending_task JSONB DEFAULT NULL,
          last_message_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )
      `;
      await tx`CREATE INDEX IF NOT EXISTS agent_threads_user_idx ON agent_threads (user_id, last_message_at DESC)`;

      await tx`
        CREATE TABLE IF NOT EXISTS agent_checkpoints (
          thread_id TEXT NOT NULL REFERENCES agent_threads(thread_id) ON DELETE CASCADE,
          checkpoint_ns TEXT NOT NULL DEFAULT '',
          checkpoint_id TEXT NOT NULL,
          parent_checkpoint_id TEXT DEFAULT NULL,
          checkpoint_type TEXT NOT NULL DEFAULT 'json',
          checkpoint_data TEXT NOT NULL,
          metadata_type TEXT NOT NULL DEFAULT 'json',
          metadata_data TEXT NOT NULL,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          PRIMARY KEY (thread_id, checkpoint_ns, checkpoint_id)
        )
      `;
      await tx`CREATE INDEX IF NOT EXISTS agent_checkpoints_lookup_idx ON agent_checkpoints (thread_id, checkpoint_ns, created_at DESC)`;

      await tx`
        CREATE TABLE IF NOT EXISTS agent_checkpoint_writes (
          thread_id TEXT NOT NULL REFERENCES agent_threads(thread_id) ON DELETE CASCADE,
          checkpoint_ns TEXT NOT NULL DEFAULT '',
          checkpoint_id TEXT NOT NULL,
          task_id TEXT NOT NULL,
          idx INTEGER NOT NULL,
          task_path TEXT NOT NULL DEFAULT '',
          channel TEXT NOT NULL,
          value_type TEXT NOT NULL DEFAULT 'json',
          value_data TEXT NOT NULL,
          PRIMARY KEY (thread_id, checkpoint_ns, checkpoint_id, task_id, idx)
        )
      `;

      await tx`
        CREATE TABLE IF NOT EXISTS agent_runs (
          id BIGSERIAL PRIMARY KEY,
          thread_id TEXT NOT NULL,
          user_id TEXT NOT NULL,
          surface VARCHAR(24) NOT NULL DEFAULT 'investimentos',
          route VARCHAR(24) NOT NULL,
          layer VARCHAR(32) NOT NULL,
          provider VARCHAR(24) DEFAULT NULL,
          model VARCHAR(80) DEFAULT NULL,
          tokens_in INTEGER NOT NULL DEFAULT 0,
          tokens_out INTEGER NOT NULL DEFAULT 0,
          estimated_cost_usd NUMERIC(10, 6) NOT NULL DEFAULT 0,
          latency_ms INTEGER NOT NULL DEFAULT 0,
          ttft_ms INTEGER DEFAULT NULL,
          tools JSONB NOT NULL DEFAULT '[]'::jsonb,
          status VARCHAR(24) NOT NULL DEFAULT 'ok',
          error TEXT DEFAULT NULL,
          question_preview TEXT NOT NULL DEFAULT '',
          feedback_id BIGINT DEFAULT NULL REFERENCES bot_feedback(id) ON DELETE SET NULL,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )
      `;
      await tx`CREATE INDEX IF NOT EXISTS agent_runs_created_idx ON agent_runs (created_at DESC)`;
      await tx`CREATE INDEX IF NOT EXISTS agent_runs_user_idx ON agent_runs (user_id, created_at DESC)`;
      await tx`CREATE INDEX IF NOT EXISTS agent_runs_feedback_idx ON agent_runs (feedback_id) WHERE feedback_id IS NOT NULL`;
    });
  })().catch((err) => {
    ensured = null;
    throw err;
  });
  return ensured;
}

export type AgentThreadOwnership = {
  ok: boolean;
  isNew: boolean;
};

/**
 * Garante que o `threadId` pertence ao usuário autenticado antes de ler/gravar checkpoints.
 * Impede que um usuário acesse ou sobrescreva a thread de outro informando um UUID qualquer.
 */
export async function ensureAgentThread(
  threadId: string,
  userId: string,
  surface: string,
  title = "",
): Promise<AgentThreadOwnership> {
  await ensureAgentSchema();
  const existing = await sql`
    SELECT user_id FROM agent_threads WHERE thread_id = ${threadId} LIMIT 1
  `;
  if (existing.length > 0) {
    if (String(existing[0].user_id) !== userId) {
      return { ok: false, isNew: false };
    }
    await sql`
      UPDATE agent_threads
      SET last_message_at = NOW(), surface = ${surface}
      WHERE thread_id = ${threadId} AND user_id = ${userId}
    `;
    return { ok: true, isNew: false };
  }

  await sql`
    INSERT INTO agent_threads (thread_id, user_id, surface, title)
    VALUES (${threadId}, ${userId}, ${surface}, ${title.slice(0, 120)})
    ON CONFLICT (thread_id) DO NOTHING
  `;
  const after = await sql`SELECT user_id FROM agent_threads WHERE thread_id = ${threadId} LIMIT 1`;
  return { ok: String(after[0]?.user_id) === userId, isNew: true };
}

/** Retorna a última thread de um usuário para uma superfície (para retomar conversa entre dispositivos). */
export async function findLatestAgentThread(
  userId: string,
  surface: string,
): Promise<{ threadId: string; pendingTask: PendingTask | null; lastMessageAt: string } | null> {
  await ensureAgentSchema();
  const rows = await sql`
    SELECT thread_id, pending_task, last_message_at
    FROM agent_threads
    WHERE user_id = ${userId} AND surface = ${surface}
    ORDER BY last_message_at DESC
    LIMIT 1
  `;
  if (rows.length === 0) return null;
  const r = rows[0];
  const pending = parsePendingTask(r.pending_task);
  if (r.pending_task && !pending) {
    // Expirou ou ficou inválido -> limpa automaticamente do banco
    await sql`
      UPDATE agent_threads SET pending_task = NULL WHERE thread_id = ${String(r.thread_id)} AND user_id = ${userId}
    `.catch(() => {});
  }
  return {
    threadId: String(r.thread_id),
    pendingTask: pending,
    lastMessageAt: new Date(r.last_message_at as string | Date).toISOString(),
  };
}

/** Lê a pendência ativa da thread, limpando automaticamente se já tiver expirado. */
export async function getThreadPendingTask(threadId: string, userId: string): Promise<PendingTask | null> {
  await ensureAgentSchema();
  const rows = await sql`
    SELECT pending_task FROM agent_threads WHERE thread_id = ${threadId} AND user_id = ${userId} LIMIT 1
  `;
  const raw = rows[0]?.pending_task;
  if (!raw) return null;
  const valid = parsePendingTask(raw);
  if (!valid) {
    await sql`UPDATE agent_threads SET pending_task = NULL WHERE thread_id = ${threadId} AND user_id = ${userId}`.catch(
      () => {},
    );
    return null;
  }
  return valid;
}

/** Persiste ou limpa `pending_task` em `agent_threads` para consulta rápida entre telas/dispositivos. */
export async function setThreadPendingTask(
  threadId: string,
  userId: string,
  task: PendingTask | null,
): Promise<void> {
  await ensureAgentSchema();
  await sql`
    UPDATE agent_threads
    SET pending_task = ${task ? sql.json(task) : null}
    WHERE thread_id = ${threadId} AND user_id = ${userId}
  `;
}

/** Lê uma thread específica somente se pertencer ao usuário autenticado. */
export async function getAgentThreadForUser(
  threadId: string,
  userId: string,
): Promise<{ threadId: string; surface: string; pendingTask: PendingTask | null; lastMessageAt: string } | null> {
  await ensureAgentSchema();
  const rows = await sql`
    SELECT thread_id, surface, pending_task, last_message_at
    FROM agent_threads
    WHERE thread_id = ${threadId} AND user_id = ${userId}
    LIMIT 1
  `;
  if (rows.length === 0) return null;
  const r = rows[0];
  const pending = parsePendingTask(r.pending_task);
  if (r.pending_task && !pending) {
    await sql`
      UPDATE agent_threads SET pending_task = NULL WHERE thread_id = ${threadId} AND user_id = ${userId}
    `.catch(() => {});
  }
  return {
    threadId: String(r.thread_id),
    surface: String(r.surface),
    pendingTask: pending,
    lastMessageAt: new Date(r.last_message_at as string | Date).toISOString(),
  };
}

/** Apaga a thread do usuário (inclusive checkpoints em cascata) ao limpar a conversa. */
export async function deleteAgentThread(threadId: string, userId: string): Promise<boolean> {
  await ensureAgentSchema();
  const rows = await sql`
    DELETE FROM agent_threads WHERE thread_id = ${threadId} AND user_id = ${userId} RETURNING thread_id
  `;
  return rows.length > 0;
}

export type RecordAgentRunInput = {
  threadId: string;
  userId: string;
  surface: string;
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
  questionPreview: string;
  feedbackId?: number | null;
};

/** Grava uma execução do agente em `agent_runs` e devolve o ID gerado. */
export async function recordAgentRun(input: RecordAgentRunInput): Promise<number | null> {
  await ensureAgentSchema();
  const rows = await sql`
    INSERT INTO agent_runs (
      thread_id, user_id, surface, route, layer, provider, model,
      tokens_in, tokens_out, estimated_cost_usd, latency_ms, ttft_ms,
      tools, status, error, question_preview, feedback_id
    )
    VALUES (
      ${input.threadId},
      ${input.userId},
      ${input.surface},
      ${input.route},
      ${input.layer},
      ${input.provider ?? null},
      ${input.model ?? null},
      ${Math.max(0, Math.round(input.tokensIn ?? 0))},
      ${Math.max(0, Math.round(input.tokensOut ?? 0))},
      ${Number(input.estimatedCostUsd ?? 0)},
      ${Math.max(0, Math.round(input.latencyMs))},
      ${input.ttftMs != null ? Math.max(0, Math.round(input.ttftMs)) : null},
      ${JSON.stringify(input.tools ?? [])}::jsonb,
      ${input.status},
      ${input.error ? String(input.error).slice(0, 400) : null},
      ${String(input.questionPreview ?? "").slice(0, 300)},
      ${input.feedbackId ?? null}
    )
    RETURNING id
  `;
  return rows[0]?.id != null ? Number(rows[0].id) : null;
}

/** Vincula um feedback existente (`bot_feedback.id`) a um run do próprio usuário. */
export async function linkAgentRunFeedback(runId: number, userId: string, feedbackId: number): Promise<boolean> {
  await ensureAgentSchema();
  const rows = await sql`
    UPDATE agent_runs
    SET feedback_id = ${feedbackId}
    WHERE id = ${runId} AND user_id = ${userId}
    RETURNING id
  `;
  return rows.length > 0;
}
