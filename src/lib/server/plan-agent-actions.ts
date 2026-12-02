import sql from "@/lib/db";
import { syncInstallmentItems } from "@/lib/installments";
import { ensurePlanGroupSchema } from "@/lib/plan-groups";
import { ensurePlanIncomeTable, getMonthIncomes, MONTH_RE, syncMonthTotal } from "@/lib/plan-income";
import { enforcePlanLimit } from "@/lib/plan-limits";
import { findGroup } from "@/lib/genie/parse";
import { findItem, guessType, type PlanSnapshot } from "@/lib/genie/answer";

function monthLabelPt(month: string): string {
  const [y, m] = month.split("-").map(Number);
  if (!y || !m) return month;
  const d = new Date(Date.UTC(y, m - 1, 1));
  return d.toLocaleDateString("pt-BR", { month: "long", year: "numeric", timeZone: "UTC" });
}

export function currentMonthIso(): string {
  return new Date().toISOString().slice(0, 7);
}

/** Carrega o snapshot completo de planejamento do mês para o agente unificado. */
export async function loadPlanSnapshotForUser(userId: string, monthRaw?: string): Promise<PlanSnapshot> {
  const month = monthRaw && MONTH_RE.test(monthRaw) ? monthRaw : currentMonthIso();
  await syncInstallmentItems(userId, month).catch(() => {});
  await ensurePlanGroupSchema();
  const [groupRows, itemRows, incomes] = await Promise.all([
    sql`SELECT id, name FROM plan_groups WHERE user_id = ${userId} ORDER BY created_at`,
    sql`SELECT id, name, group_id, type, planned, actual, paid FROM plan_items WHERE user_id = ${userId} AND month = ${month} ORDER BY created_at`,
    getMonthIncomes(userId, month),
  ]);
  const salary = incomes.reduce((s, i) => s + i.amount, 0);
  return {
    month,
    monthLabel: monthLabelPt(month),
    salary,
    groups: groupRows.map((g) => ({ id: String(g.id), name: String(g.name) })),
    items: itemRows.map((i) => ({
      id: String(i.id),
      name: String(i.name),
      groupId: String(i.group_id),
      type: (i.type === "fixo" ? "fixo" : "variavel") as "fixo" | "variavel",
      planned: Number(i.planned ?? 0),
      actual: Number(i.actual ?? 0),
    })),
  };
}

export async function createPlanGroupForUser(
  userId: string,
  names: string[],
): Promise<{ created: { id: string; name: string }[]; skipped: string[] }> {
  await ensurePlanGroupSchema();
  const existing = await sql`SELECT id, name FROM plan_groups WHERE user_id = ${userId}`;
  const existingSet = new Set(existing.map((g) => String(g.name).trim().toLowerCase()));

  const created: { id: string; name: string }[] = [];
  const skipped: string[] = [];
  for (const rawName of names) {
    const clean = rawName.trim().slice(0, 60);
    if (!clean) continue;
    if (existingSet.has(clean.toLowerCase())) {
      skipped.push(clean);
      continue;
    }
    const rows = await sql`
      INSERT INTO plan_groups (user_id, name) VALUES (${userId}, ${clean}) RETURNING id, name
    `;
    if (rows[0]) {
      created.push({ id: String(rows[0].id), name: String(rows[0].name) });
      existingSet.add(clean.toLowerCase());
    }
  }
  return { created, skipped };
}

export async function createPlanItemForUser(
  userId: string,
  input: {
    month?: string;
    groupName?: string | null;
    name: string;
    type?: "fixo" | "variavel";
    planned: number;
    actual?: number;
    paid?: boolean;
  },
): Promise<{ ok: true; id: string; name: string; groupName: string; planned: number; actual: number } | { ok: false; error: string }> {
  const month = input.month && MONTH_RE.test(input.month) ? input.month : currentMonthIso();
  await ensurePlanGroupSchema();

  const existingCount = await sql`
    SELECT COUNT(*)::int AS n FROM plan_items WHERE user_id = ${userId} AND month = ${month}
  `;
  const blocked = await enforcePlanLimit(userId, "planItemsPerMonth", Number(existingCount[0]?.n ?? 0));
  if (blocked) {
    const body = (await blocked.json().catch(() => null)) as { error?: string } | null;
    return { ok: false, error: body?.error ?? "Limite de itens do plano gratuito atingido." };
  }

  const groupRows = await sql`SELECT id, name FROM plan_groups WHERE user_id = ${userId} ORDER BY created_at`;
  const groups = groupRows.map((g) => ({ id: String(g.id), name: String(g.name) }));
  const matchedName = input.groupName ? findGroup(input.groupName, groups.map((g) => g.name)) : null;
  let targetGroup = matchedName
    ? groups.find((g) => g.name.toLowerCase() === matchedName.toLowerCase())
    : groups[0];

  if (!targetGroup) {
    const newGroupName = input.groupName?.trim() || "Geral";
    const createdGroup = await sql`
      INSERT INTO plan_groups (user_id, name) VALUES (${userId}, ${newGroupName.slice(0, 60)}) RETURNING id, name
    `;
    targetGroup = { id: String(createdGroup[0].id), name: String(createdGroup[0].name) };
  }

  const itemType = guessType(input.name, input.type ?? null);
  const actual = input.actual ?? (input.paid ? input.planned : 0);
  const rows = await sql`
    INSERT INTO plan_items (user_id, group_id, month, name, type, planned, actual, paid)
    VALUES (${userId}, ${targetGroup.id}, ${month}, ${input.name.trim().slice(0, 120)}, ${itemType}, ${input.planned}, ${actual}, ${Boolean(input.paid)})
    RETURNING id, name, planned, actual
  `;
  return {
    ok: true,
    id: String(rows[0].id),
    name: String(rows[0].name),
    groupName: targetGroup.name,
    planned: Number(rows[0].planned ?? 0),
    actual: Number(rows[0].actual ?? 0),
  };
}

export async function updatePlanItemForUser(
  userId: string,
  input: {
    month?: string;
    itemId?: string;
    itemName?: string;
    groupName?: string;
    planned?: number;
    actual?: number;
    addActual?: number;
    paid?: boolean;
  },
): Promise<{ ok: true; id: string; name: string; planned: number; actual: number } | { ok: false; error: string }> {
  const month = input.month && MONTH_RE.test(input.month) ? input.month : currentMonthIso();
  const snap = await loadPlanSnapshotForUser(userId, month);
  let target = input.itemId ? snap.items.find((i) => i.id === input.itemId) ?? null : null;
  if (!target && input.itemName) {
    const gid = input.groupName
      ? snap.groups.find((g) => g.name.toLowerCase() === input.groupName?.toLowerCase())?.id
      : undefined;
    target = findItem(input.itemName, snap.items, gid);
  }
  if (!target) {
    return { ok: false, error: `Não encontrei o item ${input.itemName ?? ""} em ${month}.` };
  }

  const nextPlanned = input.planned ?? target.planned;
  const nextActual =
    input.addActual != null
      ? Math.round((target.actual + input.addActual) * 100) / 100
      : (input.actual ?? target.actual);

  const rows = await sql`
    UPDATE plan_items
    SET planned = ${nextPlanned}, actual = ${nextActual}
    WHERE id = ${target.id} AND user_id = ${userId}
    RETURNING id, name, planned, actual
  `;
  if (typeof input.paid === "boolean") {
    await markPlanItemPaidForUser(userId, { month, itemId: target.id, paid: input.paid });
  }
  return {
    ok: true,
    id: String(rows[0].id),
    name: String(rows[0].name),
    planned: Number(rows[0].planned ?? 0),
    actual: Number(rows[0].actual ?? 0),
  };
}

export async function markPlanItemPaidForUser(
  userId: string,
  input: { month?: string; itemId?: string; itemName?: string; paid?: boolean; actual?: number },
): Promise<{ ok: true; id: string; name: string; paid: boolean } | { ok: false; error: string }> {
  const month = input.month && MONTH_RE.test(input.month) ? input.month : currentMonthIso();
  await ensurePlanGroupSchema();
  const snap = await loadPlanSnapshotForUser(userId, month);
  const target = input.itemId
    ? snap.items.find((i) => i.id === input.itemId) ?? null
    : input.itemName
      ? findItem(input.itemName, snap.items)
      : null;

  if (!target) {
    return { ok: false, error: `Não encontrei o item ${input.itemName ?? ""} em ${month}.` };
  }

  const paid = input.paid ?? true;
  const nextActual = input.actual ?? (paid && target.actual === 0 ? target.planned : target.actual);
  const [item] = await sql`
    UPDATE plan_items SET paid = ${paid}, actual = ${nextActual}
    WHERE id = ${target.id} AND user_id = ${userId}
    RETURNING group_id, month
  `;
  if (!item) return { ok: false, error: "Item não encontrado." };

  const [{ pending }] = await sql`
    SELECT COUNT(*)::int AS pending FROM plan_items
    WHERE group_id = ${item.group_id} AND user_id = ${userId} AND month = ${item.month} AND NOT paid
  `;
  const m = String(item.month);
  if (pending === 0) {
    await sql`
      UPDATE plan_groups
      SET done_months = CASE WHEN ${m}::text = ANY(done_months) THEN done_months ELSE array_append(done_months, ${m}::text) END
      WHERE id = ${item.group_id} AND user_id = ${userId}
    `;
  } else {
    await sql`
      UPDATE plan_groups SET done_months = array_remove(done_months, ${m}::text)
      WHERE id = ${item.group_id} AND user_id = ${userId}
    `;
  }
  return { ok: true, id: target.id, name: target.name, paid };
}

export async function deletePlanItemForUser(
  userId: string,
  input: { month?: string; itemId?: string; itemName?: string },
): Promise<{ ok: true; id: string; name: string } | { ok: false; error: string }> {
  const month = input.month && MONTH_RE.test(input.month) ? input.month : currentMonthIso();
  const snap = await loadPlanSnapshotForUser(userId, month);
  const target = input.itemId
    ? snap.items.find((i) => i.id === input.itemId) ?? null
    : input.itemName
      ? findItem(input.itemName, snap.items)
      : null;
  if (!target) {
    return { ok: false, error: `Não encontrei o item ${input.itemName ?? ""} em ${month}.` };
  }
  await sql`DELETE FROM plan_items WHERE id = ${target.id} AND user_id = ${userId}`;
  return { ok: true, id: target.id, name: target.name };
}

export async function deletePlanGroupForUser(
  userId: string,
  input: { groupId?: string; groupName?: string },
): Promise<{ ok: true; id: string; name: string } | { ok: false; error: string }> {
  await ensurePlanGroupSchema();
  const groups = await sql`SELECT id, name FROM plan_groups WHERE user_id = ${userId}`;
  const target = input.groupId
    ? groups.find((g) => String(g.id) === input.groupId)
    : input.groupName
      ? groups.find((g) => String(g.name).toLowerCase() === input.groupName?.trim().toLowerCase())
      : null;
  if (!target) {
    return { ok: false, error: `Não encontrei o grupo ${input.groupName ?? ""}.` };
  }
  await sql`DELETE FROM plan_items WHERE group_id = ${target.id} AND user_id = ${userId}`;
  await sql`DELETE FROM plan_groups WHERE id = ${target.id} AND user_id = ${userId}`;
  return { ok: true, id: String(target.id), name: String(target.name) };
}

export async function addPlanIncomeForUser(
  userId: string,
  input: { month?: string; description: string; amount: number },
): Promise<{ ok: true; id: string; description: string; amount: number; totalSalary: number }> {
  const month = input.month && MONTH_RE.test(input.month) ? input.month : currentMonthIso();
  await ensurePlanIncomeTable();
  const desc = input.description.trim().slice(0, 80) || "Receita";
  const amount = Math.round(input.amount * 100) / 100;
  const rows = await sql`
    INSERT INTO plan_income (user_id, month, description, amount)
    VALUES (${userId}, ${month}, ${desc}, ${amount})
    RETURNING id, description, amount
  `;
  const incomes = await syncMonthTotal(userId, month);
  const totalSalary = incomes.reduce((s, i) => s + i.amount, 0);
  return {
    ok: true,
    id: String(rows[0].id),
    description: String(rows[0].description),
    amount: Number(rows[0].amount),
    totalSalary,
  };
}
