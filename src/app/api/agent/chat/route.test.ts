import { NextResponse } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  requireBotUser: vi.fn(),
  limitar: vi.fn(),
  consumeDailyQuota: vi.fn(),
  recordBotFeedback: vi.fn(),
  ensureAgentThread: vi.fn(),
  recordAgentRun: vi.fn(),
  setThreadPendingTask: vi.fn(),
  loadPlanSnapshotForUser: vi.fn(),
  runAgentGraph: vi.fn(),
  sql: vi.fn(),
}));

vi.mock("@/lib/server/bot-auth", () => ({
  requireBotUser: mocks.requireBotUser,
}));

vi.mock("@/lib/rate-limit", () => ({
  limitar: mocks.limitar,
}));

vi.mock("@/lib/bot-schema", () => ({
  consumeDailyQuota: mocks.consumeDailyQuota,
  recordBotFeedback: mocks.recordBotFeedback,
}));

vi.mock("@/lib/server/agent-schema", () => ({
  ensureAgentThread: mocks.ensureAgentThread,
  recordAgentRun: mocks.recordAgentRun,
  setThreadPendingTask: mocks.setThreadPendingTask,
}));

vi.mock("@/lib/server/plan-agent-actions", () => ({
  loadPlanSnapshotForUser: mocks.loadPlanSnapshotForUser,
}));

vi.mock("@/lib/ai/agent-graph", () => ({
  runAgentGraph: mocks.runAgentGraph,
}));

vi.mock("@/lib/db", () => ({
  default: mocks.sql,
}));

import { POST } from "./route";

describe("POST /api/agent/chat", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.requireBotUser.mockResolvedValue({
      userId: "u-1",
      quotas: { botMessagesPerDay: 60, marketSearchesPerDay: 10, aiTurnsPerDay: 40 },
    });
    mocks.limitar.mockResolvedValue({ ok: true, retryAfter: 0 });
    mocks.consumeDailyQuota.mockResolvedValue(true);
    mocks.recordBotFeedback.mockResolvedValue(77);
    mocks.ensureAgentThread.mockResolvedValue({ ok: true, isNew: true });
    mocks.recordAgentRun.mockResolvedValue(91);
    mocks.setThreadPendingTask.mockResolvedValue(undefined);
    mocks.sql.mockResolvedValue([{ name: "Maria Oliveira" }]);
  });

  it("bloqueia planos sem bot com 403", async () => {
    mocks.requireBotUser.mockResolvedValueOnce(
      NextResponse.json({ error: "Assine o plano Completo", code: "UPGRADE_REQUIRED" }, { status: 403 }),
    );
    const req = new Request("http://localhost/api/agent/chat", {
      method: "POST",
      body: JSON.stringify({ message: "oi" }),
    });
    const res = await POST(req);
    expect(res.status).toBe(403);
  });

  it("bloqueia acesso a threadId de outro usuário com 403", async () => {
    mocks.ensureAgentThread.mockResolvedValueOnce({ ok: false, isNew: false });
    const req = new Request("http://localhost/api/agent/chat", {
      method: "POST",
      body: JSON.stringify({ message: "oi", threadId: "thread-alheia" }),
    });
    const res = await POST(req);
    expect(res.status).toBe(403);
  });

  it("retorna stream SSE com status, card, action, delta e done", async () => {
    mocks.runAgentGraph.mockImplementationOnce(async (_in, deps) => {
      deps.onStatus?.("routing", "Analisando sua pergunta...");
      deps.onStatus?.("deterministic", "Respondendo...");
      return {
        route: "deterministic",
        layer: "calculo",
        reply: "Seu rendimento estimado é R$ 100,00.",
        cards: [{ id: "c1", kind: "simulation", title: "Simulação", value: "R$ 100,00" }],
        actions: [{ label: "Ver mais", kind: "chip" }],
        toolsUsed: [],
        tokensIn: 0,
        tokensOut: 0,
        provider: null,
        model: null,
        estimatedCostUsd: 0,
        status: "ok",
        error: null,
        messages: [],
      };
    });

    const req = new Request("http://localhost/api/agent/chat", {
      method: "POST",
      body: JSON.stringify({ message: "quanto rende 1000 no CDI?", threadId: "th-1234" }),
    });
    const res = await POST(req);

    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/event-stream");
    const body = await res.text();
    expect(body).toContain("event: status");
    expect(body).toContain("event: card");
    expect(body).toContain("event: action");
    expect(body).toContain("event: delta");
    expect(body).toContain("event: done");
    expect(body).toContain('"threadId":"th-1234"');
    expect(body).toContain('"runId":91');
    expect(mocks.recordAgentRun).toHaveBeenCalledWith(
      expect.objectContaining({
        threadId: "th-1234",
        userId: "u-1",
        route: "deterministic",
        layer: "calculo",
        status: "ok",
        feedbackId: null,
      }),
    );
  });

  it("registra sem_resposta em bot_feedback e vincula no agent_run quando offline_fallback", async () => {
    mocks.runAgentGraph.mockResolvedValueOnce({
      route: "graph",
      layer: "offline_fallback",
      reply: "Modo IA ainda não habilitado.",
      cards: [],
      actions: [],
      toolsUsed: [],
      tokensIn: 0,
      tokensOut: 0,
      provider: null,
      model: null,
      estimatedCostUsd: 0,
      status: "offline",
      error: null,
      messages: [],
    });

    const req = new Request("http://localhost/api/agent/chat", {
      method: "POST",
      body: JSON.stringify({ message: "explica imposto sobre ganho de capital", threadId: "th-off", stream: false }),
    });
    const res = await POST(req);
    expect(res.status).toBe(200);
    const json = (await res.json()) as { runId: number; offline: boolean };
    expect(json.runId).toBe(91);
    expect(json.offline).toBe(true);
    expect(mocks.recordBotFeedback).toHaveBeenCalledWith(
      "u-1",
      "sem_resposta",
      expect.stringContaining("explica imposto"),
      expect.stringContaining("Modo IA"),
    );
    expect(mocks.recordAgentRun).toHaveBeenCalledWith(
      expect.objectContaining({
        feedbackId: 77,
        status: "offline",
        layer: "offline_fallback",
      }),
    );
  });

  it("aceita confirmAction sem message e propaga pendingConfirm e planMutated no done", async () => {
    mocks.runAgentGraph.mockResolvedValueOnce({
      route: "deterministic",
      layer: "genie_confirm",
      reply: "Pronto! Netflix (R$ 55,00) adicionado.",
      cards: [{ id: "c-ok", kind: "plan_action", title: "Netflix adicionado" }],
      actions: [],
      toolsUsed: [{ name: "create_plan_item", risk: "write_confirm", ok: true, durationMs: 12 }],
      tokensIn: 0,
      tokensOut: 0,
      provider: null,
      model: null,
      estimatedCostUsd: 0,
      status: "ok",
      error: null,
      messages: [],
      pendingTask: null,
      pendingConfirm: null,
      planMutated: true,
    });

    const req = new Request("http://localhost/api/agent/chat", {
      method: "POST",
      body: JSON.stringify({
        surface: "planejamento",
        threadId: "th-conf",
        confirmAction: { approved: true, actionId: "act-1" },
        pageContext: { month: "2026-12" },
        stream: false,
      }),
    });
    const res = await POST(req);
    expect(res.status).toBe(200);
    const json = (await res.json()) as { status: string; planMutated: boolean };
    expect(json.status).toBe("ok");
    expect(json.planMutated).toBe(true);
    expect(mocks.runAgentGraph).toHaveBeenCalledWith(
      expect.objectContaining({ surface: "planejamento", threadId: "th-conf" }),
      expect.objectContaining({
        confirmAction: { approved: true, actionId: "act-1" },
        pageContext: { month: "2026-12" },
      }),
    );
  });
});
