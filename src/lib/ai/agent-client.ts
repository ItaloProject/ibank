import type { AgentAction, AgentCard, AgentStatusStage, AgentSurface } from "@/lib/ai/agent-sse";

/**
 * Flag pública de rollout no frontend.
 * Mantida DESLIGADA por padrão para preservar 100% do comportamento determinístico atual
 * até o go-live controlado.
 */
export function isUnifiedAgentEnabled(): boolean {
  const flag = process.env.NEXT_PUBLIC_MUVO_AGENT_ENABLED;
  return flag === "1" || flag === "true";
}

export type AgentDonePayload = {
  threadId: string;
  runId?: number | null;
  route: "deterministic" | "graph" | "blocked";
  layer: string;
  status: "ok" | "offline" | "error" | "interrupt";
  offline: boolean;
  pendingTask?: unknown;
  pendingConfirm?: { actionId: string; title: string; summary: string } | null;
  planMutated?: boolean;
};

export type StreamAgentChatParams = {
  message?: string;
  messages?: { role: "user" | "assistant"; content: string }[];
  threadId?: string;
  surface: AgentSurface;
  pageContext?: Record<string, unknown>;
  confirmAction?: { approved: boolean; actionId?: string };
  discardPending?: boolean;
  signal?: AbortSignal;
  onStatus?: (status: { stage: AgentStatusStage; label: string; tool?: string }) => void;
  onCard?: (card: AgentCard) => void;
  onAction?: (action: AgentAction) => void;
  onDelta?: (chunk: string, accumulated: string) => void;
};

export type StreamAgentChatResult = {
  reply: string;
  cards: AgentCard[];
  actions: AgentAction[];
  done: AgentDonePayload | null;
};

export async function streamAgentChat(params: StreamAgentChatParams): Promise<StreamAgentChatResult> {
  const res = await fetch("/api/agent/chat", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    signal: params.signal,
    body: JSON.stringify({
      ...(params.message ? { message: params.message } : {}),
      ...(params.messages ? { messages: params.messages } : {}),
      ...(params.threadId ? { threadId: params.threadId } : {}),
      surface: params.surface,
      ...(params.pageContext ? { pageContext: params.pageContext } : {}),
      ...(params.confirmAction ? { confirmAction: params.confirmAction } : {}),
      ...(params.discardPending ? { discardPending: true } : {}),
      stream: true,
    }),
  });

  if (!res.ok) {
    const errBody = (await res.json().catch(() => null)) as { error?: string } | null;
    throw new Error(errBody?.error ?? "Não consegui consultar o assistente agora.");
  }

  if (!res.body) {
    throw new Error("Resposta vazia do servidor.");
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let reply = "";
  const cards: AgentCard[] = [];
  const actions: AgentAction[] = [];
  let done: AgentDonePayload | null = null;

  const processEventBlock = (block: string) => {
    const lines = block.split("\n");
    let eventName = "";
    const dataLines: string[] = [];
    for (const line of lines) {
      if (line.startsWith("event:")) eventName = line.slice(6).trim();
      else if (line.startsWith("data:")) dataLines.push(line.slice(5).trim());
    }
    if (!eventName || dataLines.length === 0) return;
    const rawJson = dataLines.join("\n");
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(rawJson) as Record<string, unknown>;
    } catch {
      return;
    }

    if (eventName === "status") {
      params.onStatus?.(parsed as { stage: AgentStatusStage; label: string; tool?: string });
    } else if (eventName === "card") {
      const card = parsed as unknown as AgentCard;
      cards.push(card);
      params.onCard?.(card);
    } else if (eventName === "action") {
      const action = parsed as unknown as AgentAction;
      actions.push(action);
      params.onAction?.(action);
    } else if (eventName === "delta") {
      const text = typeof parsed.text === "string" ? parsed.text : "";
      if (text) {
        reply += text;
        params.onDelta?.(text, reply);
      }
    } else if (eventName === "done") {
      done = parsed as unknown as AgentDonePayload;
    } else if (eventName === "error") {
      const msg = typeof parsed.error === "string" ? parsed.error : "Erro ao processar resposta.";
      throw new Error(msg);
    }
  };

  while (true) {
    const { value, done: streamDone } = await reader.read();
    if (streamDone) break;
    buffer += decoder.decode(value, { stream: true });
    let idx = buffer.indexOf("\n\n");
    while (idx !== -1) {
      const block = buffer.slice(0, idx).trim();
      buffer = buffer.slice(idx + 2);
      if (block) processEventBlock(block);
      idx = buffer.indexOf("\n\n");
    }
  }
  if (buffer.trim()) {
    processEventBlock(buffer.trim());
  }

  return { reply, cards, actions, done };
}

export async function fetchAgentThread(surface: AgentSurface, threadId?: string) {
  const qs = new URLSearchParams({ surface });
  if (threadId) qs.set("threadId", threadId);
  const res = await fetch(`/api/agent/thread?${qs.toString()}`);
  if (!res.ok) return null;
  return (await res.json()) as {
    threadId: string | null;
    surface: AgentSurface;
    pendingTask: unknown;
    messages: { role: "user" | "assistant"; content: string; ts?: string }[];
  };
}

export async function migrateLegacyStorageThread(params: {
  surface: AgentSurface;
  threadId?: string;
  month?: string;
  legacyPending?: unknown;
  migrationFlagKey: string;
}): Promise<{ threadId: string | null; pendingTask: unknown; migrated: boolean }> {
  if (typeof window === "undefined") {
    return { threadId: params.threadId ?? null, pendingTask: null, migrated: false };
  }
  try {
    if (localStorage.getItem(params.migrationFlagKey) === "1" && params.threadId) {
      return { threadId: params.threadId, pendingTask: null, migrated: false };
    }
    const res = await fetch("/api/agent/thread", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        surface: params.surface,
        ...(params.threadId ? { threadId: params.threadId } : {}),
        ...(params.month ? { month: params.month } : {}),
        ...(params.legacyPending != null ? { legacyPending: params.legacyPending } : {}),
      }),
    });
    if (!res.ok) return { threadId: params.threadId ?? null, pendingTask: null, migrated: false };
    const data = (await res.json()) as { threadId: string; pendingTask: unknown; migrated: boolean };
    localStorage.setItem(params.migrationFlagKey, "1");
    return data;
  } catch {
    return { threadId: params.threadId ?? null, pendingTask: null, migrated: false };
  }
}

export async function deleteAgentThreadRemote(threadId: string): Promise<void> {
  try {
    await fetch(`/api/agent/thread?threadId=${encodeURIComponent(threadId)}`, { method: "DELETE" });
  } catch {
    // ignore
  }
}
