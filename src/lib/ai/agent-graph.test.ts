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
});
