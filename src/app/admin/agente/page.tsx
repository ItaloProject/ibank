"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { Bot, Cpu, Coins, Clock, Wrench, ThumbsUp, ThumbsDown, AlertTriangle } from "lucide-react";
import { useUser } from "@/context/user-context";
import { PageHeader, PageShell, PageBody } from "@/components/mobile";

interface AgentToolLog {
  name: string;
  ok?: boolean;
  durationMs?: number;
  risk?: string;
}

interface AgentRunRow {
  id: number;
  threadId: string;
  userMasked: string;
  surface: string;
  route: string;
  layer: string;
  provider: string | null;
  model: string | null;
  tokensIn: number;
  tokensOut: number;
  estimatedCostUsd: number;
  latencyMs: number;
  ttftMs: number | null;
  tools: AgentToolLog[];
  status: string;
  error: string | null;
  questionPreview: string;
  feedbackId: number | null;
  feedbackKind: string | null;
  createdAt: string;
}

interface AgentReport {
  resumo30d: {
    totalRuns: number;
    deterministicRuns: number;
    graphRuns: number;
    offlineRuns: number;
    errorRuns: number;
    avgLatencyMs: number;
    tokensIn: number;
    tokensOut: number;
    totalCostUsd: number;
    feedbackUp: number;
    feedbackDown: number;
    feedbackUnanswered: number;
  };
  porCamada: Array<{ layer: string; count: number }>;
  topTools: Array<{ name: string; calls: number; failures: number }>;
  recentes: AgentRunRow[];
}

const FILTERS = [
  { id: "todos", label: "Todos" },
  { id: "deterministic", label: "Determinístico" },
  { id: "graph", label: "Grafo / LLM" },
  { id: "offline", label: "Offline" },
  { id: "error", label: "Erros" },
  { id: "com_feedback", label: "Com feedback" },
] as const;

type Filter = (typeof FILTERS)[number]["id"];

export default function AdminAgentePage() {
  const { isAdmin } = useUser();
  const router = useRouter();
  const [report, setReport] = useState<AgentReport | null>(null);
  const [failed, setFailed] = useState(false);
  const [filter, setFilter] = useState<Filter>("todos");

  useEffect(() => {
    if (!isAdmin) {
      router.replace("/");
      return;
    }
    fetch("/api/admin/agent")
      .then((r) => (r.ok ? r.json() : Promise.reject()))
      .then(setReport)
      .catch(() => setFailed(true));
  }, [isAdmin]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!isAdmin) return null;

  const s = report?.resumo30d;
  const rows = (report?.recentes ?? []).filter((r) => {
    if (filter === "todos") return true;
    if (filter === "deterministic" || filter === "graph") return r.route === filter;
    if (filter === "offline" || filter === "error") return r.status === filter;
    if (filter === "com_feedback") return Boolean(r.feedbackKind);
    return true;
  });

  const stats = [
    { label: "Execuções (30d)", value: s ? String(s.totalRuns) : "—", icon: Bot },
    {
      label: "Determinístico / Grafo",
      value: s ? `${s.deterministicRuns} / ${s.graphRuns}` : "—",
      icon: Cpu,
    },
    {
      label: "Latência média",
      value: s ? `${s.avgLatencyMs} ms` : "—",
      icon: Clock,
    },
    {
      label: "Tokens (in / out)",
      value: s ? `${s.tokensIn.toLocaleString("pt-BR")} / ${s.tokensOut.toLocaleString("pt-BR")}` : "—",
      icon: Wrench,
    },
    {
      label: "Custo est. (USD)",
      value: s ? `$${s.totalCostUsd.toFixed(4)}` : "—",
      icon: Coins,
    },
    {
      label: "Feedback (👍 / 👎 / sem resp.)",
      value: s ? `${s.feedbackUp} / ${s.feedbackDown} / ${s.feedbackUnanswered}` : "—",
      icon: ThumbsUp,
    },
  ];

  return (
    <PageShell>
      <PageHeader
        width="cozy"
        title="Agente & IA"
        description="Telemetria de execuções do agente: tokens, latência, ferramentas, custo estimado e vínculo com bot_feedback (últimos 30 dias)"
      />

      <PageBody width="cozy">
        <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
          {stats.map(({ label, value, icon: Icon }) => (
            <div key={label} className="rounded-2xl border bg-card px-4 py-3.5">
              <div className="flex items-center justify-between gap-2">
                <p className="text-lg font-bold leading-none tabular-nums">{value}</p>
                <Icon className="h-4 w-4 text-muted-foreground shrink-0" />
              </div>
              <p className="text-[11px] text-muted-foreground mt-1.5">{label}</p>
            </div>
          ))}
        </div>

        {report && (report.porCamada.length > 0 || report.topTools.length > 0) && (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            <div className="rounded-2xl border bg-card p-4">
              <h2 className="text-xs font-semibold text-muted-foreground uppercase tracking-wide mb-2.5">
                Por camada (30d)
              </h2>
              <div className="flex flex-wrap gap-1.5">
                {report.porCamada.map((c) => (
                  <span
                    key={c.layer}
                    className="inline-flex items-center gap-1.5 rounded-full bg-muted px-2.5 py-1 text-xs"
                  >
                    <span className="font-medium">{c.layer}</span>
                    <span className="text-muted-foreground tabular-nums">{c.count}</span>
                  </span>
                ))}
              </div>
            </div>

            <div className="rounded-2xl border bg-card p-4">
              <h2 className="text-xs font-semibold text-muted-foreground uppercase tracking-wide mb-2.5">
                Ferramentas mais chamadas (30d)
              </h2>
              {report.topTools.length === 0 ? (
                <p className="text-xs text-muted-foreground">Nenhuma ferramenta chamada no período.</p>
              ) : (
                <div className="flex flex-wrap gap-1.5">
                  {report.topTools.map((t) => (
                    <span
                      key={t.name}
                      className="inline-flex items-center gap-1.5 rounded-full bg-muted px-2.5 py-1 text-xs"
                    >
                      <span className="font-mono text-[11px]">{t.name}</span>
                      <span className="text-muted-foreground tabular-nums">{t.calls}x</span>
                      {t.failures > 0 && (
                        <span className="text-destructive text-[10px]">({t.failures} falha)</span>
                      )}
                    </span>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}

        <div className="flex gap-2 overflow-x-auto pb-1">
          {FILTERS.map((f) => (
            <button
              key={f.id}
              type="button"
              onClick={() => setFilter(f.id)}
              className={`shrink-0 rounded-full px-3 py-1.5 text-xs font-medium transition-colors ${
                filter === f.id
                  ? "bg-foreground text-background"
                  : "bg-muted text-muted-foreground hover:text-foreground"
              }`}
            >
              {f.label}
            </button>
          ))}
        </div>

        <div className="rounded-2xl border bg-card overflow-hidden">
          {failed ? (
            <p className="py-14 text-center text-sm text-muted-foreground">
              Não foi possível carregar as execuções do agente.
            </p>
          ) : !report ? (
            <div className="divide-y">
              {[1, 2, 3].map((i) => (
                <div key={i} className="h-16 animate-pulse bg-muted/40" />
              ))}
            </div>
          ) : rows.length === 0 ? (
            <div className="py-14 text-center">
              <Bot className="h-7 w-7 text-muted-foreground/50 mx-auto mb-2" />
              <p className="text-sm text-muted-foreground">Nenhuma execução encontrada para esse filtro.</p>
            </div>
          ) : (
            <ul className="divide-y">
              {rows.map((r) => (
                <li key={r.id} className="px-4 py-3.5 space-y-1.5">
                  <div className="flex items-start justify-between gap-3">
                    <p className="text-sm font-medium leading-snug line-clamp-2">
                      {r.questionPreview || "(sem prévia)"}
                    </p>
                    <span className="shrink-0 text-[11px] text-muted-foreground tabular-nums">
                      {r.latencyMs} ms
                    </span>
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                    <span className="rounded-full bg-muted px-2 py-0.5 font-medium">
                      {r.route} · {r.layer}
                    </span>
                    <span className="rounded-full bg-muted px-2 py-0.5 text-muted-foreground">
                      {r.surface}
                    </span>
                    <span className="rounded-full bg-muted px-2 py-0.5 text-muted-foreground font-mono">
                      {r.userMasked}
                    </span>
                    {r.model && (
                      <span className="rounded-full bg-sky-500/10 text-sky-600 dark:text-sky-400 px-2 py-0.5">
                        {r.provider ? `${r.provider}/` : ""}{r.model}
                      </span>
                    )}
                    {(r.tokensIn > 0 || r.tokensOut > 0) && (
                      <span className="text-muted-foreground tabular-nums">
                        {r.tokensIn}→{r.tokensOut} tok (${r.estimatedCostUsd.toFixed(4)})
                      </span>
                    )}
                    {r.status !== "ok" && (
                      <span className="inline-flex items-center gap-1 rounded-full bg-amber-500/10 text-amber-600 dark:text-amber-400 px-2 py-0.5">
                        <AlertTriangle className="h-3 w-3" />
                        {r.status}
                      </span>
                    )}
                    {r.feedbackKind === "up" && (
                      <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 px-2 py-0.5">
                        <ThumbsUp className="h-3 w-3" /> útil
                      </span>
                    )}
                    {r.feedbackKind === "down" && (
                      <span className="inline-flex items-center gap-1 rounded-full bg-destructive/10 text-destructive px-2 py-0.5">
                        <ThumbsDown className="h-3 w-3" /> ruim
                      </span>
                    )}
                    {r.feedbackKind === "sem_resposta" && (
                      <span className="inline-flex items-center gap-1 rounded-full bg-violet-500/10 text-violet-600 dark:text-violet-400 px-2 py-0.5">
                        sem resposta
                      </span>
                    )}
                    {r.tools.length > 0 && (
                      <span className="text-muted-foreground font-mono">
                        tools: {r.tools.map((t) => t.name).join(", ")}
                      </span>
                    )}
                  </div>
                </li>
              ))}
            </ul>
          )}
        </div>
      </PageBody>
    </PageShell>
  );
}
