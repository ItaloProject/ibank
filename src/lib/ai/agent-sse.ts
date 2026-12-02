/**
 * Contrato único de eventos SSE do endpoint `POST /api/agent/chat`.
 * Consumido pela web (`ibank`) e pelos apps nativos (`muvo-android` / iOS).
 */

export type AgentSurface = "investimentos" | "planejamento" | "whatsapp" | "voz";

export type AgentStatusStage = "routing" | "deterministic" | "thinking" | "tool" | "validating";

export type AgentCard = {
  id: string;
  kind: "simulation" | "plan_action" | "deep_link" | "market";
  title: string;
  value?: string;
  lines?: { label: string; value: string }[];
  note?: string;
};

export type AgentAction = {
  label: string;
  kind: "navigate" | "confirm" | "chip";
  href?: string;
  payload?: Record<string, unknown>;
};

export type AgentSseEvent =
  | { event: "status"; data: { stage: AgentStatusStage; label: string; tool?: string } }
  | { event: "delta"; data: { text: string } }
  | { event: "card"; data: AgentCard }
  | { event: "action"; data: AgentAction }
  | {
      event: "done";
      data: {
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
    }
  | { event: "error"; data: { error: string } };

export function formatSseEvent(ev: AgentSseEvent): string {
  return `event: ${ev.event}\ndata: ${JSON.stringify(ev.data)}\n\n`;
}
