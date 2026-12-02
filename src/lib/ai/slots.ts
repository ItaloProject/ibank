import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { AgentSurface } from "@/lib/ai/agent-sse";
import { normalize, parseNumber } from "@/lib/genie/calc";
import { findGroup, parseGenie } from "@/lib/genie/parse";
import { complianceRefusal, marketRateReply } from "@/lib/ai/knowledge";
import { detectIntent, isPortfolioQuery } from "@/lib/bot-intent";
import { PORTFOLIO_INTENTS } from "@/lib/server/bot-portfolio";
import { findTerms } from "@/lib/glossary";

export const DEFAULT_PENDING_TTL_MS = 24 * 60 * 60 * 1000; // 24 horas

export const PendingCandidateSchema = z.object({
  id: z.string().min(1),
  label: z.string().min(1),
  groupName: z.string().optional(),
  planned: z.number().optional(),
  actual: z.number().optional(),
});

export type PendingCandidate = z.infer<typeof PendingCandidateSchema>;

export const CreatePlanItemSlotsSchema = z.object({
  name: z.string().trim().min(1).max(120).nullable().default(null),
  value: z.number().positive().max(1_000_000_000).nullable().default(null),
  type: z.enum(["fixo", "variavel"]).nullable().default(null),
  group: z.string().trim().min(1).max(80).nullable().default(null),
  month: z.string().regex(/^\d{4}-\d{2}$/).nullable().default(null),
  paid: z.boolean().default(false),
});

export const SpendPlanItemSlotsSchema = z.object({
  name: z.string().trim().min(1).max(120).nullable().default(null),
  value: z.number().positive().max(1_000_000_000).nullable().default(null),
  group: z.string().trim().min(1).max(80).nullable().default(null),
  month: z.string().regex(/^\d{4}-\d{2}$/).nullable().default(null),
});

export const MarkPlanItemPaidSlotsSchema = z.object({
  name: z.string().trim().min(1).max(120).nullable().default(null),
  itemId: z.string().trim().min(1).nullable().default(null),
  group: z.string().trim().min(1).max(80).nullable().default(null),
  value: z.number().positive().max(1_000_000_000).nullable().default(null),
  month: z.string().regex(/^\d{4}-\d{2}$/).nullable().default(null),
});

export const CreatePlanGroupSlotsSchema = z.object({
  names: z.array(z.string().trim().min(1).max(60)).default([]),
});

export const AddPlanIncomeSlotsSchema = z.object({
  description: z.string().trim().min(1).max(120).nullable().default(null),
  value: z.number().positive().max(1_000_000_000).nullable().default(null),
  month: z.string().regex(/^\d{4}-\d{2}$/).nullable().default(null),
});

export const ConfigureGoalProfileSlotsSchema = z.object({
  metaRendaMensal: z.number().positive().max(10_000_000).nullable().default(null),
  perfilRisco: z.enum(["conservador", "moderado", "arrojado"]).nullable().default(null),
  objetivo: z.string().trim().min(1).max(160).nullable().default(null),
  prazoMeses: z.number().int().positive().max(600).nullable().default(null),
});

export const FinanceSimulationSlotsSchema = z.object({
  originalQuestion: z.string().trim().min(1).max(500),
  valor: z.number().positive().max(1_000_000_000).nullable().default(null),
  produto: z.enum(["cdb", "lci", "lca", "tesouro", "poupanca", "lc", "rdb", "debenture"]).nullable().default(null),
  meses: z.number().int().positive().max(600).nullable().default(null),
  dias: z.number().int().positive().max(720).nullable().default(null),
});

const BasePendingFields = {
  id: z.string().min(1),
  surface: z.enum(["investimentos", "planejamento", "whatsapp", "voz"]),
  missingSlots: z.array(z.string().min(1)),
  prompt: z.string().min(1),
  hint: z.string().optional(),
  chips: z.array(z.string()).max(6).optional(),
  candidates: z.array(PendingCandidateSchema).max(6).optional(),
  createdAt: z.string().datetime(),
  expiresAt: z.string().datetime(),
};

export const PendingTaskSchema = z.discriminatedUnion("taskType", [
  z.object({
    ...BasePendingFields,
    taskType: z.literal("create_plan_item"),
    collectedSlots: CreatePlanItemSlotsSchema,
  }),
  z.object({
    ...BasePendingFields,
    taskType: z.literal("spend_plan_item"),
    collectedSlots: SpendPlanItemSlotsSchema,
  }),
  z.object({
    ...BasePendingFields,
    taskType: z.literal("mark_plan_item_paid"),
    collectedSlots: MarkPlanItemPaidSlotsSchema,
  }),
  z.object({
    ...BasePendingFields,
    taskType: z.literal("create_plan_group"),
    collectedSlots: CreatePlanGroupSlotsSchema,
  }),
  z.object({
    ...BasePendingFields,
    taskType: z.literal("add_plan_income"),
    collectedSlots: AddPlanIncomeSlotsSchema,
  }),
  z.object({
    ...BasePendingFields,
    taskType: z.literal("configure_goal_profile"),
    collectedSlots: ConfigureGoalProfileSlotsSchema,
  }),
  z.object({
    ...BasePendingFields,
    taskType: z.literal("finance_simulation"),
    collectedSlots: FinanceSimulationSlotsSchema,
  }),
]);

export type PendingTask = z.infer<typeof PendingTaskSchema>;
export type PendingTaskType = PendingTask["taskType"];

/** Formato antigo salvo no localStorage do `plan-genie.tsx`. */
export const LegacyGeniePendingSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("groupName") }),
  z.object({ kind: z.literal("item"), group: z.string().nullable() }),
  z.object({ kind: z.literal("itemValue"), name: z.string(), group: z.string().nullable() }),
  z.object({ kind: z.literal("spendValue"), name: z.string(), group: z.string().nullable() }),
  z.object({ kind: z.literal("incomeValue"), description: z.string().nullable() }),
]);

export type LegacyGeniePending = z.infer<typeof LegacyGeniePendingSchema>;

export function isPendingExpired(task: Pick<PendingTask, "expiresAt">, nowMs = Date.now()): boolean {
  const exp = Date.parse(task.expiresAt);
  if (!Number.isFinite(exp)) return true;
  return exp <= nowMs;
}

export function parsePendingTask(raw: unknown, nowMs = Date.now()): PendingTask | null {
  if (!raw) return null;
  const parsed = PendingTaskSchema.safeParse(raw);
  if (!parsed.success) return null;
  if (isPendingExpired(parsed.data, nowMs)) return null;
  return parsed.data;
}

type CreatePendingInput = {
  id?: string;
  taskType: PendingTaskType;
  surface: AgentSurface;
  collectedSlots: Record<string, unknown>;
  missingSlots: string[];
  prompt: string;
  hint?: string;
  chips?: string[];
  candidates?: PendingCandidate[];
  nowMs?: number;
  ttlMs?: number;
};

export function createPendingTask(input: CreatePendingInput): PendingTask {
  const now = input.nowMs ?? Date.now();
  const ttl = input.ttlMs ?? DEFAULT_PENDING_TTL_MS;
  return PendingTaskSchema.parse({
    id: input.id ?? randomUUID(),
    taskType: input.taskType,
    surface: input.surface,
    collectedSlots: input.collectedSlots,
    missingSlots: input.missingSlots,
    prompt: input.prompt,
    hint: input.hint,
    chips: input.chips,
    candidates: input.candidates,
    createdAt: new Date(now).toISOString(),
    expiresAt: new Date(now + ttl).toISOString(),
  });
}

/** Converte um `pending` legado do `localStorage` em `PendingTask` Zod para migração suave. */
export function buildLegacyPendingMigration(
  legacyRaw: unknown,
  opts: { month: string; surface?: AgentSurface; nowMs?: number },
): PendingTask | null {
  const parsed = LegacyGeniePendingSchema.safeParse(legacyRaw);
  if (!parsed.success) return null;
  const p = parsed.data;
  const surface = opts.surface ?? "planejamento";
  switch (p.kind) {
    case "groupName":
      return createPendingTask({
        taskType: "create_plan_group",
        surface,
        collectedSlots: { names: [] },
        missingSlots: ["names"],
        prompt: "Qual o nome do grupo?",
        hint: 'Pode mandar mais de um: "Lazer e Saúde".',
        nowMs: opts.nowMs,
      });
    case "item":
      return createPendingTask({
        taskType: "create_plan_item",
        surface,
        collectedSlots: { name: null, value: null, type: null, group: p.group, month: opts.month, paid: false },
        missingSlots: ["name", "value"],
        prompt: `Qual item e quanto planejar${p.group ? ` em ${p.group.toUpperCase()}` : ""}?`,
        hint: "Exemplo: Netflix 55.",
        nowMs: opts.nowMs,
      });
    case "itemValue":
      return createPendingTask({
        taskType: "create_plan_item",
        surface,
        collectedSlots: { name: p.name, value: null, type: null, group: p.group, month: opts.month, paid: false },
        missingSlots: ["value"],
        prompt: `Quanto planejar para ${p.name}?`,
        hint: "Só o valor, por exemplo 55.",
        nowMs: opts.nowMs,
      });
    case "spendValue":
      return createPendingTask({
        taskType: "spend_plan_item",
        surface,
        collectedSlots: { name: p.name, value: null, group: p.group, month: opts.month },
        missingSlots: ["value"],
        prompt: `Quanto você gastou em ${p.name}?`,
        hint: "Só o valor, por exemplo 80.",
        nowMs: opts.nowMs,
      });
    case "incomeValue":
      return createPendingTask({
        taskType: "add_plan_income",
        surface,
        collectedSlots: { description: p.description, value: null, month: opts.month },
        missingSlots: ["value"],
        prompt: `Qual o valor${p.description ? ` de ${p.description}` : " da renda"}?`,
        hint: "Só o valor, por exemplo 5.000.",
        nowMs: opts.nowMs,
      });
  }
}

export type TopicEscapeDecision = "cancel" | "escape" | "continue";

const CANCEL_RE = /^(?:cancela|cancelar|esquece|deixa|deixa pra la|nao quero mais|desisto|descartar|parar)(?:\s+(?:isso|tudo|agora|o lancamento|a pendencia))?$/;
const RESUME_RE = /^(?:retomar|continuar|voltar|voltar ao anterior|concluir pendencia)$/;

/**
 * Decide se a mensagem do usuário continua o fluxo pendente, cancela a pendência
 * ou mudou de assunto (escape inteligente para não prender o usuário).
 */
export function detectTopicEscape(
  question: string,
  task: PendingTask,
  opts: { groupNames?: string[]; cdiAnual?: number } = {},
): TopicEscapeDecision {
  const q = question.trim();
  const n = normalize(q).replace(/[?!.]+$/, "").trim();
  if (!n) return "continue";
  if (CANCEL_RE.test(n)) return "cancel";
  if (RESUME_RE.test(n)) return "continue";

  // 1. Sinais inequívocos de outro assunto financeiro / pergunta independente
  if (complianceRefusal(q)) return "escape";
  if (marketRateReply(q, { cdiAnual: opts.cdiAnual ?? 14 }) !== null) return "escape";
  if (findTerms(q).length > 0 && /^(?:o que e|oque e|o que significa|explica|como funciona|me explica)\b/.test(n)) {
    return "escape";
  }

  const intent = detectIntent(q);
  if (PORTFOLIO_INTENTS.includes(intent) || (intent === "help" && isPortfolioQuery(q))) {
    return "escape";
  }

  const groupNames = opts.groupNames ?? [];
  const cmd = parseGenie(q, groupNames, opts.cdiAnual ?? 14);
  const nextSlot = task.missingSlots[0];

  // Se é claramente uma consulta ou simulação independente (ex.: "quanto sobra esse mês?", "quanto rende 5 mil?")
  if (
    cmd.kind === "query" ||
    cmd.kind === "canAfford" ||
    cmd.kind === "compound" ||
    cmd.kind === "netYield" ||
    cmd.kind === "dayYield" ||
    cmd.kind === "compareYield" ||
    cmd.kind === "save" ||
    cmd.kind === "installment" ||
    cmd.kind === "freedom" ||
    cmd.kind === "budgetRule" ||
    cmd.kind === "realReturn" ||
    cmd.kind === "help"
  ) {
    return "escape";
  }

  // Se está esperando um número (valor / prazo / meta) e a frase é uma pergunta aberta sem número
  const expectsNumeric =
    nextSlot === "value" || nextSlot === "meses" || nextSlot === "dias" || nextSlot === "metaRendaMensal";
  if (expectsNumeric) {
    const hasNumber = /\d/.test(q);
    if (!hasNumber && (q.includes("?") || q.split(/\s+/).length >= 4)) {
      return "escape";
    }
    if (cmd.kind === "addItems" || cmd.kind === "spend" || cmd.kind === "addIncome" || cmd.kind === "createGroups") {
      // Usuário deu outro comando completo diferente da pendência atual
      return "escape";
    }
  }

  // Se está esperando nome de grupo ou desambiguação e usuário mandou um comando novo completo
  if (
    (nextSlot === "group" || nextSlot === "itemId" || nextSlot === "names") &&
    (cmd.kind === "addItems" || cmd.kind === "spend" || cmd.kind === "addIncome" || cmd.kind === "remove")
  ) {
    return "escape";
  }

  return "continue";
}

export type MergeSlotResult =
  | { kind: "completed"; task: PendingTask }
  | { kind: "needs_more"; task: PendingTask; prompt: string; hint?: string; chips?: string[] }
  | { kind: "invalid"; task: PendingTask; prompt: string; hint: string };

function extractPositiveNumber(text: string, cdiAnual = 14): number | null {
  const cmd = parseGenie(text, [], cdiAnual);
  if (cmd.kind === "calc" && Number.isFinite(cmd.value) && cmd.value > 0) {
    return Math.round(cmd.value * 100) / 100;
  }
  const m = text.match(/(\d[\d.,]*\s*(?:mil|k)?)/i);
  if (!m) return null;
  const val = parseNumber(m[1]);
  return val !== null && val > 0 ? Math.round(val * 100) / 100 : null;
}

function extractDurationMonthsOrDays(text: string): { meses?: number; dias?: number } | null {
  const n = normalize(text);
  const dayM = n.match(/(\d+)\s*(?:dias?|d)\b/);
  if (dayM) return { dias: Number(dayM[1]) };
  const monthM = n.match(/(\d+)\s*(?:meses|mes|m)\b/);
  if (monthM) return { meses: Number(monthM[1]) };
  const yearM = n.match(/(\d+)\s*(?:anos?|a)\b/);
  if (yearM) return { meses: Number(yearM[1]) * 12 };
  const bare = n.match(/^(\d+)$/);
  if (bare) return { meses: Number(bare[1]) };
  return null;
}

/**
 * Tenta preencher o próximo slot faltante da `PendingTask` e devolve o próximo estado validado em Zod.
 * Mantém a regra de no máximo 1 pergunta por turno.
 */
export function mergePendingSlot(
  task: PendingTask,
  answerText: string,
  opts: { groupNames?: string[]; cdiAnual?: number; nowMs?: number } = {},
): MergeSlotResult {
  const text = answerText.trim();
  const groupNames = opts.groupNames ?? [];
  const cdiAnual = opts.cdiAnual ?? 14;
  const now = opts.nowMs ?? Date.now();
  const expiresAt = new Date(now + DEFAULT_PENDING_TTL_MS).toISOString();

  if (task.taskType === "create_plan_item") {
    const slots = { ...task.collectedSlots };
    const nextSlot = task.missingSlots[0];

    if (nextSlot === "name") {
      // Usuário pode mandar "Netflix 55" de uma vez ou só "Netflix"
      const cmd = parseGenie(`adicionar ${text}`, groupNames, cdiAnual);
      if (cmd.kind === "addItems" && cmd.items.length > 0) {
        slots.name = cmd.items[0].name;
        slots.value = cmd.items[0].value;
        if (cmd.items[0].type) slots.type = cmd.items[0].type;
        if (cmd.group) slots.group = cmd.group;
      } else {
        const clean = text.replace(/^(?:item|gasto|despesa)\s+/i, "").trim();
        if (!clean || /^\d+$/.test(clean)) {
          return {
            kind: "invalid",
            task,
            prompt: task.prompt,
            hint: "Diga o nome do item, por exemplo: Netflix 55.",
          };
        }
        slots.name = clean.charAt(0).toUpperCase() + clean.slice(1);
      }
    } else if (nextSlot === "value") {
      const val = extractPositiveNumber(text, cdiAnual);
      if (val === null) {
        return {
          kind: "invalid",
          task,
          prompt: `Não entendi o valor para ${slots.name ?? "o item"}.`,
          hint: "Mande só o número, por exemplo 55. Para desistir, diga cancelar.",
        };
      }
      slots.value = val;
    } else if (nextSlot === "group") {
      const n = normalize(text).replace(/[?!.]+$/, "");
      const matched = findGroup(text.replace(/^(?:em|no|na|grupo)\s+/i, ""), groupNames);
      if (matched) {
        slots.group = matched;
      } else if (/^(?:sim|s|ok|pode|esse)$/.test(n) && task.chips?.[0]) {
        slots.group = task.chips[0];
      } else if (text.length >= 2 && text.length <= 40 && !/\d/.test(text)) {
        slots.group = text.trim().toUpperCase();
      } else {
        return {
          kind: "invalid",
          task,
          prompt: "Em qual grupo coloco esse item?",
          hint: "Escolha um grupo nos botões ou digite o nome.",
        };
      }
    }

    const missing: string[] = [];
    if (!slots.name) missing.push("name");
    if (slots.value == null) missing.push("value");
    if (!slots.group && groupNames.length > 1) missing.push("group");

    if (missing.length === 0) {
      const completed = PendingTaskSchema.parse({
        ...task,
        collectedSlots: slots,
        missingSlots: [],
        expiresAt,
      });
      return { kind: "completed", task: completed };
    }

    const nextMissing = missing[0];
    const prompt =
      nextMissing === "value"
        ? `Quanto planejar para ${slots.name}?`
        : nextMissing === "group"
          ? `Em qual grupo coloco ${slots.name}?`
          : "Qual item você quer planejar?";
    const hint =
      nextMissing === "value"
        ? "Só o valor, por exemplo 55."
        : nextMissing === "group"
          ? "Toque em um grupo ou digite o nome."
          : "Exemplo: Netflix 55.";
    const chips = nextMissing === "group" ? groupNames.slice(0, 4) : undefined;

    const updated = PendingTaskSchema.parse({
      ...task,
      collectedSlots: slots,
      missingSlots: missing,
      prompt,
      hint,
      chips,
      expiresAt,
    });
    return { kind: "needs_more", task: updated, prompt, hint, chips };
  }

  if (task.taskType === "spend_plan_item") {
    const slots = { ...task.collectedSlots };
    const nextSlot = task.missingSlots[0];
    if (nextSlot === "value") {
      const val = extractPositiveNumber(text, cdiAnual);
      if (val === null) {
        return {
          kind: "invalid",
          task,
          prompt: `Não entendi quanto você gastou em ${slots.name ?? "esse item"}.`,
          hint: "Mande só o valor, por exemplo 80. Para desistir, diga cancelar.",
        };
      }
      slots.value = val;
    } else if (nextSlot === "group") {
      const matched = findGroup(text.replace(/^(?:em|no|na|grupo)\s+/i, ""), groupNames);
      slots.group = matched ?? text.trim().toUpperCase();
    } else if (nextSlot === "name") {
      slots.name = text.trim();
    }

    const missing: string[] = [];
    if (!slots.name) missing.push("name");
    if (slots.value == null) missing.push("value");

    if (missing.length === 0) {
      return {
        kind: "completed",
        task: PendingTaskSchema.parse({ ...task, collectedSlots: slots, missingSlots: [], expiresAt }),
      };
    }
    const prompt = missing[0] === "value" ? `Quanto você gastou em ${slots.name}?` : "Qual item você pagou?";
    const hint = "Só o valor, por exemplo 80.";
    return {
      kind: "needs_more",
      task: PendingTaskSchema.parse({ ...task, collectedSlots: slots, missingSlots: missing, prompt, hint, expiresAt }),
      prompt,
      hint,
    };
  }

  if (task.taskType === "mark_plan_item_paid") {
    const slots = { ...task.collectedSlots };
    const nextSlot = task.missingSlots[0];
    if (nextSlot === "itemId" && task.candidates?.length) {
      const n = normalize(text);
      const hit =
        task.candidates.find((c) => c.id === text || normalize(c.label) === n) ??
        task.candidates.find((c) => normalize(c.label).includes(n) || (c.groupName && normalize(c.groupName) === n));
      if (!hit) {
        return {
          kind: "invalid",
          task,
          prompt: task.prompt,
          hint: "Toque em uma das opções ou diga o grupo do item.",
        };
      }
      slots.itemId = hit.id;
      slots.group = hit.groupName ?? slots.group;
      if (hit.planned && hit.planned > 0) slots.value = hit.planned;
    } else if (nextSlot === "value") {
      const val = extractPositiveNumber(text, cdiAnual);
      if (val === null) {
        return {
          kind: "invalid",
          task,
          prompt: `Quanto você pagou em ${slots.name ?? "esse item"}?`,
          hint: "Só o valor, por exemplo 150.",
        };
      }
      slots.value = val;
    }

    const missing: string[] = [];
    if (task.candidates?.length && !slots.itemId) missing.push("itemId");
    if (slots.value == null) missing.push("value");

    if (missing.length === 0) {
      return {
        kind: "completed",
        task: PendingTaskSchema.parse({ ...task, collectedSlots: slots, missingSlots: [], expiresAt }),
      };
    }
    const prompt = missing[0] === "value" ? `Quanto você pagou em ${slots.name ?? "esse item"}?` : task.prompt;
    const hint = missing[0] === "value" ? "Só o valor, por exemplo 150." : task.hint;
    return {
      kind: "needs_more",
      task: PendingTaskSchema.parse({ ...task, collectedSlots: slots, missingSlots: missing, prompt, hint, expiresAt }),
      prompt,
      hint,
    };
  }

  if (task.taskType === "create_plan_group") {
    const names = text
      .split(/\s*(?:,|;|\be\b)\s*/i)
      .map((s) => s.replace(/^(?:grupo|categoria)\s+/i, "").trim())
      .filter((s) => s.length >= 2 && !/\d/.test(s));
    if (!names.length) {
      return {
        kind: "invalid",
        task,
        prompt: "Qual o nome do grupo?",
        hint: 'Pode mandar mais de um: "Lazer e Saúde".',
      };
    }
    return {
      kind: "completed",
      task: PendingTaskSchema.parse({
        ...task,
        collectedSlots: { names },
        missingSlots: [],
        expiresAt,
      }),
    };
  }

  if (task.taskType === "add_plan_income") {
    const slots = { ...task.collectedSlots };
    const val = extractPositiveNumber(text, cdiAnual);
    if (val === null) {
      return {
        kind: "invalid",
        task,
        prompt: `Qual o valor${slots.description ? ` de ${slots.description}` : " da renda"}?`,
        hint: "Só o valor, por exemplo 5.000.",
      };
    }
    slots.value = val;
    if (!slots.description) slots.description = "Renda";
    return {
      kind: "completed",
      task: PendingTaskSchema.parse({ ...task, collectedSlots: slots, missingSlots: [], expiresAt }),
    };
  }

  if (task.taskType === "configure_goal_profile") {
    const slots = { ...task.collectedSlots };
    const nextSlot = task.missingSlots[0];
    if (nextSlot === "perfilRisco") {
      const n = normalize(text);
      const p = n.includes("conserv")
        ? "conservador"
        : n.includes("arroj") || n.includes("agress")
          ? "arrojado"
          : n.includes("moder")
            ? "moderado"
            : null;
      if (!p) {
        return {
          kind: "invalid",
          task,
          prompt: "Qual perfil combina mais com você: conservador, moderado ou arrojado?",
          hint: "Escolha uma das três opções.",
        };
      }
      slots.perfilRisco = p;
    } else if (nextSlot === "metaRendaMensal") {
      const val = extractPositiveNumber(text, cdiAnual);
      if (val === null) {
        return {
          kind: "invalid",
          task,
          prompt: "Qual renda mensal você quer alcançar com sua meta?",
          hint: "Informe o valor em reais, por exemplo 5.000.",
        };
      }
      slots.metaRendaMensal = val;
    } else if (nextSlot === "objetivo") {
      slots.objetivo = text.slice(0, 160);
    }

    const missing = task.missingSlots.slice(1);
    if (missing.length === 0) {
      return {
        kind: "completed",
        task: PendingTaskSchema.parse({ ...task, collectedSlots: slots, missingSlots: [], expiresAt }),
      };
    }
    const prompt =
      missing[0] === "metaRendaMensal"
        ? "Qual renda mensal você gostaria de alcançar?"
        : missing[0] === "perfilRisco"
          ? "Qual é o seu perfil de risco?"
          : "Qual é o prazo em meses?";
    return {
      kind: "needs_more",
      task: PendingTaskSchema.parse({ ...task, collectedSlots: slots, missingSlots: missing, prompt, expiresAt }),
      prompt,
    };
  }

  // finance_simulation
  const slots = { ...task.collectedSlots };
  const dur = extractDurationMonthsOrDays(text);
  if (!dur) {
    return {
      kind: "invalid",
      task,
      prompt: "Por quanto tempo você quer simular?",
      hint: "Diga o prazo, por exemplo: 30 dias, 6 meses ou 1 ano.",
    };
  }
  if (dur.dias) slots.dias = dur.dias;
  if (dur.meses) slots.meses = dur.meses;
  return {
    kind: "completed",
    task: PendingTaskSchema.parse({ ...task, collectedSlots: slots, missingSlots: [], expiresAt }),
  };
}
