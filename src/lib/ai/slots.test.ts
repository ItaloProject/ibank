import { describe, expect, it } from "vitest";
import {
  buildLegacyPendingMigration,
  createPendingTask,
  DEFAULT_PENDING_TTL_MS,
  detectTopicEscape,
  isPendingExpired,
  mergePendingSlot,
  parsePendingTask,
} from "./slots";

describe("slots Zod + escape + expiração", () => {
  it("valida schema Zod e detecta expiração de 24h", () => {
    const t0 = Date.parse("2026-12-02T12:00:00Z");
    const task = createPendingTask({
      taskType: "create_plan_item",
      surface: "planejamento",
      collectedSlots: { name: "Netflix", value: null, type: null, group: "Lazer", month: "2026-12", paid: false },
      missingSlots: ["value"],
      prompt: "Quanto planejar para Netflix?",
      nowMs: t0,
    });

    expect(isPendingExpired(task, t0 + 1000)).toBe(false);
    expect(isPendingExpired(task, t0 + DEFAULT_PENDING_TTL_MS + 1)).toBe(true);
    expect(parsePendingTask(task, t0 + 1000)).not.toBeNull();
    expect(parsePendingTask(task, t0 + DEFAULT_PENDING_TTL_MS + 1)).toBeNull();
  });

  it("converte pending legado do localStorage via buildLegacyPendingMigration", () => {
    const task = buildLegacyPendingMigration(
      { kind: "itemValue", name: "Academia", group: "Saúde" },
      { month: "2026-12", nowMs: Date.parse("2026-12-02T12:00:00Z") },
    );
    expect(task?.taskType).toBe("create_plan_item");
    if (task?.taskType === "create_plan_item") {
      expect(task.collectedSlots.name).toBe("Academia");
      expect(task.collectedSlots.group).toBe("Saúde");
    }
    expect(buildLegacyPendingMigration({ kind: "unknown" }, { month: "2026-12" })).toBeNull();
  });

  it("detecta cancelamento, continuação e escape por mudança de assunto", () => {
    const task = createPendingTask({
      taskType: "create_plan_item",
      surface: "planejamento",
      collectedSlots: { name: "Netflix", value: null, type: null, group: "Lazer", month: "2026-12", paid: false },
      missingSlots: ["value"],
      prompt: "Quanto planejar para Netflix?",
    });

    expect(detectTopicEscape("cancelar", task)).toBe("cancel");
    expect(detectTopicEscape("55", task)).toBe("continue");
    expect(detectTopicEscape("quanto está o CDI hoje?", task, { cdiAnual: 12.25 })).toBe("escape");
    expect(detectTopicEscape("quanto sobra esse mês?", task, { groupNames: ["Lazer"] })).toBe("escape");
    expect(detectTopicEscape("qual a melhor corretora para investir?", task)).toBe("escape");
  });

  it("preenche slots progressivamente (1 pergunta por turno) até completar", () => {
    const t0 = Date.parse("2026-12-02T12:00:00Z");
    const task = createPendingTask({
      taskType: "create_plan_item",
      surface: "planejamento",
      collectedSlots: { name: null, value: null, type: null, group: null, month: "2026-12", paid: false },
      missingSlots: ["name", "value", "group"],
      prompt: "Qual item você quer planejar?",
      nowMs: t0,
    });

    const step1 = mergePendingSlot(task, "Netflix", { groupNames: ["Moradia", "Lazer"], nowMs: t0 + 1000 });
    expect(step1.kind).toBe("needs_more");
    if (step1.kind !== "needs_more") return;
    expect(step1.prompt).toContain("Netflix");

    const step2 = mergePendingSlot(step1.task, "55", { groupNames: ["Moradia", "Lazer"], nowMs: t0 + 2000 });
    expect(step2.kind).toBe("needs_more");
    if (step2.kind !== "needs_more") return;
    expect(step2.chips).toEqual(["Moradia", "Lazer"]);

    const step3 = mergePendingSlot(step2.task, "Lazer", { groupNames: ["Moradia", "Lazer"], nowMs: t0 + 3000 });
    expect(step3.kind).toBe("completed");
    if (step3.kind === "completed" && step3.task.taskType === "create_plan_item") {
      expect(step3.task.collectedSlots.name).toBe("Netflix");
      expect(step3.task.collectedSlots.value).toBe(55);
      expect(step3.task.collectedSlots.group).toBe("Lazer");
    }
  });
});
