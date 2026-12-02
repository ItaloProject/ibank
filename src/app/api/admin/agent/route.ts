import { NextResponse } from "next/server";
import { requireAdmin } from "@/lib/auth";
import sql from "@/lib/db";
import { ensureAgentSchema } from "@/lib/server/agent-schema";

export const dynamic = "force-dynamic";

function maskUser(uid: string): string {
  if (uid.length <= 4) return "***";
  return `${uid.slice(0, 2)}***${uid.slice(-2)}`;
}

/** Painel admin do agente: runs, tokens, latência, custo, ferramentas e vínculo com bot_feedback. */
export async function GET() {
  const admin = await requireAdmin();
  if (admin instanceof NextResponse) return admin;

  await ensureAgentSchema();

  const [summaryRows, layerRows, toolRows, recentRows] = await Promise.all([
    sql`
      SELECT
        COUNT(*)::int AS total_runs,
        COUNT(*) FILTER (WHERE r.route = 'deterministic')::int AS deterministic_runs,
        COUNT(*) FILTER (WHERE r.route = 'graph')::int AS graph_runs,
        COUNT(*) FILTER (WHERE r.status = 'offline')::int AS offline_runs,
        COUNT(*) FILTER (WHERE r.status = 'error')::int AS error_runs,
        COALESCE(ROUND(AVG(r.latency_ms)), 0)::int AS avg_latency_ms,
        COALESCE(SUM(r.tokens_in), 0)::int AS tokens_in,
        COALESCE(SUM(r.tokens_out), 0)::int AS tokens_out,
        COALESCE(SUM(r.estimated_cost_usd), 0)::float AS total_cost_usd,
        COUNT(*) FILTER (WHERE bf.kind = 'up')::int AS feedback_up,
        COUNT(*) FILTER (WHERE bf.kind = 'down')::int AS feedback_down,
        COUNT(*) FILTER (WHERE bf.kind = 'sem_resposta')::int AS feedback_unanswered
      FROM agent_runs r
      LEFT JOIN bot_feedback bf ON bf.id = r.feedback_id
      WHERE r.created_at > NOW() - INTERVAL '30 days'
    `,
    sql`
      SELECT layer, COUNT(*)::int AS count
      FROM agent_runs
      WHERE created_at > NOW() - INTERVAL '30 days'
      GROUP BY layer
      ORDER BY count DESC
    `,
    sql`
      SELECT
        t->>'name' AS name,
        COUNT(*)::int AS calls,
        COUNT(*) FILTER (WHERE (t->>'ok')::boolean IS FALSE)::int AS failures
      FROM agent_runs r,
      LATERAL jsonb_array_elements(r.tools) AS t
      WHERE r.created_at > NOW() - INTERVAL '30 days'
      GROUP BY t->>'name'
      ORDER BY calls DESC
      LIMIT 20
    `,
    sql`
      SELECT
        r.id, r.thread_id, r.user_id, r.surface, r.route, r.layer, r.provider, r.model,
        r.tokens_in, r.tokens_out, r.estimated_cost_usd::float AS estimated_cost_usd,
        r.latency_ms, r.ttft_ms, r.tools, r.status, r.error, r.question_preview,
        r.feedback_id, bf.kind AS feedback_kind, r.created_at
      FROM agent_runs r
      LEFT JOIN bot_feedback bf ON bf.id = r.feedback_id
      ORDER BY r.created_at DESC
      LIMIT 50
    `,
  ]);

  const s = summaryRows[0] ?? {};
  return NextResponse.json({
    resumo30d: {
      totalRuns: Number(s.total_runs ?? 0),
      deterministicRuns: Number(s.deterministic_runs ?? 0),
      graphRuns: Number(s.graph_runs ?? 0),
      offlineRuns: Number(s.offline_runs ?? 0),
      errorRuns: Number(s.error_runs ?? 0),
      avgLatencyMs: Number(s.avg_latency_ms ?? 0),
      tokensIn: Number(s.tokens_in ?? 0),
      tokensOut: Number(s.tokens_out ?? 0),
      totalCostUsd: Number(s.total_cost_usd ?? 0),
      feedbackUp: Number(s.feedback_up ?? 0),
      feedbackDown: Number(s.feedback_down ?? 0),
      feedbackUnanswered: Number(s.feedback_unanswered ?? 0),
    },
    porCamada: layerRows.map((r) => ({ layer: String(r.layer), count: Number(r.count) })),
    topTools: toolRows.map((r) => ({
      name: String(r.name),
      calls: Number(r.calls),
      failures: Number(r.failures),
    })),
    recentes: recentRows.map((r) => ({
      id: Number(r.id),
      threadId: String(r.thread_id),
      userMasked: maskUser(String(r.user_id)),
      surface: String(r.surface),
      route: String(r.route),
      layer: String(r.layer),
      provider: r.provider ? String(r.provider) : null,
      model: r.model ? String(r.model) : null,
      tokensIn: Number(r.tokens_in ?? 0),
      tokensOut: Number(r.tokens_out ?? 0),
      estimatedCostUsd: Number(r.estimated_cost_usd ?? 0),
      latencyMs: Number(r.latency_ms ?? 0),
      ttftMs: r.ttft_ms != null ? Number(r.ttft_ms) : null,
      tools: Array.isArray(r.tools) ? r.tools : [],
      status: String(r.status),
      error: r.error ? String(r.error) : null,
      questionPreview: String(r.question_preview ?? ""),
      feedbackId: r.feedback_id != null ? Number(r.feedback_id) : null,
      feedbackKind: r.feedback_kind ? String(r.feedback_kind) : null,
      createdAt: r.created_at,
    })),
  });
}
