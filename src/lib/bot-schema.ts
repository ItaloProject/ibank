import sql from "@/lib/db";
import type { FeedbackKind } from "@/lib/bot-feedback";
import { missingColumns, missingTables } from "@/lib/schema-check";

let ensured: Promise<void> | null = null;

const BOT_COLUMNS = [
  "risk_profile",
  "whatsapp_phone",
  "whatsapp_verified_at",
  "whatsapp_last_inbound_at",
  "whatsapp_link_code",
  "whatsapp_link_expires",
  "whatsapp_pending_report_at",
  "whatsapp_consent_at",
];
const BOT_TABLES = ["bot_usage", "bot_feedback"];

/** Colunas e tabelas do bot (perfil de risco, WhatsApp, limites de uso), criadas uma vez por processo. */
export function ensureBotSchema(): Promise<void> {
  ensured ??= (async () => {
    // Só altera se algo faltar: o ALTER TABLE pede bloqueio exclusivo mesmo quando a coluna já existe,
    // e rodar isso a cada instância nova deixa as outras consultas de app_users na fila.
    const [columns, tables] = await Promise.all([missingColumns("app_users", BOT_COLUMNS), missingTables(BOT_TABLES)]);
    if (columns.length === 0 && tables.length === 0) return;
    await sql`ALTER TABLE app_users ADD COLUMN IF NOT EXISTS risk_profile VARCHAR(20) DEFAULT NULL`;
    await sql`ALTER TABLE app_users ADD COLUMN IF NOT EXISTS whatsapp_phone VARCHAR(20) DEFAULT NULL`;
    await sql`ALTER TABLE app_users ADD COLUMN IF NOT EXISTS whatsapp_verified_at TIMESTAMPTZ DEFAULT NULL`;
    await sql`ALTER TABLE app_users ADD COLUMN IF NOT EXISTS whatsapp_last_inbound_at TIMESTAMPTZ DEFAULT NULL`;
    await sql`ALTER TABLE app_users ADD COLUMN IF NOT EXISTS whatsapp_link_code VARCHAR(12) DEFAULT NULL`;
    await sql`ALTER TABLE app_users ADD COLUMN IF NOT EXISTS whatsapp_link_expires TIMESTAMPTZ DEFAULT NULL`;
    await sql`ALTER TABLE app_users ADD COLUMN IF NOT EXISTS whatsapp_pending_report_at TIMESTAMPTZ DEFAULT NULL`;
    await sql`ALTER TABLE app_users ADD COLUMN IF NOT EXISTS whatsapp_consent_at TIMESTAMPTZ DEFAULT NULL`;
    await sql`CREATE UNIQUE INDEX IF NOT EXISTS app_users_whatsapp_phone_key ON app_users (whatsapp_phone) WHERE whatsapp_phone IS NOT NULL`;
    await sql`
      CREATE TABLE IF NOT EXISTS bot_usage (
        id BIGSERIAL PRIMARY KEY,
        user_id TEXT NOT NULL,
        kind VARCHAR(20) NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `;
    await sql`CREATE INDEX IF NOT EXISTS bot_usage_user_kind_idx ON bot_usage (user_id, kind, created_at)`;
    await sql`
      CREATE TABLE IF NOT EXISTS bot_feedback (
        id BIGSERIAL PRIMARY KEY,
        user_id TEXT NOT NULL,
        kind VARCHAR(20) NOT NULL,
        question TEXT NOT NULL DEFAULT '',
        answer TEXT NOT NULL DEFAULT '',
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `;
    await sql`CREATE INDEX IF NOT EXISTS bot_feedback_user_idx ON bot_feedback (user_id, kind, created_at)`;
    await sql`CREATE INDEX IF NOT EXISTS bot_feedback_kind_idx ON bot_feedback (kind, created_at)`;
  })().catch((err) => {
    ensured = null;
    throw err;
  });
  return ensured;
}

/** Guarda 👍, 👎 ou pergunta que o bot não soube responder e devolve o id criado. */
export async function recordBotFeedback(userId: string, kind: FeedbackKind, question: string, answer: string): Promise<number | null> {
  await ensureBotSchema();
  const rows = await sql`
    INSERT INTO bot_feedback (user_id, kind, question, answer)
    VALUES (${userId}, ${kind}, ${question}, ${answer})
    RETURNING id
  `;
  return rows[0]?.id != null ? Number(rows[0].id) : null;
}

/** Últimas respostas que o usuário marcou como ruins, para a IA não repetir o erro. */
export async function recentDislikes(userId: string, limit = 3): Promise<{ pergunta: string; resposta: string }[]> {
  await ensureBotSchema();
  const rows = await sql`
    SELECT question, answer FROM bot_feedback
    WHERE user_id = ${userId} AND kind = 'down' AND created_at > NOW() - INTERVAL '60 days'
    ORDER BY created_at DESC LIMIT ${limit}
  `;
  return rows.map((r) => ({ pergunta: String(r.question).slice(0, 300), resposta: String(r.answer).slice(0, 500) }));
}

/** Registra um uso e diz se ainda está dentro do limite diário. */
export async function consumeDailyQuota(
  userId: string,
  kind: "chat" | "whatsapp" | "feedback" | "search" | "ai",
  limit: number,
  /** Teto somando todos os usuários, para serviços com cota gratuita única. */
  totalLimit?: number,
): Promise<boolean> {
  await ensureBotSchema();
  const rows = await sql`
    SELECT COUNT(*)::int AS n FROM bot_usage
    WHERE user_id = ${userId} AND kind = ${kind} AND created_at > NOW() - INTERVAL '24 hours'
  `;
  if (Number(rows[0]?.n ?? 0) >= limit) return false;
  if (totalLimit !== undefined) {
    const all = await sql`SELECT COUNT(*)::int AS n FROM bot_usage WHERE kind = ${kind} AND created_at > NOW() - INTERVAL '24 hours'`;
    if (Number(all[0]?.n ?? 0) >= totalLimit) return false;
  }
  await sql`INSERT INTO bot_usage (user_id, kind) VALUES (${userId}, ${kind})`;
  return true;
}
