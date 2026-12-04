import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { completeChat, completeChatWithTools, llmProvider } from "@/lib/ai/llm";

const reply = (body: unknown) => ({ ok: true, status: 200, json: async () => body });

describe("laço de ferramentas do assistente", () => {
  beforeEach(() => {
    process.env.ANTHROPIC_API_KEY = "test-key";
    process.env.MUVO_LLM_ENABLED = "1";
  });
  afterEach(() => {
    delete process.env.ANTHROPIC_API_KEY;
    delete process.env.MUVO_LLM_ENABLED;
    vi.unstubAllGlobals();
  });

  it("executa a ferramenta pedida pelo modelo e devolve a resposta final", async () => {
    const calls: unknown[] = [];
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        reply({
          stop_reason: "tool_use",
          content: [{ type: "tool_use", id: "tu_1", name: "calcular_aplicacao_dias", input: { valor: 4000, dias: 4 } }],
        }),
      )
      .mockResolvedValueOnce(reply({ stop_reason: "end_turn", content: [{ type: "text", text: "Você fica com R$ 4.000,66." }] }));
    vi.stubGlobal("fetch", fetchMock);

    const text = await completeChatWithTools(
      "sistema",
      [{ role: "user", content: "quanto fico com 4000 em 4 dias?" }],
      [],
      async (name, input) => {
        calls.push({ name, input });
        return '{"valor_final":"R$ 4.000,66"}';
      },
    );

    expect(text).toBe("Você fica com R$ 4.000,66.");
    expect(calls).toEqual([{ name: "calcular_aplicacao_dias", input: { valor: 4000, dias: 4 } }]);

    const second = JSON.parse(fetchMock.mock.calls[1][1].body);
    const toolResult = second.messages.at(-1).content[0];
    expect(toolResult).toMatchObject({ type: "tool_result", tool_use_id: "tu_1", content: '{"valor_final":"R$ 4.000,66"}' });
  });

  it("uma ferramenta que falha vira erro para o modelo, sem derrubar a conversa", async () => {
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValueOnce(
          reply({ stop_reason: "tool_use", content: [{ type: "tool_use", id: "tu_2", name: "x", input: {} }] }),
        )
        .mockResolvedValueOnce(reply({ stop_reason: "end_turn", content: [{ type: "text", text: "Preciso de mais dados." }] })),
    );

    const text = await completeChatWithTools("s", [{ role: "user", content: "oi" }], [], async () => {
      throw new Error("falha interna");
    });
    expect(text).toBe("Preciso de mais dados.");
  });

  it("para depois do limite de passos mesmo se o modelo insistir em ferramentas", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        reply({ stop_reason: "tool_use", content: [{ type: "tool_use", id: "tu", name: "consultar_cdi", input: {} }] }),
      ),
    );
    const text = await completeChatWithTools("s", [{ role: "user", content: "oi" }], [], async () => "{}", { maxSteps: 2 });
    expect(text).toMatch(/Não consegui concluir/);
  });

  it("manda ao provedor o texto sem e-mail, CPF nem telefone, inclusive nos resultados de ferramenta", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        reply({ stop_reason: "tool_use", content: [{ type: "tool_use", id: "tu_3", name: "x", input: {} }] }),
      )
      .mockResolvedValueOnce(reply({ stop_reason: "end_turn", content: [{ type: "text", text: "ok" }] }));
    vi.stubGlobal("fetch", fetchMock);

    await completeChatWithTools(
      "Usuário: ana@exemplo.com",
      [{ role: "user", content: "meu cpf é 529.982.247-25 e meu zap (11) 91234-5678, quanto rende 4000?" }],
      [],
      async () => '{"contato":"joao@x.com"}',
    );

    const corpo = fetchMock.mock.calls.map((c) => String(c[1].body)).join("\n");
    for (const pii of ["ana@exemplo.com", "529.982.247-25", "91234-5678", "joao@x.com"]) expect(corpo).not.toContain(pii);
    expect(corpo).toContain("quanto rende 4000?");
    expect(corpo).toContain("[CPF]");
  });
});

describe("LLM desligado por padrão", () => {
  afterEach(() => {
    delete process.env.ANTHROPIC_API_KEY;
    delete process.env.OPENAI_API_KEY;
    delete process.env.MUVO_LLM_ENABLED;
    vi.unstubAllGlobals();
  });

  it("com chave mas sem MUVO_LLM_ENABLED não há provedor e nada é enviado", async () => {
    process.env.ANTHROPIC_API_KEY = "test-key";
    process.env.OPENAI_API_KEY = "test-key";
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    expect(llmProvider()).toBeNull();
    await expect(completeChat("s", [{ role: "user", content: "oi" }])).rejects.toThrow(/desligada/);
    await expect(completeChatWithTools("s", [{ role: "user", content: "oi" }], [], async () => "{}")).rejects.toThrow(/desligada/);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("com a flag ligada e a chave presente, o provedor volta a existir", () => {
    process.env.MUVO_LLM_ENABLED = "1";
    process.env.OPENAI_API_KEY = "test-key";
    expect(llmProvider()).toBe("openai");
  });
});
