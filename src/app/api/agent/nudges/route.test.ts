import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextResponse } from "next/server";

const {
  mockRequireBotUser,
  mockGetPrefs,
  mockSetPrefs,
  mockListHistory,
  mockRecordNudge,
  mockUpdateStatus,
  mockGetSnapshot,
  mockLoadPlan,
} = vi.hoisted(() => ({
  mockRequireBotUser: vi.fn(),
  mockGetPrefs: vi.fn(),
  mockSetPrefs: vi.fn(),
  mockListHistory: vi.fn(),
  mockRecordNudge: vi.fn(),
  mockUpdateStatus: vi.fn(),
  mockGetSnapshot: vi.fn(),
  mockLoadPlan: vi.fn(),
}));

vi.mock("@/lib/server/bot-auth", () => ({
  requireBotUser: mockRequireBotUser,
}));

vi.mock("@/lib/server/nudges-schema", () => ({
  getUserNudgePreferences: mockGetPrefs,
  setUserNudgePreferences: mockSetPrefs,
  listRecentUserNudges: mockListHistory,
  recordUserNudge: mockRecordNudge,
  updateNudgeStatus: mockUpdateStatus,
}));

vi.mock("@/lib/server/portfolio-snapshot", () => ({
  getCachedSnapshot: mockGetSnapshot,
}));

vi.mock("@/lib/server/plan-agent-actions", () => ({
  loadPlanSnapshotForUser: mockLoadPlan,
}));

import { GET, POST } from "./route";

describe("/api/agent/nudges", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    delete process.env.MUVO_NUDGES_ENABLED;
    mockRequireBotUser.mockResolvedValue({ userId: "user-1", plan: "pro" });
    mockGetPrefs.mockResolvedValue({
      userId: "user-1",
      optOutAll: false,
      disabledCategories: [],
      updatedAt: "2026-04-15T00:00:00Z",
    });
    mockListHistory.mockResolvedValue([]);
    mockRecordNudge.mockResolvedValue(42);
    mockUpdateStatus.mockResolvedValue(true);
    mockSetPrefs.mockResolvedValue({
      userId: "user-1",
      optOutAll: true,
      disabledCategories: [],
      updatedAt: "2026-04-15T00:00:00Z",
    });
    mockGetSnapshot.mockResolvedValue({
      turbos: [{ nome: "Mercado Pago", saldo: 9800, teto: 10000 }],
      alerts: [],
    });
    mockLoadPlan.mockResolvedValue({ salary: 5000, items: [{ planned: 3000, actual: 3000 }] });
  });

  it("retorna 403 quando requireBotUser bloqueia", async () => {
    mockRequireBotUser.mockResolvedValueOnce(
      NextResponse.json({ error: "Acesso exclusivo Pro" }, { status: 403 }),
    );
    const res = await GET(new Request("http://localhost/api/agent/nudges"));
    expect(res.status).toBe(403);
  });

  it("GET retorna enabled: false e nudges: [] quando flag está desligada (padrão)", async () => {
    const res = await GET(new Request("http://localhost/api/agent/nudges?month=2026-04"));
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.enabled).toBe(false);
    expect(json.nudges).toEqual([]);
    expect(mockRecordNudge).not.toHaveBeenCalled();
  });

  it("GET avalia, aplica política e grava no máximo 1 nudge quando flag está ligada", async () => {
    process.env.MUVO_NUDGES_ENABLED = "1";
    const res = await GET(new Request("http://localhost/api/agent/nudges?month=2026-04"));
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.enabled).toBe(true);
    expect(json.nudges).toHaveLength(1);
    expect(json.nudges[0].category).toBe("turbo_ceiling");
    expect(mockRecordNudge).toHaveBeenCalledTimes(1);
  });

  it("POST registra opt_out_all mesmo com flag de disparo desligada", async () => {
    const res = await POST(
      new Request("http://localhost/api/agent/nudges", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "opt_out_all" }),
      }),
    );
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.ok).toBe(true);
    expect(mockSetPrefs).toHaveBeenCalledWith("user-1", { optOutAll: true });
  });

  it("POST registra dismissed em user_nudges_log", async () => {
    const res = await POST(
      new Request("http://localhost/api/agent/nudges", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "dismissed", nudgeId: 42 }),
      }),
    );
    expect(res.status).toBe(200);
    expect(mockUpdateStatus).toHaveBeenCalledWith(42, "user-1", "dismissed");
  });
});
