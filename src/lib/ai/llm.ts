/**
 * Único ponto de saída para modelo de linguagem (LLM). Regras da camada:
 *
 * - **Desligado por padrão.** Só chama o provedor com `MUVO_LLM_ENABLED=1` além da chave
 *   (ANTHROPIC_API_KEY ou OPENAI_API_KEY). Ter a chave no ambiente não basta.
 * - **PII nunca sai.** Todo texto (sistema, mensagens e resultados de ferramenta) passa por
 *   `sanitizePii` antes de ir ao provedor. Quem monta o contexto ainda deve enviar só primeiro nome,
 *   valores agregados e IDs opacos (veja docs/ia-privacidade-pii.md).
 * - **Só API sem treinamento.** O provedor precisa estar em plano de API sem uso dos dados para treino
 *   (e, quando disponível, retenção zero). Não use endpoints de consumo.
 */
import { redactPii } from "@/lib/ai/pii";

export type ChatMessage = { role: "user" | "assistant"; content: string };

export type ToolDef = { name: string; description: string; input_schema: Record<string, unknown> };

export type AgentToolCall = { id: string; name: string; input: unknown };

export type AgentLlmTurnResult = {
  text: string;
  toolCalls: AgentToolCall[];
  tokensIn: number;
  tokensOut: number;
  provider: "anthropic" | "openai";
  model: string;
  estimatedCostUsd: number;
  /** Bloco bruto do assistente para continuar o laço de tool_use na próxima rodada. */
  rawAssistantMessage: unknown;
};

/** Estimativa conservadora de custo em USD por milhão de tokens (entrada/saída). */
export function estimateCostUsd(model: string, tokensIn: number, tokensOut: number): number {
  const m = model.toLowerCase();
  let inPerM = 0.8;
  let outPerM = 4.0;
  if (m.includes("sonnet")) {
    inPerM = 3.0;
    outPerM = 15.0;
  } else if (m.includes("gpt-4.1-mini") || m.includes("mini")) {
    inPerM = 0.4;
    outPerM = 1.6;
  } else if (m.includes("gpt-4.1") || m.includes("gpt-4o")) {
    inPerM = 2.0;
    outPerM = 8.0;
  }
  const usd = (Math.max(0, tokensIn) * inPerM + Math.max(0, tokensOut) * outPerM) / 1_000_000;
  return Math.round(usd * 1_000_000) / 1_000_000;
}

export function llmEnabled(): boolean {
  const v = process.env.MUVO_LLM_ENABLED?.trim().toLowerCase();
  return v === "1" || v === "true";
}

export function llmProvider(): "anthropic" | "openai" | null {
  if (!llmEnabled()) return null;
  if (process.env.ANTHROPIC_API_KEY?.trim()) return "anthropic";
  if (process.env.OPENAI_API_KEY?.trim()) return "openai";
  return null;
}

/** Remove PII do texto de cada mensagem antes de montar o corpo da requisição. */
export function sanitizeMessages(messages: ChatMessage[]): ChatMessage[] {
  return messages.map((m) => ({ role: m.role, content: redactPii(m.content) }));
}

function anthropicModel(): string {
  return process.env.ANTHROPIC_MODEL?.trim() || "claude-haiku-5-5";
}

async function anthropicCall(body: Record<string, unknown>) {
  const res = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: {
      "x-api-key": process.env.ANTHROPIC_API_KEY!.trim(),
      "anthropic-version": "2023-06-01",
      "content-type": "application/json",
    },
    body: JSON.stringify({ model: anthropicModel(), ...body }),
    cache: "no-store",
  });
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const data: any = await res.json().catch(() => null);
  if (!res.ok) throw new Error(data?.error?.message ?? `Anthropic ${res.status}`);
  return data;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function textOf(content: any[]): string {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return (content ?? []).filter((c: any) => c.type === "text").map((c: any) => c.text).join("\n").trim();
}

export async function completeChat(rawSystem: string, rawMessages: ChatMessage[], maxTokens = 900): Promise<string> {
  const provider = llmProvider();
  const system = redactPii(rawSystem);
  const messages = sanitizeMessages(rawMessages);
  if (provider === "anthropic") {
    const data = await anthropicCall({ max_tokens: maxTokens, system, messages });
    return textOf(data?.content);
  }
  if (provider === "openai") {
    const res = await fetch("https://api.openai.com/v1/chat/completions", {
      method: "POST",
      headers: { Authorization: `Bearer ${process.env.OPENAI_API_KEY!.trim()}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        model: process.env.OPENAI_MODEL?.trim() || "gpt-4.1-mini",
        max_tokens: maxTokens,
        messages: [{ role: "system", content: system }, ...messages],
      }),
      cache: "no-store",
    });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const data: any = await res.json().catch(() => null);
    if (!res.ok) throw new Error(data?.error?.message ?? `OpenAI ${res.status}`);
    return String(data?.choices?.[0]?.message?.content ?? "").trim();
  }
  throw new Error(llmEnabled() ? "Nenhum provedor de IA configurado" : "IA desligada (MUVO_LLM_ENABLED)");
}

/**
 * Conversa com ferramentas (Claude): o modelo pede um cálculo, o servidor executa com as funções do
 * próprio app e devolve o resultado, até a resposta final. Sem Claude, cai no texto puro.
 */
export async function completeChatWithTools(
  rawSystem: string,
  rawMessages: ChatMessage[],
  tools: ToolDef[],
  run: (name: string, input: unknown) => Promise<string>,
  { maxSteps = 4, maxTokens = 900 }: { maxSteps?: number; maxTokens?: number } = {},
): Promise<string> {
  if (llmProvider() !== "anthropic") return completeChat(rawSystem, rawMessages, maxTokens);

  const system = redactPii(rawSystem);
  const messages = sanitizeMessages(rawMessages);

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const convo: { role: "user" | "assistant"; content: any }[] = messages.map((m) => ({ role: m.role, content: m.content }));
  let last: string[] = [];
  for (let step = 0; step < maxSteps; step++) {
    const data = await anthropicCall({ max_tokens: maxTokens, system, messages: convo, tools });
    const content = data?.content ?? [];
    if (data?.stop_reason !== "tool_use") return textOf(content);
    convo.push({ role: "assistant", content });
    const results = [];
    for (const block of content) {
      if (block.type !== "tool_use") continue;
      const out = await run(block.name, block.input).catch((err: unknown) => `Erro: ${err instanceof Error ? err.message : "falha no cálculo"}`);
      results.push({ type: "tool_result", tool_use_id: block.id, content: redactPii(out) });
    }
    convo.push({ role: "user", content: results });
    last = [textOf(content)];
  }
  return last[0] || "Não consegui concluir o cálculo. Tente reformular a pergunta.";
}

/**
 * Executa um passo do agente no provedor configurado (Anthropic ou OpenAI),
 * retornando texto, pedidos de ferramenta, tokens e custo estimado.
 * Todo texto (system, mensagens e resultados) é sanitizado por `redactPii`.
 */
export async function stepAgentLlm(params: {
  system: string;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  conversation: any[];
  tools: ToolDef[];
  maxTokens?: number;
}): Promise<AgentLlmTurnResult> {
  const provider = llmProvider();
  if (!provider) {
    throw new Error(llmEnabled() ? "Nenhum provedor de IA configurado" : "IA desligada (MUVO_LLM_ENABLED)");
  }

  const system = redactPii(params.system);
  const maxTokens = params.maxTokens ?? 900;

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const sanitizeBlock = (msg: any): any => {
    if (typeof msg?.content === "string") {
      return { ...msg, content: redactPii(msg.content) };
    }
    if (Array.isArray(msg?.content)) {
      return {
        ...msg,
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        content: msg.content.map((b: any) =>
          typeof b?.text === "string"
            ? { ...b, text: redactPii(b.text) }
            : typeof b?.content === "string"
              ? { ...b, content: redactPii(b.content) }
              : b,
        ),
      };
    }
    return msg;
  };

  const sanitizedConvo = params.conversation.map(sanitizeBlock);

  if (provider === "anthropic") {
    const model = anthropicModel();
    const data = await anthropicCall({
      max_tokens: maxTokens,
      system,
      messages: sanitizedConvo,
      ...(params.tools.length ? { tools: params.tools } : {}),
    });
    const content = Array.isArray(data?.content) ? data.content : [];
    const toolCalls: AgentToolCall[] = content
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      .filter((b: any) => b?.type === "tool_use")
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      .map((b: any) => ({ id: String(b.id), name: String(b.name), input: b.input ?? {} }));
    const tokensIn = Number(data?.usage?.input_tokens ?? 0);
    const tokensOut = Number(data?.usage?.output_tokens ?? 0);
    return {
      text: textOf(content),
      toolCalls,
      tokensIn,
      tokensOut,
      provider: "anthropic",
      model,
      estimatedCostUsd: estimateCostUsd(model, tokensIn, tokensOut),
      rawAssistantMessage: { role: "assistant", content },
    };
  }

  const model = process.env.OPENAI_MODEL?.trim() || "gpt-4.1-mini";
  const openAiTools = params.tools.map((t) => ({
    type: "function",
    function: { name: t.name, description: t.description, parameters: t.input_schema },
  }));
  const res = await fetch("https://api.openai.com/v1/chat/completions", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${process.env.OPENAI_API_KEY!.trim()}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      model,
      max_tokens: maxTokens,
      messages: [{ role: "system", content: system }, ...sanitizedConvo],
      ...(openAiTools.length ? { tools: openAiTools } : {}),
    }),
    cache: "no-store",
  });
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const data: any = await res.json().catch(() => null);
  if (!res.ok) throw new Error(data?.error?.message ?? `OpenAI ${res.status}`);
  const msg = data?.choices?.[0]?.message ?? {};
  const toolCalls: AgentToolCall[] = Array.isArray(msg?.tool_calls)
    ? // eslint-disable-next-line @typescript-eslint/no-explicit-any
      msg.tool_calls.map((tc: any) => {
        let parsed: unknown = {};
        try {
          parsed = typeof tc?.function?.arguments === "string" ? JSON.parse(tc.function.arguments) : (tc?.function?.arguments ?? {});
        } catch {
          parsed = {};
        }
        return { id: String(tc.id), name: String(tc?.function?.name ?? ""), input: parsed };
      })
    : [];
  const tokensIn = Number(data?.usage?.prompt_tokens ?? 0);
  const tokensOut = Number(data?.usage?.completion_tokens ?? 0);
  return {
    text: String(msg?.content ?? "").trim(),
    toolCalls,
    tokensIn,
    tokensOut,
    provider: "openai",
    model,
    estimatedCostUsd: estimateCostUsd(model, tokensIn, tokensOut),
    rawAssistantMessage: msg,
  };
}
