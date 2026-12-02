import { NextResponse } from "next/server";
import { z } from "zod";
import {
  evaluateNudgeCandidates,
  filterEligibleNudges,
  NUDGE_POLICY_LIMITS,
  nudgesEnabled,
} from "@/lib/ai/nudges-policy";
import { requireBotUser } from "@/lib/server/bot-auth";
import {
  getUserNudgePreferences,
  listRecentUserNudges,
  recordUserNudge,
  setUserNudgePreferences,
  updateNudgeStatus,
} from "@/lib/server/nudges-schema";
import { loadPlanSnapshotForUser } from "@/lib/server/plan-agent-actions";
import { getCachedSnapshot } from "@/lib/server/portfolio-snapshot";

export const dynamic = "force-dynamic";

const CategorySchema = z.enum(["plan_leftover", "turbo_ceiling", "portfolio_alert"]);

const PostBodySchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("shown"), nudgeId: z.number().int().positive() }),
  z.object({ action: z.literal("clicked"), nudgeId: z.number().int().positive() }),
  z.object({ action: z.literal("dismissed"), nudgeId: z.number().int().positive() }),
  z.object({ action: z.literal("opt_out_category"), category: CategorySchema, nudgeId: z.number().int().positive().optional() }),
  z.object({ action: z.literal("opt_in_category"), category: CategorySchema }),
  z.object({ action: z.literal("opt_out_all") }),
  z.object({ action: z.literal("opt_in_all") }),
]);

export async function GET(request: Request) {
  const auth = await requireBotUser();
  if (auth instanceof NextResponse) return auth;

  if (!nudgesEnabled()) {
    return NextResponse.json({
      enabled: false,
      nudges: [],
      policy: NUDGE_POLICY_LIMITS,
    });
  }

  const url = new URL(request.url);
  const month = url.searchParams.get("month") ?? new Date().toISOString().slice(0, 7);

  const [prefs, history, snap, planSnap] = await Promise.all([
    getUserNudgePreferences(auth.userId),
    listRecentUserNudges(auth.userId, 30),
    getCachedSnapshot(auth.userId).catch(() => null),
    loadPlanSnapshotForUser(auth.userId, month).catch(() => null),
  ]);

  const planLeftover = planSnap
    ? planSnap.salary - planSnap.items.reduce((s, it) => s + Math.max(it.planned, it.actual), 0)
    : undefined;

  const turbos = (snap?.turbos ?? [])
    .filter((t) => typeof t.teto === "number" && t.teto > 0)
    .map((t) => ({ nome: t.nome, saldo: t.saldo, teto: t.teto! }));

  const candidates = evaluateNudgeCandidates({
    month,
    planLeftover,
    turbos,
    alerts: snap?.alerts ?? [],
  });

  const { eligible } = filterEligibleNudges(candidates, { prefs, history, enabled: true });

  const createdNudges: {
    id: number | null;
    category: string;
    title: string;
    body: string;
    actionHref: string;
    surface: string;
  }[] = [];

  for (const c of eligible) {
    const id = await recordUserNudge({
      userId: auth.userId,
      category: c.category,
      dedupeKey: c.dedupeKey,
      title: c.title,
      body: c.body,
      actionHref: c.actionHref,
      status: "pending",
      surface: c.surface,
    });
    createdNudges.push({
      id,
      category: c.category,
      title: c.title,
      body: c.body,
      actionHref: c.actionHref,
      surface: c.surface,
    });
  }

  return NextResponse.json({
    enabled: true,
    nudges: createdNudges,
    preferences: prefs,
    policy: NUDGE_POLICY_LIMITS,
  });
}

export async function POST(request: Request) {
  const auth = await requireBotUser();
  if (auth instanceof NextResponse) return auth;

  const rawBody = await request.json().catch(() => null);
  const parsed = PostBodySchema.safeParse(rawBody);
  if (!parsed.success) {
    return NextResponse.json({ error: "Ação de nudge inválida." }, { status: 400 });
  }

  const d = parsed.data;
  if (d.action === "shown" || d.action === "clicked" || d.action === "dismissed") {
    const updated = await updateNudgeStatus(d.nudgeId, auth.userId, d.action);
    if (!updated) {
      return NextResponse.json({ error: "Nudge não encontrado." }, { status: 404 });
    }
    return NextResponse.json({ ok: true, status: d.action });
  }

  if (d.action === "opt_out_all") {
    const prefs = await setUserNudgePreferences(auth.userId, { optOutAll: true });
    return NextResponse.json({ ok: true, preferences: prefs });
  }

  if (d.action === "opt_in_all") {
    const prefs = await setUserNudgePreferences(auth.userId, { optOutAll: false });
    return NextResponse.json({ ok: true, preferences: prefs });
  }

  if (d.action === "opt_out_category") {
    if (d.nudgeId) {
      await updateNudgeStatus(d.nudgeId, auth.userId, "opt_out").catch(() => false);
    }
    const prefs = await setUserNudgePreferences(auth.userId, { disableCategory: d.category });
    return NextResponse.json({ ok: true, preferences: prefs });
  }

  const prefs = await setUserNudgePreferences(auth.userId, { enableCategory: d.category });
  return NextResponse.json({ ok: true, preferences: prefs });
}
