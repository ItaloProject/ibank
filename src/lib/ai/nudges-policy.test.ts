import { describe, expect, it } from "vitest";
import {
  evaluateNudgeCandidates,
  filterEligibleNudges,
  NUDGE_POLICY_LIMITS,
  type NudgeCandidate,
} from "./nudges-policy";
import type { UserNudgeLogRow, UserNudgePreferenceRow } from "@/lib/server/nudges-schema";

const DAY_MS = 24 * 60 * 60 * 1000;
const NOW = Date.parse("2026-04-15T12:00:00Z");

const basePrefs: UserNudgePreferenceRow = {
  userId: "u1",
  optOutAll: false,
  disabledCategories: [],
};

const sampleCandidates: NudgeCandidate[] = [
  {
    category: "turbo_ceiling",
    dedupeKey: "turbo:reserva:2026-04",
    title: "Reserva próximo do teto",
    body: "Saldo atingiu o teto.",
    actionHref: "/investimentos",
    surface: "investimentos",
    priority: 90,
  },
  {
    category: "plan_leftover",
    dedupeKey: "plan-leftover:2026-04",
    title: "Sobra prevista",
    body: "Você tem folga este mês.",
    actionHref: "/planejamento",
    surface: "planejamento",
    priority: 70,
  },
];

function mkHistory(
  overrides: Partial<UserNudgeLogRow> & Pick<UserNudgeLogRow, "category" | "dedupeKey" | "status">,
  daysAgo: number,
): UserNudgeLogRow {
  return {
    id: Math.floor(Math.random() * 10000),
    userId: "u1",
    title: "t",
    body: "b",
    actionHref: null,
    surface: "investimentos",
    createdAt: new Date(NOW - daysAgo * DAY_MS).toISOString(),
    resolvedAt: null,
    ...overrides,
  };
}

describe("nudges-policy", () => {
  it("retorna vazio quando flag MUVO_NUDGES_ENABLED está desligada", () => {
    const res = filterEligibleNudges(sampleCandidates, {
      prefs: basePrefs,
      history: [],
      nowMs: NOW,
      enabled: false,
    });
    expect(res.eligible).toHaveLength(0);
    expect(res.suppressedReasons["turbo:reserva:2026-04"]).toBe("feature_flag_off");
  });

  it("bloqueia tudo quando optOutAll está ativo", () => {
    const res = filterEligibleNudges(sampleCandidates, {
      prefs: { ...basePrefs, optOutAll: true },
      history: [],
      nowMs: NOW,
      enabled: true,
    });
    expect(res.eligible).toHaveLength(0);
    expect(res.suppressedReasons["turbo:reserva:2026-04"]).toBe("opt_out_all");
  });

  it("respeita opt-out por categoria e retorna próximo candidato elegível", () => {
    const res = filterEligibleNudges(sampleCandidates, {
      prefs: { ...basePrefs, disabledCategories: ["turbo_ceiling"] },
      history: [],
      nowMs: NOW,
      enabled: true,
    });
    expect(res.eligible).toHaveLength(1);
    expect(res.eligible[0].category).toBe("plan_leftover");
    expect(res.suppressedReasons["turbo:reserva:2026-04"]).toBe("opt_out_category");
  });

  it("bloqueia quando o limite semanal global (2/semana) já foi atingido", () => {
    const history = [
      mkHistory({ category: "portfolio_alert", dedupeKey: "a1", status: "shown" }, 2),
      mkHistory({ category: "plan_leftover", dedupeKey: "a2", status: "clicked" }, 5),
    ];
    const res = filterEligibleNudges(sampleCandidates, {
      prefs: basePrefs,
      history,
      nowMs: NOW,
      enabled: true,
    });
    expect(res.eligible).toHaveLength(0);
    expect(res.suppressedReasons["turbo:reserva:2026-04"]).toBe("weekly_global_cap");
  });

  it("respeita cooldown de 14 dias após dismissed na categoria", () => {
    const history = [
      mkHistory({ category: "turbo_ceiling", dedupeKey: "turbo:outro:2026-03", status: "dismissed" }, 10),
    ];
    const res = filterEligibleNudges(sampleCandidates, {
      prefs: basePrefs,
      history,
      nowMs: NOW,
      enabled: true,
    });
    expect(res.eligible).toHaveLength(1);
    expect(res.eligible[0].category).toBe("plan_leftover");
    expect(res.suppressedReasons["turbo:reserva:2026-04"]).toBe("dismiss_cooldown");
  });

  it("respeita cooldown de 7 dias por categoria", () => {
    const history = [
      mkHistory({ category: "turbo_ceiling", dedupeKey: "turbo:outro:2026-04", status: "shown" }, 6),
    ];
    const res = filterEligibleNudges(sampleCandidates, {
      prefs: basePrefs,
      history,
      nowMs: NOW,
      enabled: true,
    });
    expect(res.eligible[0].category).toBe("plan_leftover");
    expect(res.suppressedReasons["turbo:reserva:2026-04"]).toBe("category_cooldown");
  });

  it("deduplica pela mesma dedupeKey dentro da janela de 30 dias", () => {
    const history = [
      mkHistory({ category: "turbo_ceiling", dedupeKey: "turbo:reserva:2026-04", status: "clicked" }, 20),
    ];
    const res = filterEligibleNudges(sampleCandidates, {
      prefs: basePrefs,
      history,
      nowMs: NOW,
      enabled: true,
    });
    expect(res.eligible[0].category).toBe("plan_leftover");
    expect(res.suppressedReasons["turbo:reserva:2026-04"]).toBe("dedupe_window");
  });

  it("retorna no máximo 1 nudge por busca mesmo com múltiplos candidatos elegíveis", () => {
    const res = filterEligibleNudges(sampleCandidates, {
      prefs: basePrefs,
      history: [],
      nowMs: NOW,
      enabled: true,
    });
    expect(res.eligible).toHaveLength(NUDGE_POLICY_LIMITS.maxReturnedPerFetch);
    expect(res.eligible[0].category).toBe("turbo_ceiling");
  });

  it("gera candidatos determinísticos seguros para turbo, sobra e alerta alto", () => {
    const cands = evaluateNudgeCandidates({
      month: "2026-04",
      planLeftover: 1200,
      turbos: [{ nome: "Caixinha Nu", saldo: 9600, teto: 10000 }],
      alerts: [{ id: "conc-rf", nivel: "alta", titulo: "Concentração alta", detalhe: "90% em um emissor" }],
    });
    expect(cands.map((c) => c.category)).toEqual(["turbo_ceiling", "plan_leftover", "portfolio_alert"]);
    expect(cands.every((c) => !/petr4|vale3|mxrf11/i.test(c.body))).toBe(true);
  });
});
