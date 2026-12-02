-- Fundação do Agente Muvo (Fase 1): threads, checkpoints LangGraph, writes e trilha de execução (agent_runs).
-- Seguro para rodar de forma idempotente no Supabase / Postgres.

CREATE TABLE IF NOT EXISTS agent_threads (
  thread_id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  surface VARCHAR(24) NOT NULL DEFAULT 'investimentos',
  title TEXT NOT NULL DEFAULT '',
  summary TEXT NOT NULL DEFAULT '',
  pending_task JSONB DEFAULT NULL,
  last_message_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS agent_threads_user_idx
  ON agent_threads (user_id, last_message_at DESC);

CREATE TABLE IF NOT EXISTS agent_checkpoints (
  thread_id TEXT NOT NULL REFERENCES agent_threads(thread_id) ON DELETE CASCADE,
  checkpoint_ns TEXT NOT NULL DEFAULT '',
  checkpoint_id TEXT NOT NULL,
  parent_checkpoint_id TEXT DEFAULT NULL,
  checkpoint_type TEXT NOT NULL DEFAULT 'json',
  checkpoint_data TEXT NOT NULL,
  metadata_type TEXT NOT NULL DEFAULT 'json',
  metadata_data TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (thread_id, checkpoint_ns, checkpoint_id)
);

CREATE INDEX IF NOT EXISTS agent_checkpoints_lookup_idx
  ON agent_checkpoints (thread_id, checkpoint_ns, created_at DESC);

CREATE TABLE IF NOT EXISTS agent_checkpoint_writes (
  thread_id TEXT NOT NULL REFERENCES agent_threads(thread_id) ON DELETE CASCADE,
  checkpoint_ns TEXT NOT NULL DEFAULT '',
  checkpoint_id TEXT NOT NULL,
  task_id TEXT NOT NULL,
  idx INTEGER NOT NULL,
  task_path TEXT NOT NULL DEFAULT '',
  channel TEXT NOT NULL,
  value_type TEXT NOT NULL DEFAULT 'json',
  value_data TEXT NOT NULL,
  PRIMARY KEY (thread_id, checkpoint_ns, checkpoint_id, task_id, idx)
);

CREATE TABLE IF NOT EXISTS agent_runs (
  id BIGSERIAL PRIMARY KEY,
  thread_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  surface VARCHAR(24) NOT NULL DEFAULT 'investimentos',
  route VARCHAR(24) NOT NULL,
  layer VARCHAR(32) NOT NULL,
  provider VARCHAR(24) DEFAULT NULL,
  model VARCHAR(80) DEFAULT NULL,
  tokens_in INTEGER NOT NULL DEFAULT 0,
  tokens_out INTEGER NOT NULL DEFAULT 0,
  estimated_cost_usd NUMERIC(10, 6) NOT NULL DEFAULT 0,
  latency_ms INTEGER NOT NULL DEFAULT 0,
  ttft_ms INTEGER DEFAULT NULL,
  tools JSONB NOT NULL DEFAULT '[]'::jsonb,
  status VARCHAR(24) NOT NULL DEFAULT 'ok',
  error TEXT DEFAULT NULL,
  question_preview TEXT NOT NULL DEFAULT '',
  feedback_id BIGINT DEFAULT NULL REFERENCES bot_feedback(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS agent_runs_created_idx
  ON agent_runs (created_at DESC);

CREATE INDEX IF NOT EXISTS agent_runs_user_idx
  ON agent_runs (user_id, created_at DESC);

CREATE INDEX IF NOT EXISTS agent_runs_feedback_idx
  ON agent_runs (feedback_id)
  WHERE feedback_id IS NOT NULL;
