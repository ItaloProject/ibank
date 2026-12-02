import { describe, expect, it, vi } from "vitest";
import { runAgentGraph } from "./agent-graph";
import { createMemoryCheckpointStore, PostgresCheckpointSaver } from "./checkpointer";
import type { UserSnapshot } from "@/lib/server/portfolio-snapshot";

const mockRates = async () => ({
  cdiAnual: 12.25,
  selicAnual: 12.25,
  ipca12m: 4.5,
  updatedAt: "2026-12-01T12:00:00Z",
  source: "bcb" as const,
});

const mockSnapshot = async (userId: string): Promise<UserSnapshot> => ({
  userId,
  nome: "João da Silva",
  profile: "moderado",
  profileDefinido: true,
  metaRenda: 5000,
  aporte: 1000,
  aporteOrigem: "padrao",
  gastoMensal: 4000,
  portfolio: null,
  plan: null,
  holdings: [],
  turbos: [],
  accounts: [],
  saldoEmConta: 0,
  stocks: [],
  movements: [],
  alerts: [],
  proventos: [],
  raw: { accounts: [], investments: [], trades: [], proventos: [] },
  history: [],
  goal: null,
  rates: await mockRates(),
  curve: { points: [], cdiAnual: 12.25, selicAnual: 12.25, ipcaAnual: 4.5, fonte: "bcb" } as unknown as UserSnapshot["curve"],
  geradoEm: "2026-12-02T12:00:00Z",
});

describe("runAgentGraph (roteamento híbrido + LangGraph)", () => {
  it("resolve perguntas do motor determinístico sem chamar LLM", async () => {
    const llmStep = vi.fn();
    const saver = new PostgresCheckpointSaver(createMemoryCheckpointStore());

    const res = await runAgentGraph(
      {
        userId: "u-1",
        threadId: "t-det-1",
        surface: "investimentos",
        question: "quanto está o CDI hoje?",
      },
      {
        checkpointer: saver,
        getRates: mockRates,
        isLlmEnabled: () => true,
        llmStep,
      },
    );

    expect(res.route).toBe("deterministic");
    expect(res.status).toBe("ok");
    expect(res.reply).toContain("12,25%");
    expect(llmStep).not.toHaveBeenCalled();
  });

  it("não chama provedor quando MUVO_LLM_ENABLED está desligado (offline_fallback)", async () => {
    const llmStep = vi.fn();
    const saver = new PostgresCheckpointSaver(createMemoryCheckpointStore());

    const res = await runAgentGraph(
      {
        userId: "u-1",
        threadId: "t-off-1",
        surface: "investimentos",
        question: "me ajude a montar um plano de aposentadoria combinando ações e exterior",
      },
      {
        checkpointer: saver,
        getRates: mockRates,
        getSnapshot: mockSnapshot,
        isLlmEnabled: () => false,
        llmStep,
      },
    );

    expect(res.route).toBe("graph");
    expect(res.layer).toBe("offline_fallback");
    expect(res.status).toBe("offline");
    expect(llmStep).not.toHaveBeenCalled();
  });

  it("executa laço LLM + tool quando habilitado, sanitizando PII e preservando histórico no checkpoint", async () => {
    const saver = new PostgresCheckpointSaver(createMemoryCheckpointStore());
    const seenSystems: string[] = [];
    const seenConvos: unknown[] = [];

    const llmStep = vi
      .fn()
      .mockImplementationOnce(async ({ system, conversation }) => {
        seenSystems.push(system);
        seenConvos.push(conversation);
        return {
          text: "",
          toolCalls: [{ id: "tc-1", name: "consultar_cdi", input: {} }],
          tokensIn: 120,
          tokensOut: 30,
          provider: "anthropic" as const,
          model: "claude-haiku-5-5",
          estimatedCostUsd: 0.0002,
          rawAssistantMessage: {
            role: "assistant",
            content: [{ type: "tool_use", id: "tc-1", name: "consultar_cdi", input: {} }],
          },
        };
      })
      .mockImplementationOnce(async ({ conversation }) => {
        seenConvos.push(conversation);
        return {
          text: "Com o CDI em 12,25% a.a., esse plano fica equilibrado para João.",
          toolCalls: [],
          tokensIn: 180,
          tokensOut: 40,
          provider: "anthropic" as const,
          model: "claude-haiku-5-5",
          estimatedCostUsd: 0.0003,
          rawAssistantMessage: { role: "assistant", content: [{ type: "text", text: "ok" }] },
        };
      });

    const res1 = await runAgentGraph(
      {
        userId: "u-1",
        threadId: "t-llm-1",
        surface: "investimentos",
        question: "Meu CPF 52998224725 e email joao@exemplo.com: monta uma estratégia para aposentadoria?",
      },
      {
        checkpointer: saver,
        getRates: mockRates,
        getSnapshot: mockSnapshot,
        userFirstName: "João",
        userFullName: "João da Silva Pereira",
        isLlmEnabled: () => true,
        llmStep,
      },
    );

    expect(res1.route).toBe("graph");
    expect(res1.status).toBe("ok");
    expect(res1.tokensIn).toBe(300);
    expect(res1.tokensOut).toBe(70);
    expect(res1.toolsUsed).toHaveLength(1);
    expect(res1.toolsUsed[0].name).toBe("consultar_cdi");

    const payloadJson = JSON.stringify(seenConvos[0]);
    expect(payloadJson).not.toContain("52998224725");
    expect(payloadJson).not.toContain("joao@exemplo.com");
    expect(payloadJson).toContain("[CPF]");
    expect(payloadJson).toContain("[EMAIL]");

    // Segunda pergunta na mesma thread: deve carregar turno anterior do checkpoint.
    const res2 = await runAgentGraph(
      {
        userId: "u-1",
        threadId: "t-llm-1",
        surface: "investimentos",
        question: "e se fosse 2 mil?",
      },
      {
        checkpointer: saver,
        getRates: mockRates,
        getSnapshot: mockSnapshot,
        isLlmEnabled: () => true,
        llmStep,
      },
    );

    expect(res2.messages.length).toBeGreaterThanOrEqual(4);
  });

  it("respeita cota de IA quando canRunLlm bloqueia", async () => {
    const llmStep = vi.fn();
    const saver = new PostgresCheckpointSaver(createMemoryCheckpointStore());

    const res = await runAgentGraph(
      {
        userId: "u-1",
        threadId: "t-quota-1",
        surface: "investimentos",
        question: "me ajude a montar um plano de aposentadoria combinando ações e exterior",
      },
      {
        checkpointer: saver,
        getRates: mockRates,
        getSnapshot: mockSnapshot,
        isLlmEnabled: () => true,
        canRunLlm: async () => ({ allowed: false, reason: "Cota diária atingida." }),
        llmStep,
      },
    );

    expect(res.layer).toBe("quota_exceeded");
    expect(res.status).toBe("offline");
    expect(res.reply).toContain("Cota diária atingida");
    expect(llmStep).not.toHaveBeenCalled();
  });

  it("salva slot pendente no checkpoint, permite escape por mudança de assunto, retomada e expiração", async () => {
    const saver = new PostgresCheckpointSaver(createMemoryCheckpointStore());
    const t0 = Date.parse("2026-12-02T12:00:00Z");

    // Turno 1: comando incompleto no planejamento
    const r1 = await runAgentGraph(
      {
        userId: "u-slot",
        threadId: "t-slot-1",
        surface: "planejamento",
        question: "adicionar netflix",
      },
      {
        checkpointer: saver,
        getRates: mockRates,
        getPlanSnapshot: async () => ({
          month: "2026-12",
          monthLabel: "dezembro de 2026",
          salary: 8000,
          groups: [{ id: "g1", name: "Lazer" }],
          items: [],
        }),
        nowMs: t0,
      },
    );

    expect(r1.pendingTask?.taskType).toBe("create_plan_item");
    expect(r1.reply).toContain("Netflix");

    // Turno 2: usuário muda de assunto ("quanto está o CDI hoje?") -> escape preservando pendência
    const r2 = await runAgentGraph(
      {
        userId: "u-slot",
        threadId: "t-slot-1",
        surface: "investimentos",
        question: "quanto está o CDI hoje?",
      },
      {
        checkpointer: saver,
        getRates: mockRates,
        nowMs: t0 + 10_000,
      },
    );

    expect(r2.reply).toContain("12,25%");
    expect(r2.reply).toContain("etapa pendente");
    expect(r2.pendingTask?.taskType).toBe("create_plan_item");
    expect(r2.actions.some((a) => a.label.startsWith("Retomar:"))).toBe(true);

    // Turno 3: usuário retoma e responde o valor -> entra em interrupt aguardando confirmação
    const r3 = await runAgentGraph(
      {
        userId: "u-slot",
        threadId: "t-slot-1",
        surface: "planejamento",
        question: "55",
      },
      {
        checkpointer: saver,
        getRates: mockRates,
        getPlanSnapshot: async () => ({
          month: "2026-12",
          monthLabel: "dezembro de 2026",
          salary: 8000,
          groups: [{ id: "g1", name: "Lazer" }],
          items: [],
        }),
        nowMs: t0 + 20_000,
      },
    );

    expect(r3.pendingTask).toBeNull();
    expect(r3.status).toBe("interrupt");
    expect(r3.pendingConfirm).not.toBeNull();
    expect(r3.cards[0]?.kind).toBe("plan_action");
    expect(r3.actions.some((a) => a.kind === "confirm" && a.payload?.approved === true)).toBe(true);
    expect(r3.reply).toContain("Netflix");

    // Turno 3b: usuário confirma pelo card -> executa mutação
    const r3b = await runAgentGraph(
      {
        userId: "u-slot",
        threadId: "t-slot-1",
        surface: "planejamento",
        question: "confirmar",
      },
      {
        checkpointer: saver,
        getRates: mockRates,
        confirmAction: { approved: true },
        toolRunner: {
          definitions: [],
          riskOf: () => "write_confirm",
          execute: async (name) => ({
            ok: true,
            output: JSON.stringify({ ok: true, id: "item-1", tool: name }),
            card: { id: "c-done", kind: "plan_action", title: "Netflix criado" },
          }),
        },
        nowMs: t0 + 25_000,
      },
    );
    expect(r3b.status).toBe("ok");
    expect(r3b.planMutated).toBe(true);
    expect(r3b.pendingConfirm).toBeNull();

    // Novo fluxo para testar cancelamento do interrupt
    const rCancel1 = await runAgentGraph(
      {
        userId: "u-slot",
        threadId: "t-slot-cancel",
        surface: "planejamento",
        question: "adicionar academia 120",
      },
      {
        checkpointer: saver,
        getRates: mockRates,
        getPlanSnapshot: async () => ({
          month: "2026-12",
          monthLabel: "dezembro de 2026",
          salary: 8000,
          groups: [{ id: "g1", name: "Saúde" }],
          items: [],
        }),
        nowMs: t0,
      },
    );
    expect(rCancel1.status).toBe("interrupt");

    const rCancel2 = await runAgentGraph(
      {
        userId: "u-slot",
        threadId: "t-slot-cancel",
        surface: "planejamento",
        question: "cancelar",
      },
      {
        checkpointer: saver,
        getRates: mockRates,
        confirmAction: { approved: false },
        nowMs: t0 + 5_000,
      },
    );
    expect(rCancel2.status).toBe("ok");
    expect(rCancel2.planMutated).toBe(false);
    expect(rCancel2.pendingConfirm).toBeNull();
    expect(rCancel2.reply).toContain("não apliquei");

    // Novo fluxo para testar expiração após 24h
    const r4 = await runAgentGraph(
      {
        userId: "u-slot",
        threadId: "t-slot-exp",
        surface: "investimentos",
        question: "quanto rende 5000 no CDI?",
      },
      {
        checkpointer: saver,
        getRates: mockRates,
        nowMs: t0,
      },
    );
    expect(r4.pendingTask?.taskType).toBe("finance_simulation");

    // 25h depois, a pendência expirou automaticamente
    const r5 = await runAgentGraph(
      {
        userId: "u-slot",
        threadId: "t-slot-exp",
        surface: "investimentos",
        question: "quanto está o CDI hoje?",
      },
      {
        checkpointer: saver,
        getRates: mockRates,
        nowMs: t0 + 25 * 60 * 60 * 1000,
      },
    );
    expect(r5.pendingTask).toBeNull();
    expect(r5.reply).not.toContain("etapa pendente");
  });
});
