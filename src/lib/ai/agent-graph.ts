import { randomUUID } from "node:crypto";
import { Annotation, Command, END, interrupt, START, StateGraph, type BaseCheckpointSaver } from "@langchain/langgraph";
import type { AgentAction, AgentCard, AgentStatusStage, AgentSurface } from "@/lib/ai/agent-sse";
import { PostgresCheckpointSaver } from "@/lib/ai/checkpointer";
import { complianceRefusal, marketRateReply } from "@/lib/ai/knowledge";
import { formatKnowledgeReply, searchKnowledgeBase } from "@/lib/ai/knowledge-rag";
import { llmEnabled, llmProvider, stepAgentLlm, type AgentLlmTurnResult, type ChatMessage, type ToolDef } from "@/lib/ai/llm";
import { firstName, redactNames, redactPii } from "@/lib/ai/pii";
import { createAgentToolRunner } from "@/lib/ai/agent-tools";
import {
  createPendingTask,
  detectTopicEscape,
  isPendingExpired,
  mergePendingSlot,
  type PendingTask,
} from "@/lib/ai/slots";
import type { ToolRisk } from "@/lib/ai/tools";
import { detectIntent, isPortfolioQuery, keywordIntent, type Intent } from "@/lib/bot-intent";
import { msgToMarkdown } from "@/lib/bot-markdown";
import { answer, answerMarkdown, findItems, type PlanSnapshot } from "@/lib/genie/answer";
import { missingPeriodReply } from "@/lib/genie/local-answer";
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

export type PendingMutation = {
  id: string;
  tool: string;
  input: Record<string, unknown>;
  title: string;
  summary: string;
  card: AgentCard;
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
  pendingTask: Annotation<PendingTask | null>({
    reducer: (prev, next) => (next === undefined ? prev : next),
    default: () => null,
  }),
  escapedPending: Annotation<PendingTask | null>({
    reducer: (_prev, next) => next ?? null,
    default: () => null,
  }),
  pendingMutations: Annotation<PendingMutation[]>({
    reducer: (_prev, next) => next ?? [],
    default: () => [],
  }),
  planMutated: Annotation<boolean>({
    reducer: (_prev, next) => Boolean(next),
    default: () => false,
  }),
});

export type AgentGraphState = typeof AgentStateAnnotation.State;

export type AgentToolRunner = {
  definitions: ToolDef[];
  riskOf: (name: string) => ToolRisk | null;
  execute: (
    name: string,
    input: unknown,
    opts?: { confirmed?: boolean },
  ) => Promise<{
    output: string;
    ok: boolean;
    blocked?: boolean;
    requiresConfirmation?: boolean;
    card?: AgentCard;
    action?: AgentAction;
  }>;
};

export type AgentGraphDeps = {
  checkpointer?: BaseCheckpointSaver;
  onStatus?: (stage: AgentStatusStage, label: string, tool?: string) => void;
  getRates?: () => Promise<MarketRates | null>;
  getSnapshot?: (userId: string) => Promise<UserSnapshot>;
  getPlanSnapshot?: (userId: string, month?: string) => Promise<PlanSnapshot | null>;
  userFirstName?: string;
  userFullName?: string;
  toolRunner?: AgentToolRunner;
  llmStep?: typeof stepAgentLlm;
  isLlmEnabled?: () => boolean;
  canRunLlm?: () => Promise<{ allowed: boolean; reason?: string }>;
  /** Override explícito de pendência (ex.: migração de localStorage ou descarte). */
  pendingTaskOverride?: PendingTask | null;
  /** Contexto da tela atual (aba, mês do planejamento, grupo em foco). */
  pageContext?: Record<string, unknown> | null;
  /** Resposta explícita de confirmação/cancelamento de um `interrupt` aberto. */
  confirmAction?: { approved: boolean; actionId?: string } | null;
  /** Timestamp atual injetável para testes determinísticos de expiração. */
  nowMs?: number;
};

export function buildMuvoSystemPrompt(
  surface: AgentSurface,
  name?: string,
  pageContext?: Record<string, unknown> | null,
): string {
  const nome = firstName(name);
  const saudacaoNome = nome ? `Você está falando com ${nome}.` : "";
  const screenMode =
    surface === "planejamento"
      ? "Modo Planejamento (Muvo Gênio): ajude com orçamento mensal, lançamentos, receitas e compras parceladas. Toda escrita no planejamento exige confirmação do usuário."
      : surface === "whatsapp"
        ? "Modo WhatsApp: respostas bem curtas e diretas em texto simples."
        : surface === "voz"
          ? "Modo Voz: frases curtas, naturais e fáceis de ouvir."
          : "Modo Investimentos: ajude com carteira, metas, reserva, taxas oficiais e simulações.";
  const ctxSummary = pageContext && Object.keys(pageContext).length > 0
    ? `Contexto atual da tela: ${JSON.stringify(pageContext).slice(0, 400)}`
    : "";

  return [
    `Você é o Muvo (persona v${PERSONA_VERSION}), um parceiro financeiro calmo, direto e confiável em português do Brasil.`,
    saudacaoNome,
    `Superfície atual: ${surface}.`,
    screenMode,
    ctxSummary,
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

function fmtBrl(v: number): string {
  return v.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
}

function describePendingTask(task: PendingTask): string {
  switch (task.taskType) {
    case "create_plan_item":
      return task.collectedSlots.name ? `criar item ${task.collectedSlots.name}` : "criar item no planejamento";
    case "spend_plan_item":
      return task.collectedSlots.name ? `lançar gasto em ${task.collectedSlots.name}` : "lançar gasto";
    case "mark_plan_item_paid":
      return task.collectedSlots.name ? `marcar ${task.collectedSlots.name} como pago` : "marcar item como pago";
    case "create_plan_group":
      return "criar grupo no planejamento";
    case "add_plan_income":
      return task.collectedSlots.description ? `adicionar ${task.collectedSlots.description}` : "adicionar receita";
    case "configure_goal_profile":
      return "configurar meta";
    case "finance_simulation":
      return "simulação de rendimento";
  }
}

function buildSlotPromptActions(chips?: string[]): AgentAction[] {
  const base = (chips ?? []).slice(0, 3).map((label) => ({ label, kind: "chip" as const }));
  return [...base, { label: "Cancelar", kind: "chip" as const }];
}

function buildEscapeActions(task: PendingTask): AgentAction[] {
  return [
    { label: `Retomar: ${describePendingTask(task)}`, kind: "chip", payload: { action: "resume_pending" } },
    { label: "Descartar pendência", kind: "chip", payload: { action: "discard_pending" } },
  ];
}

function buildConfirmActions(actionId: string): AgentAction[] {
  return [
    { label: "Confirmar", kind: "confirm", payload: { actionId, approved: true } },
    { label: "Cancelar", kind: "confirm", payload: { actionId, approved: false } },
  ];
}

function buildMutationsFromSlotTask(
  task: PendingTask,
  planSnap: PlanSnapshot,
): { reply: string; cards: AgentCard[]; mutations: PendingMutation[] } | null {
  const actionId = `act-${task.id}`;
  switch (task.taskType) {
    case "create_plan_item": {
      const val = task.collectedSlots.value ?? 0;
      const group = task.collectedSlots.group ?? planSnap.groups[0]?.name ?? "Geral";
      const name = task.collectedSlots.name ?? "Novo item";
      const month = task.collectedSlots.month ?? planSnap.month;
      const card: AgentCard = {
        id: `plan-create-${task.id}`,
        kind: "plan_action",
        title: "Confirmar criação no planejamento",
        value: fmtBrl(val),
        lines: [
          { label: "Item", value: name },
          { label: "Grupo", value: group },
          { label: "Mês", value: month },
        ],
        note: "Só salva no seu planejamento depois da sua confirmação.",
      };
      return {
        reply: `Confirma criar **${name}** (${fmtBrl(val)}) em **${group}**?`,
        cards: [card],
        mutations: [
          {
            id: actionId,
            tool: "create_plan_item",
            input: {
              mes: month,
              grupo: group,
              nome: name,
              ...(task.collectedSlots.type ? { tipo: task.collectedSlots.type } : {}),
              planejado: val,
              pago: task.collectedSlots.paid,
            },
            title: card.title,
            summary: `${name} (${fmtBrl(val)}) em ${group}`,
            card,
          },
        ],
      };
    }
    case "spend_plan_item": {
      const val = task.collectedSlots.value ?? 0;
      const item = task.collectedSlots.name ?? "item";
      const month = task.collectedSlots.month ?? planSnap.month;
      const matched = findItems(item, planSnap.items)[0];
      const tool = matched ? "update_plan_item" : "create_plan_item";
      const input = matched
        ? { mes: month, item_id: matched.id, nome: matched.name, somar_gasto: val, pago: true }
        : {
            mes: month,
            grupo: task.collectedSlots.group ?? planSnap.groups[0]?.name ?? "Geral",
            nome: item,
            planejado: val,
            gasto_real: val,
            pago: true,
          };
      const card: AgentCard = {
        id: `plan-spend-${task.id}`,
        kind: "plan_action",
        title: "Confirmar lançamento de gasto",
        value: fmtBrl(val),
        lines: [{ label: "Item", value: matched?.name ?? item }, { label: "Mês", value: month }],
        note: "Só salva depois da sua confirmação.",
      };
      return {
        reply: `Confirma registrar gasto de **${fmtBrl(val)}** em **${matched?.name ?? item}**?`,
        cards: [card],
        mutations: [{ id: actionId, tool, input, title: card.title, summary: `${fmtBrl(val)} em ${matched?.name ?? item}`, card }],
      };
    }
    case "mark_plan_item_paid": {
      const item = task.collectedSlots.name ?? "item";
      const val = task.collectedSlots.value;
      const month = task.collectedSlots.month ?? planSnap.month;
      const card: AgentCard = {
        id: `plan-paid-${task.id}`,
        kind: "plan_action",
        title: "Confirmar pagamento",
        ...(val ? { value: fmtBrl(val) } : {}),
        lines: [{ label: "Item", value: item }],
      };
      return {
        reply: `Confirma marcar **${item}**${val ? ` (${fmtBrl(val)})` : ""} como pago?`,
        cards: [card],
        mutations: [
          {
            id: actionId,
            tool: "mark_plan_item_paid",
            input: {
              mes: month,
              ...(task.collectedSlots.itemId ? { item_id: task.collectedSlots.itemId } : {}),
              nome: item,
              pago: true,
              ...(val ? { gasto_real: val } : {}),
            },
            title: card.title,
            summary: `Marcar ${item} como pago`,
            card,
          },
        ],
      };
    }
    case "create_plan_group": {
      const names = task.collectedSlots.names;
      const card: AgentCard = {
        id: `plan-group-${task.id}`,
        kind: "plan_action",
        title: "Confirmar criação de grupo",
        lines: [{ label: "Grupos", value: names.join(", ") }],
      };
      return {
        reply: `Confirma criar o(s) grupo(s) **${names.join(", ")}**?`,
        cards: [card],
        mutations: [
          {
            id: actionId,
            tool: "create_plan_group",
            input: { nomes: names },
            title: card.title,
            summary: `Criar grupo(s): ${names.join(", ")}`,
            card,
          },
        ],
      };
    }
    case "add_plan_income": {
      const val = task.collectedSlots.value ?? 0;
      const desc = task.collectedSlots.description ?? "Renda extra";
      const month = task.collectedSlots.month ?? planSnap.month;
      const card: AgentCard = {
        id: `plan-income-${task.id}`,
        kind: "plan_action",
        title: "Confirmar nova receita",
        value: fmtBrl(val),
        lines: [{ label: "Descrição", value: desc }, { label: "Mês", value: month }],
      };
      return {
        reply: `Confirma adicionar receita de **${fmtBrl(val)}** (${desc})?`,
        cards: [card],
        mutations: [
          {
            id: actionId,
            tool: "add_plan_income",
            input: { mes: month, descricao: desc, valor: val },
            title: card.title,
            summary: `Receita ${desc}: ${fmtBrl(val)}`,
            card,
          },
        ],
      };
    }
    default:
      return null;
  }
}

function buildMutationsFromPlanCommand(
  cmd: ReturnType<typeof parseGenie>,
  planSnap: PlanSnapshot,
): { reply: string; cards: AgentCard[]; mutations: PendingMutation[] } | null {
  const actionId = `act-${randomUUID().slice(0, 8)}`;
  const month = planSnap.month;

  if (cmd.kind === "addItems" && cmd.items.length > 0) {
    const group = cmd.group ?? planSnap.groups[0]?.name ?? "Geral";
    const total = cmd.items.reduce((s, i) => s + i.value, 0);
    const lines = cmd.items.slice(0, 5).map((i) => ({ label: i.name, value: fmtBrl(i.value) }));
    const card: AgentCard = {
      id: `plan-add-${actionId}`,
      kind: "plan_action",
      title: cmd.items.length === 1 ? `Criar ${cmd.items[0].name}` : `Criar ${cmd.items.length} itens`,
      value: fmtBrl(total),
      lines: [...lines, { label: "Grupo", value: group }],
      note: "Confirme para gravar no planejamento.",
    };
    return {
      reply:
        cmd.items.length === 1
          ? `Confirma criar **${cmd.items[0].name}** (${fmtBrl(cmd.items[0].value)}) no grupo **${group}**?`
          : `Confirma criar **${cmd.items.length} itens** (${fmtBrl(total)}) no grupo **${group}**?`,
      cards: [card],
      mutations: cmd.items.map((it, idx) => ({
        id: `${actionId}-${idx}`,
        tool: "create_plan_item",
        input: {
          mes: month,
          grupo: group,
          nome: it.name,
          ...(it.type ? { tipo: it.type } : {}),
          planejado: it.value,
        },
        title: card.title,
        summary: `${it.name} (${fmtBrl(it.value)}) em ${group}`,
        card,
      })),
    };
  }

  if (cmd.kind === "spend" && cmd.value != null) {
    const val = cmd.value;
    const groupObj = cmd.group
      ? planSnap.groups.find((g) => g.name.toLowerCase() === cmd.group?.toLowerCase())
      : undefined;
    const hit = findItems(cmd.name, planSnap.items, groupObj?.id)[0];
    const tool = hit ? "update_plan_item" : "create_plan_item";
    const input = hit
      ? { mes: month, item_id: hit.id, nome: hit.name, somar_gasto: val, pago: true }
      : {
          mes: month,
          grupo: cmd.group ?? planSnap.groups[0]?.name ?? "Geral",
          nome: cmd.name,
          planejado: val,
          gasto_real: val,
          pago: true,
        };
    const label = hit?.name ?? cmd.name;
    const card: AgentCard = {
      id: `plan-spend-${actionId}`,
      kind: "plan_action",
      title: "Confirmar gasto",
      value: fmtBrl(val),
      lines: [{ label: "Item", value: label }, { label: "Mês", value: month }],
    };
    return {
      reply: `Confirma registrar gasto de **${fmtBrl(val)}** em **${label}**?`,
      cards: [card],
      mutations: [{ id: actionId, tool, input, title: card.title, summary: `${fmtBrl(val)} em ${label}`, card }],
    };
  }

  if (cmd.kind === "markPaid") {
    const groupObj = cmd.group
      ? planSnap.groups.find((g) => g.name.toLowerCase() === cmd.group?.toLowerCase())
      : undefined;
    const hits = findItems(cmd.name, planSnap.items, groupObj?.id);
    if (hits.length === 1 || hits.some((h) => h.name.toLowerCase() === cmd.name.toLowerCase())) {
      const hit = hits.find((h) => h.name.toLowerCase() === cmd.name.toLowerCase()) ?? hits[0];
      const card: AgentCard = {
        id: `plan-paid-${actionId}`,
        kind: "plan_action",
        title: "Confirmar pagamento",
        ...(hit.planned > 0 ? { value: fmtBrl(hit.planned) } : {}),
        lines: [{ label: "Item", value: hit.name }],
      };
      return {
        reply: `Confirma marcar **${hit.name}** como pago?`,
        cards: [card],
        mutations: [
          {
            id: actionId,
            tool: "mark_plan_item_paid",
            input: { mes: month, item_id: hit.id, nome: hit.name, pago: true },
            title: card.title,
            summary: `Marcar ${hit.name} como pago`,
            card,
          },
        ],
      };
    }
  }

  if (cmd.kind === "createGroups" && cmd.names.length > 0) {
    const card: AgentCard = {
      id: `plan-grp-${actionId}`,
      kind: "plan_action",
      title: "Confirmar criação de grupo(s)",
      lines: [{ label: "Grupos", value: cmd.names.join(", ") }],
    };
    return {
      reply: `Confirma criar o(s) grupo(s) **${cmd.names.join(", ")}**?`,
      cards: [card],
      mutations: [
        {
          id: actionId,
          tool: "create_plan_group",
          input: { nomes: cmd.names },
          title: card.title,
          summary: `Criar grupo(s): ${cmd.names.join(", ")}`,
          card,
        },
      ],
    };
  }

  if (cmd.kind === "addIncome") {
    const desc = cmd.description ?? "Renda extra";
    const card: AgentCard = {
      id: `plan-inc-${actionId}`,
      kind: "plan_action",
      title: "Confirmar nova receita",
      value: fmtBrl(cmd.value),
      lines: [{ label: "Descrição", value: desc }, { label: "Mês", value: month }],
    };
    return {
      reply: `Confirma adicionar receita de **${fmtBrl(cmd.value)}** (${desc})?`,
      cards: [card],
      mutations: [
        {
          id: actionId,
          tool: "add_plan_income",
          input: { mes: month, descricao: desc, valor: cmd.value },
          title: card.title,
          summary: `Receita ${desc}: ${fmtBrl(cmd.value)}`,
          card,
        },
      ],
    };
  }

  if (cmd.kind === "remove") {
    if (cmd.what !== "group") {
      const hit = findItems(cmd.target, planSnap.items)[0];
      if (hit) {
        const card: AgentCard = {
          id: `plan-rem-${actionId}`,
          kind: "plan_action",
          title: "Confirmar exclusão de item",
          lines: [{ label: "Item", value: hit.name }],
        };
        return {
          reply: `Confirma remover **${hit.name}** do planejamento de ${month}?`,
          cards: [card],
          mutations: [
            {
              id: actionId,
              tool: "delete_plan_item",
              input: { mes: month, item_id: hit.id, nome: hit.name },
              title: card.title,
              summary: `Remover ${hit.name}`,
              card,
            },
          ],
        };
      }
    }
    if (cmd.what !== "item") {
      const hitGroup = planSnap.groups.find((g) => g.name.toLowerCase() === cmd.target.toLowerCase());
      if (hitGroup) {
        const card: AgentCard = {
          id: `plan-remg-${actionId}`,
          kind: "plan_action",
          title: "Confirmar exclusão de grupo",
          lines: [{ label: "Grupo", value: hitGroup.name }],
          note: "Os itens dentro do grupo também serão removidos.",
        };
        return {
          reply: `Confirma apagar o grupo **${hitGroup.name}** e seus itens?`,
          cards: [card],
          mutations: [
            {
              id: actionId,
              tool: "delete_plan_group",
              input: { grupo_id: hitGroup.id, nome: hitGroup.name },
              title: card.title,
              summary: `Remover grupo ${hitGroup.name}`,
              card,
            },
          ],
        };
      }
    }
  }

  return null;
}

function buildCompletedSlotSummary(task: PendingTask): {
  reply: string;
  cards: AgentCard[];
  actions: AgentAction[];
  layer: string;
} {
  switch (task.taskType) {
    case "create_plan_item": {
      const val = task.collectedSlots.value ?? 0;
      const group = task.collectedSlots.group ?? "Geral";
      const name = task.collectedSlots.name ?? "Novo item";
      return {
        layer: "slots",
        reply: `Tudo pronto para criar **${name}** (${fmtBrl(val)}) no grupo **${group}**. Deseja confirmar?`,
        cards: [
          {
            id: `plan-create-${task.id}`,
            kind: "plan_action",
            title: "Criar item no planejamento",
            value: fmtBrl(val),
            lines: [
              { label: "Item", value: name },
              { label: "Grupo", value: group },
            ],
            note: "Ação reversível no planejamento — só aplica após sua confirmação.",
          },
        ],
        actions: [],
      };
    }
    case "spend_plan_item": {
      const val = task.collectedSlots.value ?? 0;
      const item = task.collectedSlots.name ?? "item";
      return {
        layer: "slots",
        reply: `Tudo pronto para registrar gasto de **${fmtBrl(val)}** em **${item}**. Deseja confirmar?`,
        cards: [
          {
            id: `plan-spend-${task.id}`,
            kind: "plan_action",
            title: "Registrar gasto",
            value: fmtBrl(val),
            lines: [{ label: "Item", value: item }],
          },
        ],
        actions: [],
      };
    }
    case "mark_plan_item_paid": {
      const item = task.collectedSlots.name ?? "item";
      const val = task.collectedSlots.value;
      return {
        layer: "slots",
        reply: `Marcar **${item}**${val ? ` (${fmtBrl(val)})` : ""} como pago no planejamento?`,
        cards: [
          {
            id: `plan-paid-${task.id}`,
            kind: "plan_action",
            title: "Marcar como pago",
            ...(val ? { value: fmtBrl(val) } : {}),
            lines: [{ label: "Item", value: item }],
          },
        ],
        actions: [],
      };
    }
    case "create_plan_group": {
      const names = task.collectedSlots.names.join(", ");
      return {
        layer: "slots",
        reply: `Criar o(s) grupo(s) **${names}** no planejamento?`,
        cards: [
          {
            id: `plan-group-${task.id}`,
            kind: "plan_action",
            title: "Criar grupo(s)",
            lines: [{ label: "Grupos", value: names }],
          },
        ],
        actions: [],
      };
    }
    case "add_plan_income": {
      const val = task.collectedSlots.value ?? 0;
      const desc = task.collectedSlots.description ?? "Renda extra";
      return {
        layer: "slots",
        reply: `Registrar entrada de **${fmtBrl(val)}** (${desc}) no mês?`,
        cards: [
          {
            id: `plan-income-${task.id}`,
            kind: "plan_action",
            title: "Adicionar receita",
            value: fmtBrl(val),
            lines: [{ label: "Descrição", value: desc }],
          },
        ],
        actions: [],
      };
    }
    case "configure_goal_profile": {
      const goal = task.collectedSlots.objetivo ?? "meta financeira";
      const val = task.collectedSlots.metaRendaMensal ? fmtBrl(task.collectedSlots.metaRendaMensal) : "valor a definir";
      const prazo = task.collectedSlots.prazoMeses ? `${task.collectedSlots.prazoMeses} meses` : "prazo flexível";
      return {
        layer: "slots",
        reply: `Anotado: objetivo **${goal}**, meta mensal de **${val}** em **${prazo}**. Você pode acompanhar e ajustar essa meta na aba Metas.`,
        cards: [
          {
            id: `goal-profile-${task.id}`,
            kind: "deep_link",
            title: `Meta: ${goal}`,
            value: val,
            lines: [{ label: "Prazo", value: prazo }],
          },
        ],
        actions: [{ label: "Abrir Metas", kind: "navigate", href: "/metas" }],
      };
    }
    case "finance_simulation": {
      return {
        layer: "slots",
        reply: "Simulação concluída.",
        cards: [],
        actions: [],
      };
    }
  }
}

function tryStartSlotTask(
  surface: AgentSurface,
  q: string,
  planSnap: PlanSnapshot,
  cdi: number,
  nowMs: number,
): PendingTask | null {
  if (surface === "planejamento") {
    const groups = planSnap.groups.map((g) => g.name);
    const cmd = parseGenie(q, groups, cdi);
    if (cmd.kind === "draftItem") {
      const hasName = Boolean(cmd.name);
      const missing: string[] = [];
      if (!hasName) missing.push("name");
      missing.push("value");
      if (!cmd.group && groups.length > 1) missing.push("group");
      return createPendingTask({
        taskType: "create_plan_item",
        surface: "planejamento",
        collectedSlots: {
          name: cmd.name ?? null,
          value: null,
          type: null,
          group: cmd.group ?? null,
          month: planSnap.month,
          paid: false,
        },
        missingSlots: missing,
        prompt: hasName
          ? `Quanto planejar para ${cmd.name}?`
          : `Qual item e quanto planejar${cmd.group ? ` em ${cmd.group.toUpperCase()}` : ""}?`,
        hint: hasName ? "Só o valor, por exemplo 55." : "Exemplo: Netflix 55.",
        nowMs,
      });
    }
    if (cmd.kind === "draftSpend") {
      const hasName = Boolean(cmd.name);
      return createPendingTask({
        taskType: "spend_plan_item",
        surface: "planejamento",
        collectedSlots: {
          name: cmd.name ?? null,
          value: null,
          group: cmd.group ?? null,
          month: planSnap.month,
        },
        missingSlots: hasName ? ["value"] : ["name", "value"],
        prompt: hasName ? `Quanto você gastou em ${cmd.name}?` : "Em qual item você gastou e quanto?",
        hint: "Só o valor, por exemplo 80.",
        nowMs,
      });
    }
    if (cmd.kind === "draftIncome") {
      return createPendingTask({
        taskType: "add_plan_income",
        surface: "planejamento",
        collectedSlots: { description: null, value: null, month: planSnap.month },
        missingSlots: ["value"],
        prompt: "Qual o valor da renda que você quer adicionar?",
        hint: "Só o valor, por exemplo 5.000.",
        nowMs,
      });
    }
    if (cmd.kind === "createGroups" && cmd.names.length === 0) {
      return createPendingTask({
        taskType: "create_plan_group",
        surface: "planejamento",
        collectedSlots: { names: [] },
        missingSlots: ["names"],
        prompt: "Qual o nome do grupo?",
        hint: 'Pode mandar mais de um: "Lazer e Saúde".',
        nowMs,
      });
    }
    if (cmd.kind === "markPaid") {
      const groupId = cmd.group ? planSnap.groups.find((g) => g.name.toLowerCase() === cmd.group?.toLowerCase())?.id : null;
      const hits = findItems(cmd.name, planSnap.items, groupId);
      if (hits.length > 1) {
        const exact = hits.find((h) => h.name.toLowerCase() === cmd.name.toLowerCase());
        if (!exact) {
          const groupLabel = (gid: string) => planSnap.groups.find((g) => g.id === gid)?.name ?? "Geral";
          return createPendingTask({
            taskType: "mark_plan_item_paid",
            surface: "planejamento",
            collectedSlots: {
              name: cmd.name,
              itemId: null,
              group: cmd.group ?? null,
              value: null,
              month: planSnap.month,
            },
            missingSlots: ["itemId"],
            prompt: `Encontrei mais de um item parecido com "${cmd.name}". Qual deles você pagou?`,
            chips: hits.slice(0, 4).map((h) => `${h.name} (${groupLabel(h.groupId)})`),
            candidates: hits.slice(0, 6).map((h) => ({
              id: h.id,
              label: `${h.name} (${groupLabel(h.groupId)})`,
              groupName: groupLabel(h.groupId),
              planned: h.planned,
              actual: h.actual,
            })),
            nowMs,
          });
        }
      }
    }
  } else {
    const missing = missingPeriodReply(q);
    if (missing) {
      const valMatch = q.match(/R?\$?\s*(\d[\d.,]*)/i);
      const rawVal = valMatch?.[1]?.replace(/\./g, "").replace(",", ".");
      const valor = rawVal ? Number(rawVal) : undefined;
      return createPendingTask({
        taskType: "finance_simulation",
        surface,
        collectedSlots: {
          originalQuestion: q,
          valor: valor && Number.isFinite(valor) && valor > 0 ? valor : null,
          produto: null,
          meses: null,
          dias: null,
        },
        missingSlots: ["meses"],
        prompt: "Por quanto tempo você quer simular?",
        hint: "Diga o prazo, por exemplo: 30 dias, 6 meses ou 1 ano.",
        chips: ["30 dias", "6 meses", "1 ano"],
        nowMs,
      });
    }
  }
  return null;
}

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
  pendingTask: PendingTask | null;
  pendingConfirm: { actionId: string; title: string; summary: string } | null;
  planMutated: boolean;
}> {
  const checkpointer = deps.checkpointer ?? new PostgresCheckpointSaver();
  const getRates = deps.getRates ?? (() => fetchMarketRates().catch(() => null));
  const getSnapshot = deps.getSnapshot ?? ((uid: string) => getCachedSnapshot(uid));
  const llmStep = deps.llmStep ?? stepAgentLlm;
  const llmIsOn = deps.isLlmEnabled ?? llmEnabled;
  const requestedMonth =
    typeof deps.pageContext?.month === "string"
      ? deps.pageContext.month
      : typeof deps.pageContext?.mes === "string"
        ? deps.pageContext.mes
        : undefined;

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
      const nowMs = deps.nowMs ?? Date.now();
      const rates = await loadRates();
      const cdi = rates?.cdiAnual ?? FALLBACK_CDI;

      // 0. Verifica se existe pendência ativa (não expirada) no checkpoint.
      const activePending =
        state.pendingTask && !isPendingExpired(state.pendingTask, nowMs) ? state.pendingTask : null;

      let planSnapCache: PlanSnapshot | null | undefined;
      const loadPlanSnap = async (): Promise<PlanSnapshot> => {
        if (planSnapCache !== undefined) return planSnapCache ?? EMPTY_PLAN;
        planSnapCache = deps.getPlanSnapshot ? await deps.getPlanSnapshot(state.userId, requestedMonth) : null;
        return planSnapCache ?? EMPTY_PLAN;
      };

      let effectiveQ = q;
      let escapedPending: PendingTask | null = null;
      let clearedExpiredOrCompleted = state.pendingTask !== null && activePending === null;

      if (activePending) {
        // Pedido explícito de retomada após um escape de assunto
        if (/^(retomar|continuar|voltar)(\b|:)/i.test(q)) {
          return {
            route: "deterministic" as const,
            layer: "slots",
            reply: `Retomando: ${activePending.prompt}`,
            cards: [],
            actions: buildSlotPromptActions(activePending.chips),
            toolsUsed: [],
            tokensIn: 0,
            tokensOut: 0,
            provider: null,
            model: null,
            estimatedCostUsd: 0,
            status: "ok" as const,
            error: null,
            pendingToolCalls: [],
            pendingMutations: [],
            planMutated: false,
            pendingTask: activePending,
            escapedPending: null,
          };
        }

        const plan =
          state.surface === "planejamento" || activePending.surface === "planejamento"
            ? await loadPlanSnap()
            : EMPTY_PLAN;
        const groupNames = plan.groups.map((g) => g.name);
        const decision = detectTopicEscape(q, activePending, { groupNames, cdiAnual: cdi });

        if (decision === "cancel") {
          return {
            route: "deterministic" as const,
            layer: "slots",
            reply: "Certo, cancelei o que estava pendente. Como posso ajudar agora?",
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
            pendingMutations: [],
            planMutated: false,
            pendingTask: null,
            escapedPending: null,
          };
        }

        if (decision === "continue") {
          const merged = mergePendingSlot(activePending, q, { groupNames, cdiAnual: cdi, nowMs });
          if (merged.kind === "needs_more" || merged.kind === "invalid") {
            const replyText = merged.hint ? `${merged.prompt}\n\n_${merged.hint}_` : merged.prompt;
            const chips = merged.kind === "needs_more" ? merged.chips : merged.task.chips;
            return {
              route: "deterministic" as const,
              layer: "slots",
              reply: replyText,
              cards: [],
              actions: buildSlotPromptActions(chips),
              toolsUsed: [],
              tokensIn: 0,
              tokensOut: 0,
              provider: null,
              model: null,
              estimatedCostUsd: 0,
              status: "ok" as const,
              error: null,
              pendingToolCalls: [],
              pendingMutations: [],
              planMutated: false,
              pendingTask: merged.task,
              escapedPending: null,
            };
          }

          // Slot completo!
          clearedExpiredOrCompleted = true;
          if (merged.task.taskType === "finance_simulation") {
            const periodText = merged.task.collectedSlots.dias
              ? `${merged.task.collectedSlots.dias} dias`
              : `${merged.task.collectedSlots.meses ?? 12} meses`;
            effectiveQ = `${merged.task.collectedSlots.originalQuestion} em ${periodText}`;
          } else {
            const mutPlan = buildMutationsFromSlotTask(merged.task, plan);
            if (mutPlan && mutPlan.mutations.length > 0) {
              const firstActionId = mutPlan.mutations[0].id;
              return {
                route: "deterministic" as const,
                layer: "plan_confirm",
                reply: mutPlan.reply,
                cards: mutPlan.cards,
                actions: buildConfirmActions(firstActionId),
                toolsUsed: [],
                tokensIn: 0,
                tokensOut: 0,
                provider: null,
                model: null,
                estimatedCostUsd: 0,
                status: "interrupt" as const,
                error: null,
                pendingToolCalls: [],
                pendingMutations: mutPlan.mutations,
                planMutated: false,
                pendingTask: null,
                escapedPending: null,
              };
            }
            const summary = buildCompletedSlotSummary(merged.task);
            return {
              route: "deterministic" as const,
              layer: summary.layer,
              reply: summary.reply,
              cards: summary.cards,
              actions: summary.actions,
              toolsUsed: [],
              tokensIn: 0,
              tokensOut: 0,
              provider: null,
              model: null,
              estimatedCostUsd: 0,
              status: "ok" as const,
              error: null,
              pendingToolCalls: [],
              pendingMutations: [],
              planMutated: false,
              pendingTask: null,
              escapedPending: null,
            };
          }
        } else {
          // Mudança de assunto: responde à nova pergunta preservando a pendência no checkpoint.
          escapedPending = activePending;
        }
      }

      const nextPendingOnNormalExit = escapedPending ? escapedPending : clearedExpiredOrCompleted ? null : activePending;

      // 1. Guarda de conformidade sempre vem primeiro.
      const refusal = complianceRefusal(effectiveQ);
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
          pendingMutations: [],
          planMutated: false,
          pendingTask: nextPendingOnNormalExit,
          escapedPending,
        };
      }

      // 1b. Verifica se a nova mensagem inicia um fluxo de slots incompleto (1 pergunta por turno).
      const planForStart = state.surface === "planejamento" ? await loadPlanSnap() : EMPTY_PLAN;
      const startedSlot = tryStartSlotTask(state.surface, effectiveQ, planForStart, cdi, nowMs);
      if (startedSlot) {
        const replyText = startedSlot.hint ? `${startedSlot.prompt}\n\n_${startedSlot.hint}_` : startedSlot.prompt;
        return {
          route: "deterministic" as const,
          layer: "slots",
          reply: replyText,
          cards: [],
          actions: buildSlotPromptActions(startedSlot.chips),
          toolsUsed: [],
          tokensIn: 0,
          tokensOut: 0,
          provider: null,
          model: null,
          estimatedCostUsd: 0,
          status: "ok" as const,
          error: null,
          pendingToolCalls: [],
          pendingMutations: [],
          planMutated: false,
          pendingTask: startedSlot,
          escapedPending: null,
        };
      }

      // 2. Superfície planejamento (Muvo Gênio): cálculos determinísticos + mutações via interrupt/confirmação.
      if (state.surface === "planejamento") {
        const planSnap = await loadPlanSnap();
        const groups = planSnap.groups.map((g) => g.name);
        const cmd = parseGenie(effectiveQ, groups, cdi);

        const mutPlan = buildMutationsFromPlanCommand(cmd, planSnap);
        if (mutPlan && mutPlan.mutations.length > 0) {
          deps.onStatus?.("deterministic", "Preparando confirmação...");
          const firstActionId = mutPlan.mutations[0].id;
          return {
            route: "deterministic" as const,
            layer: "plan_confirm",
            reply: mutPlan.reply,
            cards: mutPlan.cards,
            actions: buildConfirmActions(firstActionId),
            toolsUsed: [],
            tokensIn: 0,
            tokensOut: 0,
            provider: null,
            model: null,
            estimatedCostUsd: 0,
            status: "interrupt" as const,
            error: null,
            pendingToolCalls: [],
            pendingMutations: mutPlan.mutations,
            planMutated: false,
            pendingTask: nextPendingOnNormalExit,
            escapedPending,
          };
        }

        if (cmd.kind !== "unknown" && (PLAN_CALC_KINDS.has(cmd.kind) || deps.getPlanSnapshot)) {
          const ans = answer(cmd, planSnap, cdi);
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
              pendingMutations: [],
              planMutated: false,
              pendingTask: nextPendingOnNormalExit,
              escapedPending,
            };
          }
        }
      }

      // 3. Superfície investimentos / whatsapp / voz: reproduz a cascata determinística do Assistente Muvo.
      if (state.surface !== "planejamento") {
        const market = rates ? marketRateReply(effectiveQ, rates) : null;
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
            pendingTask: nextPendingOnNormalExit,
            escapedPending,
          };
        }

        const intent = detectIntent(effectiveQ);
        if (PORTFOLIO_INTENTS.includes(intent)) {
          deps.onStatus?.("deterministic", "Consultando sua carteira...");
          const snap = await getSnapshot(state.userId);
          const msg = await portfolioReply(intent, snap, effectiveQ);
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
            pendingTask: nextPendingOnNormalExit,
            escapedPending,
          };
        }

        if (intent === "help" && isPortfolioQuery(effectiveQ)) {
          deps.onStatus?.("deterministic", "Consultando sua carteira...");
          const snap = await getSnapshot(state.userId);
          const hit = localPortfolioHit(effectiveQ, botContextFromSnapshot(snap));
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
              pendingTask: nextPendingOnNormalExit,
              escapedPending,
            };
          }
          if (hit?.kind === "intent" && PORTFOLIO_INTENTS.includes(hit.intent)) {
            const msg = await portfolioReply(hit.intent, snap, effectiveQ);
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
              pendingTask: nextPendingOnNormalExit,
              escapedPending,
            };
          }
        }

        const historyMsgs: ChatMessage[] = [
          ...state.messages.map((m) => ({ role: m.role, content: m.content })),
          { role: "user", content: effectiveQ },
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
            pendingTask: nextPendingOnNormalExit,
            escapedPending,
          };
        }

        const kw: Intent | null = keywordIntent(effectiveQ);
        if (kw && PORTFOLIO_INTENTS.includes(kw)) {
          deps.onStatus?.("deterministic", "Consultando sua carteira...");
          const snap = await getSnapshot(state.userId);
          const msg = await portfolioReply(kw, snap, effectiveQ);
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
            pendingTask: nextPendingOnNormalExit,
            escapedPending,
          };
        }

        // 3b. Base de conhecimento curada (RAG pgvector / fallback local com citação datada)
        if (!/\b(?:minha|meu|meus|minhas|monta|monte|estrat[eé]gia|aposentadoria|combinando)\b/i.test(effectiveQ)) {
          const kb = await searchKnowledgeBase(effectiveQ, { limit: 2 }).catch(() => null);
          const strongHits = (kb?.hits ?? []).filter((h) => h.score >= 0.95);
          const kbText = formatKnowledgeReply(strongHits);
          if (kbText) {
            deps.onStatus?.("deterministic", "Consultando base curada...");
            return {
              route: "deterministic" as const,
              layer: "knowledge_rag",
              reply: kbText,
              cards: [],
              actions: [],
              toolsUsed: [{ name: "search_knowledge", risk: "read" as const, ok: true, durationMs: 0 }],
              tokensIn: 0,
              tokensOut: 0,
              provider: null,
              model: null,
              estimatedCostUsd: 0,
              status: "ok" as const,
              error: null,
              pendingToolCalls: [],
              pendingTask: nextPendingOnNormalExit,
              escapedPending,
            };
          }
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
          content: redactPii(redactNames(effectiveQ, deps.userFullName)),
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
        pendingTask: nextPendingOnNormalExit,
        escapedPending,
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
        redactNames(
          buildMuvoSystemPrompt(state.surface, deps.userFirstName ?? deps.userFullName, deps.pageContext),
          deps.userFullName,
        ),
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
      const mutations: PendingMutation[] = [...state.pendingMutations];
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

        if (risk === "write_confirm") {
          const actionId = `act-${call.id}`;
          const inputObj = (call.input && typeof call.input === "object" ? call.input : {}) as Record<string, unknown>;
          const summary =
            typeof inputObj.nome === "string"
              ? `${call.name}: ${inputObj.nome}`
              : Array.isArray(inputObj.nomes)
                ? `${call.name}: ${inputObj.nomes.join(", ")}`
                : call.name;
          const card: AgentCard = {
            id: `plan-llm-${call.id}`,
            kind: "plan_action",
            title: "Confirmar alteração no planejamento",
            lines: [{ label: "Ação", value: summary }],
            note: "Só salva após sua confirmação.",
          };
          nextCards.push(card);
          mutations.push({
            id: actionId,
            tool: call.name,
            input: inputObj,
            title: card.title,
            summary,
            card,
          });
          continue;
        }

        deps.onStatus?.("tool", `Consultando ${call.name}...`, call.name);
        const t0 = Date.now();
        const executed = await toolRunner.execute(call.name, call.input).catch((e: unknown) => ({
          output: `Erro: ${e instanceof Error ? e.message : "falha na ferramenta"}`,
          ok: false,
          blocked: false,
          requiresConfirmation: false,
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

      if (mutations.length > 0) {
        return {
          cards: nextCards,
          actions: buildConfirmActions(mutations[0].id),
          toolsUsed: audit,
          pendingToolCalls: [],
          pendingMutations: mutations,
          reply: state.reply || `Confirma executar: **${mutations.map((m) => m.summary).join("; ")}**?`,
          status: "interrupt" as const,
        };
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
    .addNode("human_confirm", async (state) => {
      const mutations = state.pendingMutations ?? [];
      if (mutations.length === 0) {
        return { pendingMutations: [], status: "ok" as const };
      }

      const first = mutations[0];
      const decision = interrupt({
        actionId: first.id,
        title: first.title,
        summary: mutations.map((m) => m.summary).join("; "),
        mutations: mutations.map((m) => ({ id: m.id, tool: m.tool, summary: m.summary })),
      }) as { approved?: boolean; silent?: boolean } | undefined;

      if (!decision?.approved) {
        return {
          pendingMutations: [],
          planMutated: false,
          cards: [],
          actions: [],
          status: "ok" as const,
          layer: "plan_cancelled",
          reply: decision?.silent
            ? state.reply
            : "Certo, não apliquei essa alteração no planejamento.",
        };
      }

      const executedCards: AgentCard[] = [];
      const audit: ToolAuditEntry[] = [...state.toolsUsed];
      const errors: string[] = [];

      for (const mut of mutations) {
        deps.onStatus?.("tool", `Aplicando ${mut.tool}...`, mut.tool);
        const t0 = Date.now();
        const res = await toolRunner.execute(mut.tool, mut.input, { confirmed: true }).catch((e: unknown) => ({
          output: JSON.stringify({ erro: e instanceof Error ? e.message : "falha ao aplicar alteração" }),
          ok: false,
          blocked: false,
          card: undefined,
          action: undefined,
        }));
        audit.push({
          name: mut.tool,
          risk: toolRunner.riskOf(mut.tool) ?? "write_confirm",
          ok: res.ok,
          durationMs: Date.now() - t0,
          blocked: res.blocked,
        });
        if (res.card) executedCards.push(res.card);
        if (!res.ok) {
          try {
            const parsed = JSON.parse(res.output) as { erro?: string };
            errors.push(parsed.erro ?? "Não consegui aplicar a alteração.");
          } catch {
            errors.push(res.output);
          }
        }
      }

      if (errors.length > 0 && executedCards.length === 0) {
        return {
          pendingMutations: [],
          planMutated: false,
          cards: [],
          actions: [],
          toolsUsed: audit,
          status: "ok" as const,
          layer: "plan_error",
          reply: errors.join(" "),
        };
      }

      return {
        pendingMutations: [],
        planMutated: executedCards.length > 0,
        cards: executedCards,
        actions: [],
        toolsUsed: audit,
        status: "ok" as const,
        layer: "plan_executed",
        reply:
          errors.length > 0
            ? `Apliquei parte das alterações, com aviso: ${errors.join(" ")}`
            : `Pronto! Salvei no seu planejamento: **${mutations.map((m) => m.summary).join("; ")}**.`,
      };
    })
    .addNode("validate_output", async (state) => {
      deps.onStatus?.("validating", "Finalizando resposta...");
      let cleanReply =
        redactPii(redactNames(state.reply, deps.userFullName)).trim() ||
        "Posso ajudar com sua carteira, contas de rendimento ou planejamento mensal. Como quer começar?";
      let finalActions = state.actions;

      if (state.escapedPending) {
        const desc = describePendingTask(state.escapedPending);
        cleanReply = `${cleanReply}\n\n_Você ainda tem uma etapa pendente (${desc}). Diga "retomar" para continuar ou "cancelar" para descartar._`;
        const extra = buildEscapeActions(state.escapedPending);
        const existingLabels = new Set(finalActions.map((a) => a.label));
        finalActions = [...finalActions, ...extra.filter((a) => !existingLabels.has(a.label))];
      }

      const now = new Date().toISOString();
      return {
        reply: cleanReply,
        actions: finalActions,
        escapedPending: null,
        messages: [
          { role: "user" as const, content: state.question, ts: now },
          { role: "assistant" as const, content: cleanReply, ts: now },
        ],
      };
    })
    .addEdge(START, "route_intent")
    .addConditionalEdges(
      "route_intent",
      (state) => {
        if ((state.pendingMutations?.length ?? 0) > 0) return "human_confirm";
        return state.route === "deterministic" ? "validate_output" : "agent_llm";
      },
      {
        human_confirm: "human_confirm",
        validate_output: "validate_output",
        agent_llm: "agent_llm",
      },
    )
    .addConditionalEdges(
      "agent_llm",
      (state) => (state.pendingToolCalls.length > 0 ? "execute_tools" : "validate_output"),
      {
        execute_tools: "execute_tools",
        validate_output: "validate_output",
      },
    )
    .addConditionalEdges(
      "execute_tools",
      (state) => ((state.pendingMutations?.length ?? 0) > 0 ? "human_confirm" : "agent_llm"),
      {
        human_confirm: "human_confirm",
        agent_llm: "agent_llm",
      },
    )
    .addEdge("human_confirm", "validate_output")
    .addEdge("validate_output", END);

  const app = workflow.compile({ checkpointer });
  const config = { configurable: { thread_id: input.threadId } };

  type GraphInvokeResult = AgentGraphState & {
    __interrupt__?: { id?: string; value?: { actionId?: string; title?: string; summary?: string } }[];
  };

  let finalState: GraphInvokeResult;
  const existingSnapshot = await app.getState(config).catch(() => null);
  const isInterrupted = Boolean(existingSnapshot?.next?.includes("human_confirm"));

  const qNorm = input.question.trim().toLowerCase().replace(/[?!.]+$/, "");
  const textApproved = /^(?:sim|s|confirmar|confirmo|pode|pode confirmar|ok|beleza|manda)$/.test(qNorm)
    ? true
    : /^(?:nao|não|n|cancelar|cancela|descartar|esquece)$/.test(qNorm)
      ? false
      : null;

  if (isInterrupted && (deps.confirmAction || textApproved !== null)) {
    const approved = deps.confirmAction ? deps.confirmAction.approved : Boolean(textApproved);
    finalState = (await app.invoke(new Command({ resume: { approved } }), config)) as GraphInvokeResult;
  } else {
    if (isInterrupted) {
      // Usuário mudou de assunto com um card de confirmação aberto -> limpa interrupt anterior sem mutar o banco.
      await app.invoke(new Command({ resume: { approved: false, silent: true } }), config);
    }

    const invokeInput: Partial<AgentGraphState> & {
      userId: string;
      threadId: string;
      surface: AgentSurface;
      question: string;
    } = {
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
      escapedPending: null,
      pendingMutations: [],
      planMutated: false,
    };
    if (deps.pendingTaskOverride !== undefined) {
      invokeInput.pendingTask = deps.pendingTaskOverride;
    }

    finalState = (await app.invoke(invokeInput, config)) as GraphInvokeResult;
  }

  const intr = finalState.__interrupt__?.[0]?.value;
  const pendingConfirm =
    intr && intr.actionId
      ? {
          actionId: String(intr.actionId),
          title: String(intr.title ?? "Confirmar alteração"),
          summary: String(intr.summary ?? ""),
        }
      : null;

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
    status: pendingConfirm ? "interrupt" : finalState.status,
    error: finalState.error,
    messages: finalState.messages,
    pendingTask: finalState.pendingTask ?? null,
    pendingConfirm,
    planMutated: Boolean(finalState.planMutated),
  };
}
