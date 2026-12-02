import type {
  NudgeCategory,
  UserNudgeLogRow,
  UserNudgePreferenceRow,
} from "@/lib/server/nudges-schema";

/**
 * Política rígida de proatividade do Muvo (Etapa 4).
 *
 * - Flag `MUVO_NUDGES_ENABLED` desligada por padrão (nenhum disparo em produção até liberação).
 * - Opt-out global (`optOutAll`) ou por categoria (`disabledCategories`) sempre prevalece.
 * - Máximo 2 nudges/semana no total; máximo 1 por categoria a cada 7 dias;
 *   cooldown de 14 dias após `dismissed` e deduplicação de 30 dias por `dedupeKey`.
 */
export const NUDGE_POLICY_LIMITS = {
  maxPerWeekGlobal: 2,
  categoryCooldownDays: 7,
  dismissCooldownDays: 14,
  dedupeWindowDays: 30,
  maxReturnedPerFetch: 1,
} as const;

export function nudgesEnabled(): boolean {
  const v = process.env.MUVO_NUDGES_ENABLED;
  return v === "1" || v === "true";
}

export type NudgeCandidate = {
  category: NudgeCategory;
  dedupeKey: string;
  title: string;
  body: string;
  actionHref: string;
  surface: "investimentos" | "planejamento";
  priority: number;
};

export type FilterNudgeResult = {
  eligible: NudgeCandidate[];
  suppressedReasons: Record<string, string>;
};

const DAY_MS = 24 * 60 * 60 * 1000;

export function filterEligibleNudges(
  candidates: NudgeCandidate[],
  ctx: {
    prefs: UserNudgePreferenceRow;
    history: UserNudgeLogRow[];
    nowMs?: number;
    enabled?: boolean;
  },
): FilterNudgeResult {
  const suppressedReasons: Record<string, string> = {};
  const enabled = ctx.enabled ?? nudgesEnabled();
  if (!enabled) {
    for (const c of candidates) suppressedReasons[c.dedupeKey] = "feature_flag_off";
    return { eligible: [], suppressedReasons };
  }

  if (ctx.prefs.optOutAll) {
    for (const c of candidates) suppressedReasons[c.dedupeKey] = "opt_out_all";
    return { eligible: [], suppressedReasons };
  }

  const now = ctx.nowMs ?? Date.now();
  const weekCutoff = now - 7 * DAY_MS;
  const catCutoff = now - NUDGE_POLICY_LIMITS.categoryCooldownDays * DAY_MS;
  const dismissCutoff = now - NUDGE_POLICY_LIMITS.dismissCooldownDays * DAY_MS;
  const dedupeCutoff = now - NUDGE_POLICY_LIMITS.dedupeWindowDays * DAY_MS;

  const activeHistory = ctx.history.filter((h) => h.status !== "opt_out");
  const weeklyCount = activeHistory.filter((h) => Date.parse(h.createdAt) >= weekCutoff).length;

  if (weeklyCount >= NUDGE_POLICY_LIMITS.maxPerWeekGlobal) {
    for (const c of candidates) suppressedReasons[c.dedupeKey] = "weekly_global_cap";
    return { eligible: [], suppressedReasons };
  }

  const disabledSet = new Set(ctx.prefs.disabledCategories);
  const eligible: NudgeCandidate[] = [];

  for (const c of [...candidates].sort((a, b) => b.priority - a.priority)) {
    if (disabledSet.has(c.category)) {
      suppressedReasons[c.dedupeKey] = "opt_out_category";
      continue;
    }
    if (activeHistory.some((h) => h.dedupeKey === c.dedupeKey && Date.parse(h.createdAt) >= dedupeCutoff)) {
      suppressedReasons[c.dedupeKey] = "dedupe_window";
      continue;
    }
    if (
      activeHistory.some(
        (h) =>
          h.category === c.category &&
          h.status === "dismissed" &&
          Date.parse(h.createdAt) >= dismissCutoff,
      )
    ) {
      suppressedReasons[c.dedupeKey] = "dismiss_cooldown";
      continue;
    }
    if (activeHistory.some((h) => h.category === c.category && Date.parse(h.createdAt) >= catCutoff)) {
      suppressedReasons[c.dedupeKey] = "category_cooldown";
      continue;
    }

    eligible.push(c);
    if (eligible.length >= NUDGE_POLICY_LIMITS.maxReturnedPerFetch) {
      break;
    }
  }

  return { eligible, suppressedReasons };
}

export type NudgeEvalInput = {
  month: string;
  planLeftover?: number;
  turbos?: { nome: string; saldo: number; teto: number }[];
  alerts?: { id: string; nivel: string; titulo: string; detalhe: string }[];
};

const fmtBrl = (v: number) =>
  v.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });

/**
 * Avalia sinais determinísticos sem LLM para gerar candidatos de nudge seguros
 * (sem recomendação individual de ativo e sem movimentação automática).
 */
export function evaluateNudgeCandidates(input: NudgeEvalInput): NudgeCandidate[] {
  const candidates: NudgeCandidate[] = [];

  for (const t of input.turbos ?? []) {
    if (t.teto > 0 && t.saldo >= t.teto * 0.95) {
      candidates.push({
        category: "turbo_ceiling",
        dedupeKey: `turbo:${t.nome.toLowerCase()}:${input.month}`,
        title: `${t.nome} próximo do teto do Turbo`,
        body: `Seu saldo (${fmtBrl(t.saldo)}) atingiu o teto de ${fmtBrl(t.teto)}. Vale revisar o excedente na sua carteira.`,
        actionHref: "/investimentos",
        surface: "investimentos",
        priority: 90,
      });
    }
  }

  if (typeof input.planLeftover === "number" && input.planLeftover >= 300) {
    candidates.push({
      category: "plan_leftover",
      dedupeKey: `plan-leftover:${input.month}`,
      title: `Sobra prevista de ${fmtBrl(input.planLeftover)} no mês`,
      body: "Você tem folga no orçamento deste mês. Quer revisar como distribuir esse valor entre reserva e metas?",
      actionHref: "/planejamento",
      surface: "planejamento",
      priority: 70,
    });
  }

  for (const al of input.alerts ?? []) {
    if (al.nivel === "alta") {
      candidates.push({
        category: "portfolio_alert",
        dedupeKey: `alert:${al.id}`,
        title: al.titulo,
        body: al.detalhe,
        actionHref: "/investimentos",
        surface: "investimentos",
        priority: 80,
      });
    }
  }

  return candidates;
}
