import { Annotation, END, START, StateGraph, type BaseCheckpointSaver } from "@langchain/langgraph";
import type { AgentAction, AgentCard, AgentStatusStage, AgentSurface } from "@/lib/ai/agent-sse";
import { PostgresCheckpointSaver } from "@/lib/ai/checkpointer";
import { complianceRefusal, marketRateReply } from "@/lib/ai/knowledge";
import { llmEnabled, llmProvider, stepAgentLlm, type AgentLlmTurnResult, type ChatMessage, type ToolDef } from "@/lib/ai/llm";
import { firstName, redactNames, redactPii } from "@/lib/ai/pii";
import { createAgentToolRunner } from "@/lib/ai/agent-tools";
import type { ToolRisk } from "@/lib/ai/tools";
import { detectIntent, isPortfolioQuery, keywordIntent, type Intent } from "@/lib/bot-intent";
import { msgToMarkdown } from "@/lib/bot-markdown";
import { answer, answerMarkdown, type PlanSnapshot } from "@/lib/genie/answer";
import { parseGenie } from "@/lib/genie/parse";
import { FALLBACK_CDI } from "@/lib/investment-rates";
import { fetchMarketRates, type MarketRates } from "@/lib/market-research";
import { localBotReply } from "@/lib/server/bot-local";
import { botContextFromSnapshot, localPortfolioHit, PORTFOLIO_INTENTS, portfolioReply } from "@/lib/server/bot-portfolio";
import { getCachedSnapshot, type UserSnapshot } from "@/lib/server/portfolio-snapshot";

export const PERSONA_VERSION = "1.0";

export type ToolAuditEntry = {
  name: string;
  risk: ToolRisk;
  ok: boolean;
  durationMs: number;
  blocked?: boolean;
};

export type AgentTurnRecord = {
  role: "user" | "assistant";
  content: string;
  ts?: string;
};

const AgentStateAnnotation = Annotation.Root({
  userId: Annotation<string>,
  threadId: Annotation<string>,
  surface: Annotation<AgentSurface>,
  question: Annotation<string>,
  messages: Annotation<AgentTurnRecord[]>({
    reducer: (prev, next) => [...prev, ...next].slice(-20),
    default: () => [],
  }),
  route: Annotation<"deterministic" | "graph">,
  layer: Annotation<string>,
  reply: Annotation<string>,
  cards: Annotation<AgentCard[]>,
  actions: Annotation<AgentAction[]>,
  toolsUsed: Annotation<ToolAuditEntry[]>,
  tokensIn: Annotation<number>,
  tokensOut: Annotation<number>,
  provider: Annotation<string | null>,
  model: Annotation<string | null>,
  estimatedCostUsd: Annotation<number>,
  status: Annotation<"ok" | "offline" | "error" | "interrupt">,
  error: Annotation<string | null>,
  pendingToolCalls: Annotation<{ id: string; name: string; input: unknown }[]>,
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  llmConversation: Annotation<any[]>,
  llmSteps: Annotation<number>,
});

export type AgentGraphState = typeof AgentStateAnnotation.State;

export type AgentToolRunner = {
  definitions: ToolDef[];
  riskOf: (name: string) => ToolRisk | null;
  execute: (
    name: string,
    input: unknown,
  ) => Promise<{
    output: string;
    ok: boolean;
    blocked?: boolean;
    card?: AgentCard;
    action?: AgentAction;
  }>;
};

export type AgentGraphDeps = {
  checkpointer?: BaseCheckpointSaver;
  onStatus?: (stage: AgentStatusStage, label: string, tool?: string) => void;
  getRates?: () => Promise<MarketRates | null>;
  getSnapshot?: (userId: string) => Promise<UserSnapshot>;
  getPlanSnapshot?: (userId: string) => Promise<PlanSnapshot | null>;
  userFirstName?: string;
  userFullName?: string;
  toolRunner?: AgentToolRunner;
  llmStep?: typeof stepAgentLlm;
  isLlmEnabled?: () => boolean;
  canRunLlm?: () => Promise<{ allowed: boolean; reason?: string }>;
};

export function buildMuvoSystemPrompt(surface: AgentSurface, name?: string): string {
  const nome = firstName(name);
  const saudacaoNome = nome ? `Você está falando com ${nome}.` : "";
  return [
    `Você é o Muvo (persona v${PERSONA_VERSION}), um parceiro financeiro calmo, direto e confiável em português do Brasil.`,
    saudacaoNome,
    `Superfície atual: ${surface}.`,
    "Regras de ouro:",
    "1. Conclusão primeiro (1 frase com o número ou resposta principal), depois até 3 pontos curtos e no máximo 1 próximo passo opcional.",
    "2. Cálculos financeiros, projeções e valores da carteira SEMPRE vêm das ferramentas disponíveis; nunca invente nem calcule juros de cabeça.",
    "3. Nunca movimente dinheiro, nunca compre/venda/resgate ativos e nunca dê recomendação individual de compra/venda ou garantia de retorno.",
    "4. Quando assumir uma premissa (ex.: CDB a 100% do CDI), declare explicitamente e informe fonte e data das taxas/cotações.",
    "5. Nunca peça nem repita CPF, e-mail, telefone, senha ou número de cartão.",
  ]
    .filter(Boolean)
    .join("\n");
}

function defaultOfflineReply(surface: AgentSurface): string {
  if (surface === "planejamento") {
    return (
      "O modo conversacional com IA está desligado neste ambiente. " +
      "Ainda consigo lançar gastos e receitas, marcar itens como pagos, mostrar quanto sobra no mês e simular compras parceladas ou rendimentos — tente algo como *\"quanto sobra esse mês?\"* ou *\"posso comprar um celular de 3 mil parcelado?\"*."
    );
  }
  return (
    "O modo conversacional com IA está desligado neste ambiente. " +
    "Posso responder agora sobre a sua carteira, metas, taxas oficiais (CDI/Selic), termos do glossário e contas de rendimento — por exemplo *\"quanto está o CDI hoje?\"* ou *\"quanto rende 5 mil no CDI em 1 ano?\"*."
  );
}

const PLAN_CALC_KINDS = new Set([
  "calc",
  "compound",
  "installment",
  "canAfford",
  "save",
  "netYield",
  "dayYield",
  "compareYield",
  "equivalent",
  "realReturn",
  "freedom",
  "budgetRule",
  "debt",
  "payOrInvest",
  "amortization",
  "chat",
  "term",
]);

const EMPTY_PLAN: PlanSnapshot = {
  month: new Date().toISOString().slice(0, 7),
  monthLabel: "mês atual",
  salary: 0,
  groups: [],
  items: [],
};

/**
 * Executa o grafo único LangGraph com roteamento híbrido:
 * 1) `route_intent`: tenta o motor determinístico primeiro (custo ~0, ms).
 * 2) `agent_llm` ⇄ `execute_tools`: entra só quando o motor determinístico não resolve
 *    (e respeita `MUVO_LLM_ENABLED`, desligado por padrão).
 * 3) `validate_output`: aplica sanitização final e grava o turno no histórico do checkpoint.
 */
export async function runAgentGraph(
  input: {
    userId: string;
    threadId: string;
    surface: AgentSurface;
    question: string;
  },
  deps: AgentGraphDeps = {},
): Promise<{
  route: "deterministic" | "graph";
  layer: string;
  reply: string;
  cards: AgentCard[];
  actions: AgentAction[];
  toolsUsed: ToolAuditEntry[];
  tokensIn: number;
  tokensOut: number;
  provider: string | null;
  model: string | null;
  estimatedCostUsd: number;
  status: "ok" | "offline" | "error" | "interrupt";
  error: string | null;
  messages: AgentTurnRecord[];
}> {
  const checkpointer = deps.checkpointer ?? new PostgresCheckpointSaver();
  const getRates = deps.getRates ?? (() => fetchMarketRates().catch(() => null));
  const getSnapshot = deps.getSnapshot ?? ((uid: string) => getCachedSnapshot(uid));
  const llmStep = deps.llmStep ?? stepAgentLlm;
  const llmIsOn = deps.isLlmEnabled ?? llmEnabled;

  let cachedRates: MarketRates | null | undefined;
  const loadRates = async () => {
    if (cachedRates === undefined) cachedRates = await getRates();
    return cachedRates;
  };

  const toolRunner: AgentToolRunner =
    deps.toolRunner ??
    createAgentToolRunner({
      userId: input.userId,
      fullName: deps.userFullName,
      loadUserSnapshot: getSnapshot,
      fetchMarketRates: async () =>
        (await loadRates()) ?? {
          cdiAnual: FALLBACK_CDI,
          selicAnual: FALLBACK_CDI + 0.1,
          updatedAt: new Date().toISOString(),
          source: "fallback",
        },
    });

  const workflow = new StateGraph(AgentStateAnnotation)
    .addNode("route_intent", async (state) => {
      deps.onStatus?.("routing", "Analisando sua pergunta...");
      const q = state.question.trim();

      // 1. Guarda de conformidade sempre vem primeiro.
      const refusal = complianceRefusal(q);
      if (refusal) {
        deps.onStatus?.("deterministic", "Respondendo com regras de segurança...");
        return {
          route: "deterministic" as const,
          layer: "conhecimento",
          reply: refusal,
          cards: [],
          actions: [],
          toolsUsed: [],
          tokensIn: 0,
          tokensOut: 0,
          provider: null,
          model: null,
          estimatedCostUsd: 0,
          status: "ok" as const,
          error: null,
          pendingToolCalls: [],
        };
      }

      // 2. Superfície planejamento (Muvo Gênio): tenta cálculos/consultas determinísticas sem alterar DB ainda.
      if (state.surface === "planejamento") {
        const rates = await loadRates();
        const cdi = rates?.cdiAnual ?? FALLBACK_CDI;
        const planSnap = deps.getPlanSnapshot ? await deps.getPlanSnapshot(state.userId) : null;
        const groups = (planSnap ?? EMPTY_PLAN).groups.map((g) => g.name);
        const cmd = parseGenie(q, groups, cdi);

        if (cmd.kind !== "unknown" && (PLAN_CALC_KINDS.has(cmd.kind) || planSnap)) {
          const ans = answer(cmd, planSnap ?? EMPTY_PLAN, cdi);
          if (ans) {
            deps.onStatus?.("deterministic", "Calculando resposta...");
            const cards: AgentCard[] = ans.value
              ? [
                  {
                    id: `calc-${Date.now()}`,
                    kind: "simulation",
                    title: ans.title,
                    value: ans.value,
                    lines: ans.lines?.map((l) => ({ label: l.label, value: l.value })),
                    note: ans.note,
                  },
                ]
              : [];
            return {
              route: "deterministic" as const,
              layer: cmd.kind === "chat" ? "chat" : cmd.kind === "term" ? "glossario" : "calculo",
              reply: answerMarkdown(ans),
              cards,
              actions: (ans.chips ?? []).slice(0, 3).map((chip) => ({ label: chip, kind: "chip" as const })),
              toolsUsed: [],
              tokensIn: 0,
              tokensOut: 0,
              provider: null,
              model: null,
              estimatedCostUsd: 0,
              status: "ok" as const,
              error: null,
              pendingToolCalls: [],
            };
          }
        }
      }

      // 3. Superfície investimentos / whatsapp / voz: reproduz a cascata determinística do Assistente Muvo.
      if (state.surface !== "planejamento") {
        const rates = await loadRates();
        const market = rates ? marketRateReply(q, rates) : null;
        if (market) {
          deps.onStatus?.("deterministic", "Consultando taxas oficiais...");
          return {
            route: "deterministic" as const,
            layer: "mercado",
            reply: market,
            cards: [],
            actions: [],
            toolsUsed: [{ name: "fetch_market_rates", risk: "read" as const, ok: true, durationMs: 0 }],
            tokensIn: 0,
            tokensOut: 0,
            provider: null,
            model: null,
            estimatedCostUsd: 0,
            status: "ok" as const,
            error: null,
            pendingToolCalls: [],
          };
        }

        const intent = detectIntent(q);
        if (PORTFOLIO_INTENTS.includes(intent)) {
          deps.onStatus?.("deterministic", "Consultando sua carteira...");
          const snap = await getSnapshot(state.userId);
          const msg = await portfolioReply(intent, snap, q);
          return {
            route: "deterministic" as const,
            layer: "carteira",
            reply: msgToMarkdown(msg),
            cards: [],
            actions: [],
            toolsUsed: [{ name: "load_user_snapshot", risk: "read" as const, ok: true, durationMs: 0 }],
            tokensIn: 0,
            tokensOut: 0,
            provider: null,
            model: null,
            estimatedCostUsd: 0,
            status: "ok" as const,
            error: null,
            pendingToolCalls: [],
          };
        }

        if (intent === "help" && isPortfolioQuery(q)) {
          deps.onStatus?.("deterministic", "Consultando sua carteira...");
          const snap = await getSnapshot(state.userId);
          const hit = localPortfolioHit(q, botContextFromSnapshot(snap));
          if (hit?.kind === "text") {
            return {
              route: "deterministic" as const,
              layer: "carteira",
              reply: hit.text,
              cards: [],
              actions: [],
              toolsUsed: [{ name: "load_user_snapshot", risk: "read" as const, ok: true, durationMs: 0 }],
              tokensIn: 0,
              tokensOut: 0,
              provider: null,
              model: null,
              estimatedCostUsd: 0,
              status: "ok" as const,
              error: null,
              pendingToolCalls: [],
            };
          }
          if (hit?.kind === "intent" && PORTFOLIO_INTENTS.includes(hit.intent)) {
            const msg = await portfolioReply(hit.intent, snap, q);
            return {
              route: "deterministic" as const,
              layer: "carteira",
              reply: msgToMarkdown(msg),
              cards: [],
              actions: [],
              toolsUsed: [{ name: "load_user_snapshot", risk: "read" as const, ok: true, durationMs: 0 }],
              tokensIn: 0,
              tokensOut: 0,
              provider: null,
              model: null,
              estimatedCostUsd: 0,
              status: "ok" as const,
              error: null,
              pendingToolCalls: [],
            };
          }
        }

        const cdi = rates?.cdiAnual ?? FALLBACK_CDI;
        const historyMsgs: ChatMessage[] = [
          ...state.messages.map((m) => ({ role: m.role, content: m.content })),
          { role: "user", content: q },
        ];
        const local = await localBotReply(historyMsgs, cdi, rates ?? undefined);
        if (local.answered) {
          deps.onStatus?.("deterministic", "Respondendo pelo motor local...");
          return {
            route: "deterministic" as const,
            layer: "local",
            reply: local.text,
            cards: [],
            actions: [],
            toolsUsed: [],
            tokensIn: 0,
            tokensOut: 0,
            provider: null,
            model: null,
            estimatedCostUsd: 0,
            status: "ok" as const,
            error: null,
            pendingToolCalls: [],
          };
        }

        const kw: Intent | null = keywordIntent(q);
        if (kw && PORTFOLIO_INTENTS.includes(kw)) {
          deps.onStatus?.("deterministic", "Consultando sua carteira...");
          const snap = await getSnapshot(state.userId);
          const msg = await portfolioReply(kw, snap, q);
          return {
            route: "deterministic" as const,
            layer: "carteira",
            reply: msgToMarkdown(msg),
            cards: [],
            actions: [],
            toolsUsed: [{ name: "load_user_snapshot", risk: "read" as const, ok: true, durationMs: 0 }],
            tokensIn: 0,
            tokensOut: 0,
            provider: null,
            model: null,
            estimatedCostUsd: 0,
            status: "ok" as const,
            error: null,
            pendingToolCalls: [],
          };
        }
      }

      // 4. Sem resposta determinística -> entra no ramo do grafo com LLM.
      const historyForLlm = [
        ...state.messages.slice(-8).map((m) => ({
          role: m.role,
          content: redactPii(redactNames(m.content, deps.userFullName)),
        })),
        {
          role: "user",
          content: redactPii(redactNames(q, deps.userFullName)),
        },
      ];

      return {
        route: "graph" as const,
        layer: "llm",
        cards: [],
        actions: [],
        toolsUsed: [],
        tokensIn: 0,
        tokensOut: 0,
        provider: null,
        model: null,
        estimatedCostUsd: 0,
        status: "ok" as const,
        error: null,
        pendingToolCalls: [],
        llmConversation: historyForLlm,
        llmSteps: 0,
      };
    })
    .addNode("agent_llm", async (state) => {
      if (!llmIsOn()) {
        deps.onStatus?.("thinking", "Modo IA desligado neste ambiente");
        return {
          layer: "offline_fallback",
          reply: defaultOfflineReply(state.surface),
          status: "offline" as const,
          pendingToolCalls: [],
        };
      }

      if (!deps.llmStep && !llmProvider()) {
        deps.onStatus?.("thinking", "Provedor de IA não configurado");
        return {
          layer: "offline_fallback",
          reply: defaultOfflineReply(state.surface),
          status: "offline" as const,
          pendingToolCalls: [],
        };
      }

      if (state.llmSteps === 0 && deps.canRunLlm) {
        const quota = await deps.canRunLlm();
        if (!quota.allowed) {
          return {
            layer: "quota_exceeded",
            reply: quota.reason || "Você atingiu o limite diário de perguntas com IA do seu plano. Volte amanhã.",
            status: "offline" as const,
            pendingToolCalls: [],
          };
        }
      }

      if (state.llmSteps >= 4) {
        return {
          reply:
            state.reply ||
            "Concluí as consultas até aqui, mas precisei parar para não exceder o limite de etapas. Pode reformular em uma pergunta mais direta?",
          pendingToolCalls: [],
        };
      }

      deps.onStatus?.("thinking", "Pensando na melhor resposta...");
      const system = redactPii(
        redactNames(buildMuvoSystemPrompt(state.surface, deps.userFirstName ?? deps.userFullName), deps.userFullName),
      );

      try {
        const res: AgentLlmTurnResult = await llmStep({
          system,
          conversation: state.llmConversation,
          tools: toolRunner.definitions,
          maxTokens: 900,
        });

        return {
          reply: res.text || state.reply,
          tokensIn: state.tokensIn + res.tokensIn,
          tokensOut: state.tokensOut + res.tokensOut,
          provider: res.provider,
          model: res.model,
          estimatedCostUsd: Math.round((state.estimatedCostUsd + res.estimatedCostUsd) * 1_000_000) / 1_000_000,
          pendingToolCalls: res.toolCalls,
          llmConversation: [...state.llmConversation, res.rawAssistantMessage],
          llmSteps: state.llmSteps + 1,
        };
      } catch (err) {
        const message = err instanceof Error ? err.message : "Erro ao consultar modelo";
        return {
          status: "error" as const,
          error: message,
          reply: "Não consegui concluir a resposta com IA agora. Tente novamente em instantes ou faça uma pergunta direta sobre sua carteira ou cálculos.",
          pendingToolCalls: [],
        };
      }
    })
    .addNode("execute_tools", async (state) => {
      const nextCards = [...state.cards];
      const nextActions = [...state.actions];
      const audit: ToolAuditEntry[] = [...state.toolsUsed];
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const toolResultsAnthropic: any[] = [];
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const toolResultsOpenAi: any[] = [];

      for (const call of state.pendingToolCalls) {
        const risk = toolRunner.riskOf(call.name);
        if (!risk) {
          const msg = `Erro: ferramenta desconhecida (${call.name}).`;
          audit.push({ name: call.name, risk: "read", ok: false, durationMs: 0, blocked: true });
          toolResultsAnthropic.push({ type: "tool_result", tool_use_id: call.id, content: msg });
          toolResultsOpenAi.push({ role: "tool", tool_call_id: call.id, content: msg });
          continue;
        }

        deps.onStatus?.("tool", `Consultando ${call.name}...`, call.name);
        const t0 = Date.now();
        const executed = await toolRunner.execute(call.name, call.input).catch((e: unknown) => ({
          output: `Erro: ${e instanceof Error ? e.message : "falha na ferramenta"}`,
          ok: false,
          blocked: false,
          card: undefined,
          action: undefined,
        }));
        const durationMs = Date.now() - t0;

        audit.push({
          name: call.name,
          risk,
          ok: executed.ok,
          durationMs,
          blocked: executed.blocked,
        });
        if (executed.card) nextCards.push(executed.card);
        if (executed.action) nextActions.push(executed.action);

        const cleanOut = redactPii(redactNames(executed.output, deps.userFullName));
        toolResultsAnthropic.push({ type: "tool_result", tool_use_id: call.id, content: cleanOut });
        toolResultsOpenAi.push({ role: "tool", tool_call_id: call.id, content: cleanOut });
      }

      const nextConvo =
        state.provider === "openai"
          ? [...state.llmConversation, ...toolResultsOpenAi]
          : [...state.llmConversation, { role: "user", content: toolResultsAnthropic }];

      return {
        cards: nextCards,
        actions: nextActions,
        toolsUsed: audit,
        pendingToolCalls: [],
        llmConversation: nextConvo,
      };
    })
    .addNode("validate_output", async (state) => {
      deps.onStatus?.("validating", "Finalizando resposta...");
      const cleanReply = redactPii(redactNames(state.reply, deps.userFullName)).trim() ||
        "Posso ajudar com sua carteira, contas de rendimento ou planejamento mensal. Como quer começar?";
      const now = new Date().toISOString();
      return {
        reply: cleanReply,
        messages: [
          { role: "user" as const, content: state.question, ts: now },
          { role: "assistant" as const, content: cleanReply, ts: now },
        ],
      };
    })
    .addEdge(START, "route_intent")
    .addConditionalEdges("route_intent", (state) => (state.route === "deterministic" ? "validate_output" : "agent_llm"), {
      validate_output: "validate_output",
      agent_llm: "agent_llm",
    })
    .addConditionalEdges("agent_llm", (state) => (state.pendingToolCalls.length > 0 ? "execute_tools" : "validate_output"), {
      execute_tools: "execute_tools",
      validate_output: "validate_output",
    })
    .addEdge("execute_tools", "agent_llm")
    .addEdge("validate_output", END);

  const app = workflow.compile({ checkpointer });
  const finalState = await app.invoke(
    {
      userId: input.userId,
      threadId: input.threadId,
      surface: input.surface,
      question: input.question,
      route: "deterministic",
      layer: "local",
      reply: "",
      cards: [],
      actions: [],
      toolsUsed: [],
      tokensIn: 0,
      tokensOut: 0,
      provider: null,
      model: null,
      estimatedCostUsd: 0,
      status: "ok",
      error: null,
      pendingToolCalls: [],
      llmConversation: [],
      llmSteps: 0,
    },
    { configurable: { thread_id: input.threadId } },
  );

  return {
    route: finalState.route,
    layer: finalState.layer,
    reply: finalState.reply,
    cards: finalState.cards,
    actions: finalState.actions,
    toolsUsed: finalState.toolsUsed,
    tokensIn: finalState.tokensIn,
    tokensOut: finalState.tokensOut,
    provider: finalState.provider,
    model: finalState.model,
    estimatedCostUsd: finalState.estimatedCostUsd,
    status: finalState.status,
    error: finalState.error,
    messages: finalState.messages,
  };
}
