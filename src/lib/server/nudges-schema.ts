import sql from "@/lib/db";
import { missingTables, runDdl } from "@/lib/schema-check";

let ensured: Promise<void> | null = null;

const NUDGES_TABLES = ["user_nudges_log", "user_nudge_preferences"];

export type NudgeCategory = "plan_leftover" | "turbo_ceiling" | "portfolio_alert";
export type NudgeStatus = "pending" | "shown" | "clicked" | "dismissed" | "opt_out";

export type UserNudgePreferenceRow = {
  userId: string;
  optOutAll: boolean;
  disabledCategories: NudgeCategory[];
};

export type UserNudgeLogRow = {
  id: number;
  userId: string;
  category: NudgeCategory;
  dedupeKey: string;
  title: string;
  body: string;
  actionHref: string | null;
  status: NudgeStatus;
  surface: string;
  createdAt: string;
  resolvedAt: string | null;
};

/** Garante as tabelas de proatividade controlada uma vez por processo. */
export function ensureNudgesSchema(): Promise<void> {
  ensured ??= (async () => {
    const missing = await missingTables(NUDGES_TABLES);
    if (missing.length === 0) return;

    await runDdl(async (tx) => {
      await tx`
        CREATE TABLE IF NOT EXISTS user_nudges_log (
          id BIGSERIAL PRIMARY KEY,
          user_id TEXT NOT NULL,
          category VARCHAR(40) NOT NULL,
          dedupe_key TEXT NOT NULL,
          title TEXT NOT NULL,
          body TEXT NOT NULL,
          action_href TEXT DEFAULT NULL,
          status VARCHAR(24) NOT NULL DEFAULT 'pending',
          surface VARCHAR(24) NOT NULL DEFAULT 'investimentos',
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          resolved_at TIMESTAMPTZ DEFAULT NULL
        )
      `;
      await tx`CREATE INDEX IF NOT EXISTS user_nudges_log_user_created_idx ON user_nudges_log (user_id, created_at DESC)`;
      await tx`CREATE INDEX IF NOT EXISTS user_nudges_log_user_cat_idx ON user_nudges_log (user_id, category, created_at DESC)`;
      await tx`CREATE INDEX IF NOT EXISTS user_nudges_log_dedupe_idx ON user_nudges_log (user_id, dedupe_key, created_at DESC)`;

      await tx`
        CREATE TABLE IF NOT EXISTS user_nudge_preferences (
          user_id TEXT PRIMARY KEY,
          opt_out_all BOOLEAN NOT NULL DEFAULT FALSE,
          disabled_categories JSONB NOT NULL DEFAULT '[]'::jsonb,
          updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )
      `;
    });
  })().catch((err) => {
    ensured = null;
    throw err;
  });
  return ensured;
}

export async function getUserNudgePreferences(userId: string): Promise<UserNudgePreferenceRow> {
  await ensureNudgesSchema();
  const rows = await sql`
    SELECT user_id, opt_out_all, disabled_categories
    FROM user_nudge_preferences
    WHERE user_id = ${userId}
    LIMIT 1
  `;
  if (rows.length === 0) {
    return { userId, optOutAll: false, disabledCategories: [] };
  }
  const r = rows[0];
  const rawDisabled = Array.isArray(r.disabled_categories) ? r.disabled_categories : [];
  return {
    userId: String(r.user_id),
    optOutAll: Boolean(r.opt_out_all),
    disabledCategories: rawDisabled.filter(
      (c): c is NudgeCategory =>
        c === "plan_leftover" || c === "turbo_ceiling" || c === "portfolio_alert",
    ),
  };
}

export async function setUserNudgePreferences(
  userId: string,
  input: { optOutAll?: boolean; disableCategory?: NudgeCategory; enableCategory?: NudgeCategory },
): Promise<UserNudgePreferenceRow> {
  const current = await getUserNudgePreferences(userId);
  const nextOptOutAll = input.optOutAll ?? current.optOutAll;
  const set = new Set<NudgeCategory>(current.disabledCategories);
  if (input.disableCategory) set.add(input.disableCategory);
  if (input.enableCategory) set.delete(input.enableCategory);
  const disabled = [...set];

  await sql`
    INSERT INTO user_nudge_preferences (user_id, opt_out_all, disabled_categories, updated_at)
    VALUES (${userId}, ${nextOptOutAll}, ${JSON.stringify(disabled)}::jsonb, NOW())
    ON CONFLICT (user_id) DO UPDATE SET
      opt_out_all = EXCLUDED.opt_out_all,
      disabled_categories = EXCLUDED.disabled_categories,
      updated_at = NOW()
  `;
  return { userId, optOutAll: nextOptOutAll, disabledCategories: disabled };
}

export async function listRecentUserNudges(userId: string, lookbackDays = 30): Promise<UserNudgeLogRow[]> {
  await ensureNudgesSchema();
  const safeDays = Math.max(1, Math.min(lookbackDays, 90));
  const rows = await sql`
    SELECT id, user_id, category, dedupe_key, title, body, action_href, status, surface, created_at, resolved_at
    FROM user_nudges_log
    WHERE user_id = ${userId}
      AND created_at >= NOW() - (${safeDays} * INTERVAL '1 day')
    ORDER BY created_at DESC
    LIMIT 100
  `;
  return rows.map((r) => ({
    id: Number(r.id),
    userId: String(r.user_id),
    category: String(r.category) as NudgeCategory,
    dedupeKey: String(r.dedupe_key),
    title: String(r.title),
    body: String(r.body),
    actionHref: r.action_href ? String(r.action_href) : null,
    status: String(r.status) as NudgeStatus,
    surface: String(r.surface),
    createdAt: new Date(r.created_at as string | Date).toISOString(),
    resolvedAt: r.resolved_at ? new Date(r.resolved_at as string | Date).toISOString() : null,
  }));
}

export async function recordUserNudge(input: {
  userId: string;
  category: NudgeCategory;
  dedupeKey: string;
  title: string;
  body: string;
  actionHref?: string | null;
  status?: NudgeStatus;
  surface?: string;
}): Promise<number | null> {
  await ensureNudgesSchema();
  const rows = await sql`
    INSERT INTO user_nudges_log (
      user_id, category, dedupe_key, title, body, action_href, status, surface
    )
    VALUES (
      ${input.userId},
      ${input.category},
      ${input.dedupeKey},
      ${input.title.slice(0, 140)},
      ${input.body.slice(0, 500)},
      ${input.actionHref ?? null},
      ${input.status ?? "pending"},
      ${input.surface ?? "investimentos"}
    )
    RETURNING id
  `;
  return rows[0]?.id != null ? Number(rows[0].id) : null;
}

export async function updateNudgeStatus(
  nudgeId: number,
  userId: string,
  status: NudgeStatus,
): Promise<boolean> {
  await ensureNudgesSchema();
  const resolved = status === "clicked" || status === "dismissed" || status === "opt_out";
  const rows = await sql`
    UPDATE user_nudges_log
    SET status = ${status},
        resolved_at = CASE WHEN ${resolved} THEN NOW() ELSE resolved_at END
    WHERE id = ${nudgeId} AND user_id = ${userId}
    RETURNING id
  `;
  return rows.length > 0;
}
