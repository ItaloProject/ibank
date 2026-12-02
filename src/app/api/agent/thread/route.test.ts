import { NextResponse } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  requireBotUser: vi.fn(),
  ensureAgentThread: vi.fn(),
  findLatestAgentThread: vi.fn(),
  getAgentThreadForUser: vi.fn(),
  getThreadPendingTask: vi.fn(),
  setThreadPendingTask: vi.fn(),
  deleteAgentThread: vi.fn(),
  getTuple: vi.fn(),
}));

vi.mock("@/lib/server/bot-auth", () => ({
  requireBotUser: mocks.requireBotUser,
}));

vi.mock("@/lib/server/agent-schema", () => ({
  ensureAgentThread: mocks.ensureAgentThread,
  findLatestAgentThread: mocks.findLatestAgentThread,
  getAgentThreadForUser: mocks.getAgentThreadForUser,
  getThreadPendingTask: mocks.getThreadPendingTask,
  setThreadPendingTask: mocks.setThreadPendingTask,
  deleteAgentThread: mocks.deleteAgentThread,
}));

vi.mock("@/lib/ai/checkpointer", () => ({
  PostgresCheckpointSaver: class {
    getTuple = mocks.getTuple;
  },
}));

import { DELETE, GET, POST } from "./route";

describe("/api/agent/thread", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.requireBotUser.mockResolvedValue({ userId: "u-1" });
    mocks.getTuple.mockResolvedValue(undefined);
  });

  it("GET retorna última thread da superfície e mensagens do checkpoint", async () => {
    mocks.findLatestAgentThread.mockResolvedValueOnce({
      threadId: "th-planej-1",
      pendingTask: null,
      lastMessageAt: "2026-12-02T12:00:00.000Z",
    });
    mocks.getTuple.mockResolvedValueOnce({
      checkpoint: {
        channel_values: {
          messages: [
            { role: "user", content: "quanto sobra?" },
            { role: "assistant", content: "Sobram R$ 1.200,00." },
          ],
        },
      },
    });

    const res = await GET(new Request("http://localhost/api/agent/thread?surface=planejamento"));
    expect(res.status).toBe(200);
    const json = (await res.json()) as { threadId: string; messages: unknown[] };
    expect(json.threadId).toBe("th-planej-1");
    expect(json.messages).toHaveLength(2);
  });

  it("POST migra legacyPending do localStorage para pending_task em agent_threads", async () => {
    mocks.ensureAgentThread.mockResolvedValueOnce({ ok: true, isNew: true });
    mocks.getThreadPendingTask.mockResolvedValueOnce(null);
    mocks.setThreadPendingTask.mockResolvedValueOnce(undefined);

    const res = await POST(
      new Request("http://localhost/api/agent/thread", {
        method: "POST",
        body: JSON.stringify({
          surface: "planejamento",
          threadId: "th-mig-1",
          month: "2026-12",
          legacyPending: { kind: "itemValue", name: "Netflix", group: "Lazer" },
        }),
      }),
    );
    expect(res.status).toBe(200);
    const json = (await res.json()) as { migrated: boolean; pendingTask: { taskType: string } };
    expect(json.migrated).toBe(true);
    expect(json.pendingTask.taskType).toBe("create_plan_item");
    expect(mocks.setThreadPendingTask).toHaveBeenCalledTimes(1);
  });

  it("DELETE remove thread do usuário e bloqueia se não encontrada", async () => {
    mocks.deleteAgentThread.mockResolvedValueOnce(false);
    const res404 = await DELETE(new Request("http://localhost/api/agent/thread?threadId=th-x", { method: "DELETE" }));
    expect(res404.status).toBe(404);

    mocks.deleteAgentThread.mockResolvedValueOnce(true);
    const res200 = await DELETE(new Request("http://localhost/api/agent/thread?threadId=th-1", { method: "DELETE" }));
    expect(res200.status).toBe(200);
  });

  it("respeita auth quando requireBotUser devolve 403", async () => {
    mocks.requireBotUser.mockResolvedValueOnce(NextResponse.json({ error: "negado" }, { status: 403 }));
    const res = await GET(new Request("http://localhost/api/agent/thread"));
    expect(res.status).toBe(403);
  });
});
