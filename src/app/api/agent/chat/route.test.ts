import { NextResponse } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  requireBotUser: vi.fn(),
  limitar: vi.fn(),
  consumeDailyQuota: vi.fn(),
  ensureAgentThread: vi.fn(),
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
}));

vi.mock("@/lib/server/agent-schema", () => ({
  ensureAgentThread: mocks.ensureAgentThread,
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
    mocks.ensureAgentThread.mockResolvedValue({ ok: true, isNew: true });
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
  });
});
