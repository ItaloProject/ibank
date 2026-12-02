-- Fase 2 (Etapa 4): Proatividade controlada com user_nudges_log e opt-out rígido.
-- Desligada por padrão atrás de MUVO_NUDGES_ENABLED.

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
);

CREATE INDEX IF NOT EXISTS user_nudges_log_user_created_idx
  ON user_nudges_log (user_id, created_at DESC);

CREATE INDEX IF NOT EXISTS user_nudges_log_user_cat_idx
  ON user_nudges_log (user_id, category, created_at DESC);

CREATE INDEX IF NOT EXISTS user_nudges_log_dedupe_idx
  ON user_nudges_log (user_id, dedupe_key, created_at DESC);

CREATE TABLE IF NOT EXISTS user_nudge_preferences (
  user_id TEXT PRIMARY KEY,
  opt_out_all BOOLEAN NOT NULL DEFAULT FALSE,
  disabled_categories JSONB NOT NULL DEFAULT '[]'::jsonb,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
