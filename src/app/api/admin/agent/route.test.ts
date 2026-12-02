import { NextResponse } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  requireAdmin: vi.fn(),
  ensureAgentSchema: vi.fn(),
  sql: vi.fn(),
}));

vi.mock("@/lib/auth", () => ({
  requireAdmin: mocks.requireAdmin,
}));

vi.mock("@/lib/server/agent-schema", () => ({
  ensureAgentSchema: mocks.ensureAgentSchema,
}));

vi.mock("@/lib/db", () => ({
  default: mocks.sql,
}));

import { GET } from "./route";

describe("GET /api/admin/agent", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.requireAdmin.mockResolvedValue({ userId: "admin-1", isAdmin: true });
    mocks.ensureAgentSchema.mockResolvedValue(undefined);
  });

  it("recusa não-admin com 403", async () => {
    mocks.requireAdmin.mockResolvedValueOnce(NextResponse.json({ error: "Acesso negado" }, { status: 403 }));
    const res = await GET();
    expect(res.status).toBe(403);
  });

  it("retorna métricas agregadas, camadas, topTools e runs com userId mascarado", async () => {
    mocks.sql
      .mockResolvedValueOnce([
        {
          total_runs: 12,
          deterministic_runs: 10,
          graph_runs: 2,
          offline_runs: 1,
          error_runs: 0,
          avg_latency_ms: 84,
          tokens_in: 1500,
          tokens_out: 400,
          total_cost_usd: 0.0042,
          feedback_up: 3,
          feedback_down: 1,
          feedback_unanswered: 1,
        },
      ])
      .mockResolvedValueOnce([{ layer: "carteira", count: 6 }])
      .mockResolvedValueOnce([{ name: "load_user_snapshot", calls: 2, failures: 0 }])
      .mockResolvedValueOnce([
        {
          id: 55,
          thread_id: "th-abc",
          user_id: "user-998877",
          surface: "investimentos",
          route: "graph",
          layer: "llm",
          provider: "anthropic",
          model: "claude-3-5-haiku-latest",
          tokens_in: 750,
          tokens_out: 200,
          estimated_cost_usd: 0.0021,
          latency_ms: 420,
          ttft_ms: 190,
          tools: [{ name: "load_user_snapshot", ok: true, durationMs: 25, risk: "read" }],
          status: "ok",
          error: null,
          question_preview: "como está minha reserva?",
          feedback_id: 10,
          feedback_kind: "up",
          created_at: "2026-12-02T18:00:00.000Z",
        },
      ]);

    const res = await GET();
    expect(res.status).toBe(200);
    const json = (await res.json()) as {
      resumo30d: { totalRuns: number; totalCostUsd: number; feedbackUp: number };
      porCamada: Array<{ layer: string; count: number }>;
      topTools: Array<{ name: string; calls: number }>;
      recentes: Array<{ userMasked: string; feedbackKind: string }>;
    };
    expect(json.resumo30d.totalRuns).toBe(12);
    expect(json.resumo30d.totalCostUsd).toBeCloseTo(0.0042);
    expect(json.resumo30d.feedbackUp).toBe(3);
    expect(json.porCamada).toEqual([{ layer: "carteira", count: 6 }]);
    expect(json.topTools).toEqual([{ name: "load_user_snapshot", calls: 2, failures: 0 }]);
    expect(json.recentes[0].userMasked).toBe("us***77");
    expect(json.recentes[0].feedbackKind).toBe("up");
  });
});
