"use client";

import { Fragment, useCallback, useEffect, useId, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import type { BotAlert } from "@/lib/alerts";
import {
  pct,
  uid,
  welcome,
  alertsReply,
  replyFor,
  rebalReply,
  transitionReply,
  aporteDeadlineReply,
  EXPLAIN_GOAL_EVENT,
  EXPLAIN_GOAL_QUESTION,
  type Block,
  type BotPortfolioContext,
  type Msg,
  type Tone,
} from "@/lib/bot-replies";
export { EXPLAIN_GOAL_EVENT, EXPLAIN_GOAL_QUESTION } from "@/lib/bot-replies";
import { detectIntent, keywordIntent, profileTarget, type Intent } from "@/lib/bot-intent";
import { matchLocalPortfolio } from "@/lib/bot-local";
import { askAbout, asksExample, findTerms, holdingsFor, termById, termExample, termMarkdown, type Term } from "@/lib/glossary";
import { dayYieldReply, financeReply, followUpAmountReply, missingPeriodReply, withPendingPeriod, type DayYield } from "@/lib/genie/local-answer";
import { answerMarkdown } from "@/lib/genie/answer";
import { chatTopic, investorChatText, looksLikeWebQuestion } from "@/lib/genie/chat";
import { complianceRefusal, curatedKnowledgeReply, marketRateReply, type MarketRatesInput } from "@/lib/ai/knowledge";
import { SNOOZE_DAYS, alertStatus, snoozeChoice, type AlertChoices } from "@/lib/alert-choices";
import {
  ALERTS_CHANGED_EVENT,
  loadAlertPrefs,
  saveAlertChoices,
  saveSeenAlerts,
} from "@/lib/alert-storage";
import {
  X, ArrowUp, ArrowRight, Bell, PieChart, Building2, Scale, FileDown, Target, RotateCcw,
  Maximize2, Minimize2, AlertTriangle, AlertOctagon, CheckCircle2, MessageCircle, SlidersHorizontal, ThumbsUp, ThumbsDown,
  Clock, EyeOff, ChevronDown,
  type LucideIcon,
} from "lucide-react";
import { cn, formatCurrency } from "@/lib/utils";
import type { MarketResearchPayload } from "@/lib/market-research";
import { FALLBACK_CDI } from "@/lib/investment-rates";
import { RISK_PROFILES, type RiskProfile } from "@/lib/rebalance";
import type { ProfileTransition } from "@/lib/profile-transition";
import {
  actionHref,
  actionLabel,
  actionLines,
  type AnalysisPayload,
  type BotAction,
} from "@/lib/plan-view";
import { WhatsappPanel } from "@/components/bot/whatsapp-panel";
import { RiskProfilePicker, saveRiskProfile } from "@/components/bot/risk-profile-picker";
import {
  deleteAgentThreadRemote,
  isUnifiedAgentEnabled,
  migrateLegacyStorageThread,
  streamAgentChat,
} from "@/lib/ai/agent-client";
import type { AgentAction, AgentCard } from "@/lib/ai/agent-sse";
import { readBotPageContext } from "@/lib/bot-page-context";

/** Mascote do Muvo; o desenho tem fundo claro próprio, então serve nos dois temas. */
function BotAvatar({ className }: { className?: string }) {
  return (
    <span className={cn("block shrink-0 overflow-hidden rounded-full bg-white", className)} aria-hidden="true">
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src="/bot/muvo-bot.webp" alt="" width={192} height={192} draggable={false}
        className="h-full w-full object-cover select-none" />
    </span>
  );
}

export type { BotPortfolioContext } from "@/lib/bot-replies";


const INTENTS: Partial<Record<Intent, { label: string; ask: string; icon: LucideIcon }>> = {
  avisos: { label: "Avisos", ask: "Tem algum aviso para mim?", icon: Bell },
  visao: { label: "Visão da carteira", ask: "Quero a visão completa da carteira", icon: PieChart },
  rebal: { label: "Rebalancear carteira", ask: "Como rebalancear minha carteira?", icon: Scale },
  whatsapp: { label: "Enviar no WhatsApp", ask: "Envia o relatório no meu WhatsApp", icon: MessageCircle },
  perfil: { label: "Perfil de risco", ask: "Quero ajustar meu perfil de risco", icon: SlidersHorizontal },
  fiis: { label: "Fundos imobiliários", ask: "Quais fundos imobiliários estão rendendo mais?", icon: Building2 },
  meta: { label: "Quanto falta para a meta", ask: "Quanto falta para a minha meta?", icon: Target },
  pdf: { label: "Baixar PDF", ask: "Gera o PDF do relatório", icon: FileDown },
};

const STORAGE_CHAT = "muvo_bot_chat_v3";
const STORAGE_AGENT_THREAD = "muvo_agent_thread_investimentos";
const STORAGE_AGENT_MIGRATED = "muvo_agent_migrated_inv_v1";
const STORAGE_EXPANDED = "muvo_bot_expanded";
const MAX_STORED = 60;
const THINK_MS = 650;

const LABEL = "text-[10px] font-black uppercase tracking-[0.18em] text-white/45";
const TONE_TEXT: Record<Tone, string> = { pos: "text-emerald-400", warn: "text-amber-400", neg: "text-red-400" };
const FOCUS = "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/70 focus-visible:ring-offset-2 focus-visible:ring-offset-[#05050A]";

function Inline({ text }: { text: string }) {
  const parts = text.split(/(\*\*[^*]+\*\*)/g);
  return (
    <>
      {parts.map((p, i) =>
        p.startsWith("**") && p.endsWith("**")
          ? <strong key={i} className="font-semibold text-white">{p.slice(2, -2)}</strong>
          : <Fragment key={i}>{p}</Fragment>,
      )}
    </>
  );
}

/** Texto da IA: parágrafos, listas com "- " ou "1. " e **negrito**. */
function Markdown({ text }: { text: string }) {
  const groups: { type: "p" | "ul" | "ol"; lines: string[] }[] = [];
  for (const raw of text.split(/\n/)) {
    const line = raw.trim();
    if (!line) {
      groups.push({ type: "p", lines: [] });
      continue;
    }
    const ul = /^[-•*]\s+(.*)$/.exec(line);
    const ol = /^\d+[.)]\s+(.*)$/.exec(line);
    const type = ul ? "ul" : ol ? "ol" : "p";
    const content = ul?.[1] ?? ol?.[1] ?? line.replace(/^#+\s*/, "");
    const last = groups[groups.length - 1];
    if (last && last.type === type && (type !== "p" || last.lines.length > 0)) last.lines.push(content);
    else groups.push({ type, lines: [content] });
  }
  return (
    <div className="space-y-2 text-sm leading-relaxed text-white/80">
      {groups.filter((g) => g.lines.length > 0).map((g, i) => {
        if (g.type === "p") return <p key={i}><Inline text={g.lines.join(" ")} /></p>;
        const Tag = g.type;
        return (
          <Tag key={i} className={cn("space-y-1 pl-5", g.type === "ul" ? "list-disc" : "list-decimal", "marker:text-white/35")}>
            {g.lines.map((l, j) => <li key={j}><Inline text={l} /></li>)}
          </Tag>
        );
      })}
    </div>
  );
}

type NoticeHandlers = {
  status: (id: string) => "snoozed" | "dismissed" | null;
  choose: (id: string, choice: "snooze" | "dismiss" | "undo") => void;
};

function NoticeCard({ alert, onAction, notice }: { alert: BotAlert; onAction: (a: BotAction) => void; notice: NoticeHandlers }) {
  const [expanded, setExpanded] = useState(false);
  const status = notice.status(alert.id);
  const detailId = useId();
  const secondary = cn("inline-flex min-h-9 items-center rounded-lg px-3 text-xs font-medium text-white/60 transition-colors hover:bg-white/[0.08] hover:text-white", FOCUS);
  return (
    <section className={cn("rounded-xl border border-white/[0.08] bg-white/[0.03] p-3 transition-opacity", status && "opacity-60")}>
      <button
        type="button"
        onClick={() => setExpanded((v) => !v)}
        aria-expanded={expanded}
        aria-controls={detailId}
        className="flex w-full items-start gap-2 text-left"
      >
        <div className="min-w-0 flex-1">
          <p className="text-sm font-semibold text-white">{alert.titulo}</p>
          <p className={cn("mt-0.5 text-[11px]", alert.nivel === "alta" ? "text-amber-400" : "text-white/45")}>
            {alert.nivel === "alta" ? "Importante" : "Atenção"}
            <span className="text-white/45">{" · "}{expanded ? "Ver menos" : "Ver mais"}</span>
          </p>
        </div>
        <ChevronDown
          className={cn("mt-0.5 h-4 w-4 shrink-0 text-white/45 transition-transform", expanded && "rotate-180")}
          aria-hidden="true"
        />
      </button>
      {expanded && (
        <div id={detailId} className="mt-2 border-t border-white/[0.08] pt-2">
          <p className="text-xs leading-relaxed text-white/60">{alert.detalhe}</p>
          {status ? (
            <div className="mt-2.5 flex items-center justify-between gap-2" role="status">
              <span className="text-xs text-white/55">
                {status === "snoozed" ? `Vou te lembrar em ${SNOOZE_DAYS} dias.` : "Aviso desconsiderado. Ele não volta a aparecer."}
              </span>
              <button type="button" className={secondary} onClick={() => notice.choose(alert.id, "undo")}>Desfazer</button>
            </div>
          ) : (
            <div className="mt-2.5 space-y-1.5">
              {alert.acao && <BlockView block={{ kind: "actions", items: [alert.acao] }} onPdf={() => {}} onProfile={() => {}} onAction={onAction} />}
              <div className="flex flex-wrap gap-1">
                <button type="button" className={secondary} onClick={() => notice.choose(alert.id, "snooze")}>
                  <Clock className="mr-1.5 h-3.5 w-3.5" aria-hidden="true" />
                  Lembrar em {SNOOZE_DAYS} dias
                </button>
                <button type="button" className={secondary} onClick={() => notice.choose(alert.id, "dismiss")}>
                  <EyeOff className="mr-1.5 h-3.5 w-3.5" aria-hidden="true" />
                  Desconsiderar
                </button>
              </div>
            </div>
          )}
        </div>
      )}
    </section>
  );
}

function ConfirmProfile({ to, from }: { to: RiskProfile; from: RiskProfile | null }) {
  const [state, setState] = useState<"idle" | "saving" | "done" | "kept" | "error">("idle");
  const para = RISK_PROFILES[to].label.toLowerCase();

  async function confirm() {
    setState("saving");
    try {
      await saveRiskProfile(to);
      setState("done");
    } catch {
      setState("error");
    }
  }

  if (state === "done" || state === "kept") {
    return (
      <p role="status" className="flex items-start gap-2 rounded-lg bg-white/[0.04] px-3 py-2 text-xs leading-relaxed text-white/80">
        <CheckCircle2 className="mt-px h-3.5 w-3.5 shrink-0 text-emerald-400" aria-hidden="true" />
        <span>
          {state === "done"
            ? `Pronto, seu perfil agora é ${para}. O rebalanceamento e os próximos aportes já seguem a nova alocação.`
            : `Perfil ${from ? RISK_PROFILES[from].label.toLowerCase() : "atual"} mantido. Nada foi alterado.`}
        </span>
      </p>
    );
  }
  return (
    <div className="flex flex-col gap-1.5">
      <button
        type="button"
        disabled={state === "saving"}
        onClick={() => void confirm()}
        className={cn("inline-flex min-h-11 w-full items-center justify-center gap-2 rounded-lg bg-white px-4 text-sm font-semibold text-[#0D0D0D] transition-colors hover:bg-white/90 disabled:opacity-60", FOCUS)}
      >
        <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
        {state === "saving" ? "Salvando…" : `Mudar para o perfil ${para}`}
      </button>
      {from && from !== to && (
        <button
          type="button"
          disabled={state === "saving"}
          onClick={() => setState("kept")}
          className={cn("inline-flex min-h-11 w-full items-center justify-center rounded-lg border border-white/15 px-4 text-sm font-medium text-white/75 transition-colors hover:bg-white/[0.08] hover:text-white", FOCUS)}
        >
          Manter o perfil {RISK_PROFILES[from].label.toLowerCase()}
        </button>
      )}
      {state === "error" && <p role="alert" className="text-xs text-red-400">Não consegui salvar o perfil. Tente de novo.</p>}
    </div>
  );
}

function BlockView({ block, onPdf, onProfile, onAction, notice }: {
  block: Block;
  onPdf: () => void;
  onProfile: (p: RiskProfile, prev: RiskProfile | null) => void;
  onAction: (a: BotAction) => void;
  notice?: NoticeHandlers;
}) {
  switch (block.kind) {
    case "confirmProfile":
      return <ConfirmProfile to={block.to} from={block.from} />;
    case "notice":
      return notice ? <NoticeCard alert={block.alert} onAction={onAction} notice={notice} /> : null;
    case "actions":
      if (block.items.length === 0) return null;
      return (
        <div className="flex flex-col gap-1.5">
          {block.items.map((a, i) => {
            const lines = actionLines(a);
            return (
              <button
                key={i}
                type="button"
                onClick={() => onAction(a)}
                aria-label={actionLabel(a)}
                className={cn(
                  "inline-flex min-h-12 w-full items-center justify-between gap-3 rounded-lg px-3.5 py-2.5 text-left transition-colors",
                  i === 0 ? "bg-white text-[#0D0D0D] hover:bg-white/90" : "border border-white/15 bg-white/[0.06] text-white hover:bg-white/[0.12]",
                  FOCUS,
                )}
              >
                <span className="min-w-0 flex-1">
                  <span className="block text-sm font-semibold leading-snug break-words">{lines.title}</span>
                  {lines.subtitle && (
                    <span className={cn("mt-0.5 block text-xs font-medium leading-snug", i === 0 ? "text-[#0D0D0D]/65" : "text-white/55")}>
                      {lines.subtitle}
                    </span>
                  )}
                </span>
                <ArrowRight className="h-4 w-4 shrink-0" aria-hidden="true" />
              </button>
            );
          })}
        </div>
      );
    case "md":
      return <Markdown text={block.text} />;
    case "whatsapp":
      return <WhatsappPanel variant="bot" />;
    case "profile":
      return <RiskProfilePicker variant="bot" preview onChange={onProfile} />;
    case "heading":
      return <h3 className="font-display text-[17px] font-semibold leading-tight tracking-tight text-white">{block.text}</h3>;
    case "text":
      return (
        <p className={cn(block.muted ? "text-xs leading-relaxed text-white/45" : "text-sm leading-relaxed text-white/80")}>
          <Inline text={block.text} />
        </p>
      );
    case "stats": {
      const odd = block.items.length % 2 === 1;
      return (
        <dl className={cn("grid gap-px overflow-hidden rounded-xl border border-white/[0.08] bg-white/[0.08]", block.items.length > 1 && "grid-cols-2")}>
          {block.items.map((s, i) => (
            <div key={s.label} className={cn("bg-[#05050A] px-3 py-2.5", odd && i === block.items.length - 1 && block.items.length > 1 && "col-span-2")}>
              <dt className={LABEL}>{s.label}</dt>
              <dd className={cn("mt-1 font-display text-lg font-black leading-none tabular-nums tracking-tight", s.tone ? TONE_TEXT[s.tone] : "text-white")}>
                {s.value}
              </dd>
              {s.hint && <dd className="mt-1 text-[11px] text-white/40">{s.hint}</dd>}
            </div>
          ))}
        </dl>
      );
    }
    case "bars":
      return (
        <section>
          <h4 className={LABEL}>{block.title}</h4>
          <ul className="mt-2.5 space-y-2.5">
            {block.items.map((b) => {
              const off = Math.abs(b.atual - b.ideal) > 10;
              return (
                <li key={b.label}>
                  <div className="flex items-baseline justify-between gap-3 text-xs">
                    <span className="truncate text-white/75">{b.label}</span>
                    <span className="shrink-0 tabular-nums text-white/45">
                      <span className={cn("font-semibold", off ? "text-amber-400" : "text-white")}>{pct(b.atual)}</span>
                      {" "}· ideal {pct(b.ideal)}
                    </span>
                  </div>
                  <div className="relative mt-1.5 h-1.5 rounded-full bg-white/[0.08]" aria-hidden="true">
                    <div className="h-full rounded-full bg-white/85" style={{ width: `${Math.min(100, Math.max(0, b.atual))}%` }} />
                    <div className="absolute -top-[3px] h-3 w-px bg-white/60" style={{ left: `${Math.min(100, Math.max(0, b.ideal))}%` }} />
                  </div>
                </li>
              );
            })}
          </ul>
        </section>
      );
    case "list": {
      const Tag = block.ordered ? "ol" : "ul";
      return (
        <section>
          {block.title && <h4 className={cn(LABEL, "mb-1")}>{block.title}</h4>}
          <Tag className="divide-y divide-white/[0.06]">
            {block.items.map((it, i) => (
              <li key={`${it.title}-${i}`} className="flex gap-3 py-2">
                {block.ordered && (
                  <span className="w-4 shrink-0 pt-px font-display text-sm font-black tabular-nums text-white/30">{i + 1}</span>
                )}
                <div className="min-w-0 flex-1">
                  <div className="flex items-baseline justify-between gap-3">
                    <p className="truncate text-sm font-semibold text-white">{it.title}</p>
                    {it.value && <p className="shrink-0 font-display text-sm font-bold tabular-nums text-white">{it.value}</p>}
                  </div>
                  {it.meta && <p className="mt-0.5 text-[11px] text-white/45">{it.meta}</p>}
                  {it.detail && <p className="mt-0.5 text-xs leading-relaxed text-white/60">{it.detail}</p>}
                </div>
              </li>
            ))}
          </Tag>
        </section>
      );
    }
    case "alert": {
      const Icon = block.tone === "neg" ? AlertOctagon : block.tone === "warn" ? AlertTriangle : CheckCircle2;
      return (
        <p className="flex items-start gap-2 rounded-lg bg-white/[0.04] px-3 py-2 text-xs leading-relaxed text-white/80">
          <Icon className={cn("mt-px h-3.5 w-3.5 shrink-0", TONE_TEXT[block.tone])} aria-hidden="true" />
          <span>{block.text}</span>
        </p>
      );
    }
    case "pdf":
      return (
        <button
          type="button"
          onClick={onPdf}
          className={cn("inline-flex h-10 w-full items-center justify-center gap-2 rounded-md bg-white px-4 text-sm font-semibold text-[#0D0D0D] transition-colors hover:bg-white/90", FOCUS)}
        >
          <FileDown className="h-4 w-4" aria-hidden="true" />
          Baixar PDF do relatório
        </button>
      );
  }
}

function IconButton({ label, onClick, children, className }: { label: string; onClick: () => void; children: React.ReactNode; className?: string }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={label}
      title={label}
      className={cn("flex h-10 w-10 items-center justify-center rounded-full text-white/55 transition-colors hover:bg-white/[0.08] hover:text-white md:h-9 md:w-9", FOCUS, className)}
    >
      {children}
    </button>
  );
}

function FeedbackRow({ rated, onRate }: { rated?: "up" | "down"; onRate: (r: "up" | "down") => void }) {
  if (rated) {
    return (
      <p className="text-[11px] text-white/45" role="status">
        {rated === "up" ? "Obrigado! Vou manter respostas assim." : "Obrigado. Vou usar isso para responder melhor da próxima vez."}
      </p>
    );
  }
  const btn = cn("flex h-8 w-8 items-center justify-center rounded-full text-white/40 transition-colors hover:bg-white/[0.08] hover:text-white", FOCUS);
  return (
    <div className="flex items-center gap-0.5">
      <span className="mr-1 text-[11px] text-white/35">Essa resposta ajudou?</span>
      <button type="button" className={btn} onClick={() => onRate("up")} aria-label="Resposta útil" title="Resposta útil">
        <ThumbsUp className="h-3.5 w-3.5" aria-hidden="true" />
      </button>
      <button type="button" className={btn} onClick={() => onRate("down")} aria-label="Resposta não ajudou" title="Resposta não ajudou">
        <ThumbsDown className="h-3.5 w-3.5" aria-hidden="true" />
      </button>
    </div>
  );
}

/* ── Componente ─────────────────────────────────────────────────── */

export function InvestorBot({
  context,
  onGeneratePdf,
  overlay = false,
}: {
  context: BotPortfolioContext;
  onGeneratePdf: () => void;
  /** Acima de telas cheias (MUVO LIVE no celular, z-200) e abaixo das folhas de diálogo (z-300). */
  overlay?: boolean;
  /** Mantido por compatibilidade com as telas que montam o bot. */
  dataVersion?: string;
}) {
  /** Último termo do glossário explicado, para "dá um exemplo". */
  const lastTermRef = useRef<Term | null>(null);
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [statusLabel, setStatusLabel] = useState<string | null>(null);
  const [agentThreadId, setAgentThreadId] = useState<string | undefined>(undefined);
  const [messages, setMessages] = useState<Msg[]>(() => [welcome()]);
  const agentEnabled = isUnifiedAgentEnabled();
  const [revealId, setRevealId] = useState<string | null>(null);
  const [hydrated, setHydrated] = useState(false);
  const [seenAlerts, setSeenAlerts] = useState<Set<string>>(() => new Set());
  const [alertChoices, setAlertChoices] = useState<AlertChoices>({});
  const visibleAlerts = context.alerts.filter((a) => !alertStatus(alertChoices[a.id]));
  const hiddenAlertIds = context.alerts.filter((a) => alertStatus(alertChoices[a.id])).map((a) => a.id);
  const unseenAlerts = hydrated ? visibleAlerts.filter((a) => !seenAlerts.has(a.id)) : [];
  const botContext = { ...context, alerts: visibleAlerts };

  const endRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const fabRef = useRef<HTMLButtonElement>(null);
  const researchCache = useRef<MarketResearchPayload | null>(null);
  /** Última aplicação por dias, para "e em 30 dias?" reaproveitar o valor. */
  const lastDayRef = useRef<DayYield | null>(null);
  /** Pergunta de rendimento que ficou sem prazo: a próxima mensagem, só um prazo, completa essa pergunta. */
  const pendingPeriodRef = useRef<string | null>(null);
  const lastCalcQuestionRef = useRef<string | null>(null);

  useEffect(() => {
    try {
      const saved = localStorage.getItem(STORAGE_CHAT);
      if (saved) {
        const parsed: unknown = JSON.parse(saved);
        const valid = Array.isArray(parsed)
          ? (parsed as Msg[]).filter((m) =>
              m && typeof m.id === "string" &&
              ((m.role === "user" && typeof m.text === "string") || (m.role === "bot" && Array.isArray(m.blocks))))
          : [];
        if (valid.length) setMessages(valid);
      }
      const savedThread = localStorage.getItem(STORAGE_AGENT_THREAD);
      if (savedThread) setAgentThreadId(savedThread);
      setExpanded(localStorage.getItem(STORAGE_EXPANDED) === "1");
      const prefs = loadAlertPrefs();
      setSeenAlerts(prefs.seen);
      setAlertChoices(prefs.choices);
    } catch { /* conversa nova */ }
    setHydrated(true);
    const sync = () => {
      const prefs = loadAlertPrefs();
      setSeenAlerts(prefs.seen);
      setAlertChoices(prefs.choices);
    };
    window.addEventListener(ALERTS_CHANGED_EVENT, sync);
    window.addEventListener("storage", sync);
    return () => {
      window.removeEventListener(ALERTS_CHANGED_EVENT, sync);
      window.removeEventListener("storage", sync);
    };
  }, []);

  useEffect(() => {
    if (!hydrated || !agentEnabled) return;
    const savedThread = (() => {
      try { return localStorage.getItem(STORAGE_AGENT_THREAD) ?? undefined; } catch { return undefined; }
    })();
    void migrateLegacyStorageThread({
      surface: "investimentos",
      threadId: savedThread,
      migrationFlagKey: STORAGE_AGENT_MIGRATED,
    }).then((res) => {
      if (res.threadId) {
        setAgentThreadId(res.threadId);
        try { localStorage.setItem(STORAGE_AGENT_THREAD, res.threadId); } catch { /* ignore */ }
      }
    });
  }, [hydrated, agentEnabled]);

  useEffect(() => {
    if (!hydrated) return;
    try { localStorage.setItem(STORAGE_CHAT, JSON.stringify(messages.slice(-MAX_STORED))); } catch { /* cheio */ }
  }, [messages, hydrated]);

  useEffect(() => {
    if (!open) return;
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    endRef.current?.scrollIntoView({ behavior: reduce ? "auto" : "smooth", block: "end" });
  }, [messages, busy, open, expanded]);

  const close = useCallback(() => {
    setOpen(false);
    requestAnimationFrame(() => fabRef.current?.focus());
  }, []);

  useEffect(() => {
    if (!open) return;
    if (window.matchMedia("(min-width: 768px)").matches) inputRef.current?.focus();
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") close(); };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open, close]);

  async function loadResearch(): Promise<MarketResearchPayload | null> {
    if (researchCache.current) return researchCache.current;
    try {
      const res = await fetch("/api/market-research");
      if (!res.ok) return null;
      const data = (await res.json()) as MarketResearchPayload;
      if (data?.fiis || data?.rates) {
        researchCache.current = data;
        return data;
      }
    } catch { /* segue com estimativas */ }
    return null;
  }

  function errorReply(text: string, followups: Intent[] = ["visao", "rebal", "whatsapp"]): Msg {
    return { id: uid(), role: "bot", blocks: [{ kind: "alert", tone: "warn", text }], followups };
  }

  /** Números da carteira sem IA: patrimônio, renda, bolsa, Turbo, ticker. */
  function portfolioReply(question: string): Msg | null {
    const hit = matchLocalPortfolio(question, {
      grandTotal: context.grandTotal,
      totalRendaMensal: context.totalRendaMensal,
      incomeGoal: context.incomeGoal,
      holdings: context.holdings,
      sources: context.sources,
      alerts: visibleAlerts,
      bolsaResultado: context.bolsaResultado ?? null,
      hasEmergenciaCaixinha: Boolean(context.hasEmergenciaCaixinha),
    });
    if (!hit) return null;
    if (hit.kind === "intent") {
      if (hit.intent === "avisos") return alertsReply(visibleAlerts, hiddenAlertIds.length);
      if (hit.intent === "rebal") return null; // ask() chama rebalance() com await
      return replyFor(hit.intent, botContext, researchCache.current);
    }
    return {
      id: uid(),
      role: "bot",
      blocks: [{ kind: "md", text: hit.text }],
      ai: hit.text,
      q: question,
      followups: hit.followups ?? ["visao", "rebal"],
    };
  }

  /** Glossário ou conta pronta: a mesma resposta do Gênio, sem chamar a inteligência artificial. */
  function localReply(question: string, cdi: number, rates?: MarketRatesInput | null): Msg | null {
    const refusal = complianceRefusal(question);
    if (refusal) {
      return { id: uid(), role: "bot", blocks: [{ kind: "md", text: refusal }], ai: refusal, q: question, followups: ["rebal", "visao"] };
    }
    const market = marketRateReply(question, rates ?? { cdiAnual: cdi });
    if (market) {
      return { id: uid(), role: "bot", blocks: [{ kind: "md", text: market }], ai: market, q: question, followups: ["visao", "rebal"] };
    }
    const pending = pendingPeriodRef.current;
    pendingPeriodRef.current = null;
    const full = withPendingPeriod(pending, question);
    const prev = lastTermRef.current;
    lastTermRef.current = null;
    if (prev && asksExample(question)) {
      const example = termExample(prev);
      const text = example ? `**${prev.name.replace(/\s*\(.*\)$/, "")} na prática**\n\n${example}` : termMarkdown(prev);
      lastTermRef.current = prev;
      return { id: uid(), role: "bot", blocks: [{ kind: "md", text }], ai: text, q: question, followups: ["visao", "rebal"] };
    }
    const topic = chatTopic(question);
    if (topic) {
      if (topic === "simplify" && prev) {
        const example = termExample(prev);
        const text = example ? `**${prev.name.replace(/\s*\(.*\)$/, "")} na prática**\n\n${example}` : termMarkdown(prev);
        lastTermRef.current = prev;
        return { id: uid(), role: "bot", blocks: [{ kind: "md", text }], ai: text, q: question, followups: ["visao", "rebal"] };
      }
      const text = investorChatText(topic);
      return { id: uid(), role: "bot", blocks: [{ kind: "md", text }], ai: text, q: question, followups: ["visao", "rebal"] };
    }
    const byDays = dayYieldReply(full, cdi, lastDayRef.current);
    if (byDays) {
      lastDayRef.current = byDays.cmd;
      lastCalcQuestionRef.current = full;
      const text = answerMarkdown(byDays.answer);
      return { id: uid(), role: "bot", blocks: [{ kind: "md", text }], ai: text, q: question, followups: ["visao", "rebal"] };
    }
    const portfolio = portfolioReply(question);
    if (portfolio) return portfolio;
    const curated = curatedKnowledgeReply(question, { hasEmergenciaCaixinha: Boolean(context.hasEmergenciaCaixinha) });
    if (curated) {
      return { id: uid(), role: "bot", blocks: [{ kind: "md", text: curated }], ai: curated, q: question, followups: ["visao", "rebal"] };
    }
    const terms = findTerms(question);
    if (terms.length) {
      lastTermRef.current = terms[terms.length - 1];
      return glossaryReply(question, terms);
    }
    const calc = financeReply(full, cdi) ?? missingPeriodReply(full) ?? followUpAmountReply(full, cdi, lastCalcQuestionRef.current);
    if (!calc) return null;
    if (missingPeriodReply(full)) pendingPeriodRef.current = full;
    else if (financeReply(full, cdi)) lastCalcQuestionRef.current = full;
    const text = answerMarkdown(calc);
    return { id: uid(), role: "bot", blocks: [{ kind: "md", text }], ai: text, q: question, followups: ["visao", "rebal"] };
  }

  /** Pergunta geral que o Muvo já aprendeu numa pesquisa anterior do Gênio; perguntas sobre a carteira ficam com a inteligência artificial. */
  async function learnedReply(question: string): Promise<Msg | null> {
    if (!looksLikeWebQuestion(question) || /\b(?:minha|meu|meus|minhas|tenho|carteira|aportei|investi)\b/i.test(question)) return null;
    const res = await fetch("/api/genie/search", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: question, memoryOnly: true }),
    }).catch(() => null);
    const data = res?.ok ? ((await res.json().catch(() => null)) as { answer?: string } | null) : null;
    if (!data?.answer) return null;
    const text = `${data.answer}\n\nResposta que o Muvo aprendeu numa pesquisa anterior na web: pode conter erros.`;
    return { id: uid(), role: "bot", blocks: [{ kind: "md", text }], ai: text, q: question, followups: ["visao", "rebal"] };
  }

  /** Definição pronta do glossário, ligada ao que a pessoa já tem na carteira. */
  function glossaryReply(question: string, terms: Term[]): Msg {
    const text = terms.map((t) => {
      const own = holdingsFor(t, context.sources, context.holdings);
      const name = t.name.replace(/\s*\(.*\)$/, "");
      return own
        ? `${termMarkdown(t)}\n\n**Na sua carteira:** ${formatCurrency(own.total)} em ${name} (${own.count} ${own.count === 1 ? "aplicação" : "aplicações"}).`
        : termMarkdown(t);
    }).join("\n\n");
    const related = [...new Set(terms.flatMap((t) => t.related ?? []))]
      .filter((id) => !terms.some((t) => t.id === id))
      .map(termById)
      .filter((x): x is Term => !!x)
      .slice(0, 3);
    const blocks: Block[] = [{ kind: "md", text }];
    if (related.length) blocks.push({ kind: "text", muted: true, text: `Pergunte também: ${related.map(askAbout).join(" · ")}` });
    return { id: uid(), role: "bot", blocks, ai: text, q: question, followups: ["visao", "rebal"] };
  }

  async function rebalance(): Promise<Msg> {
    const res = await fetch("/api/bot/analysis", { cache: "no-store" });
    const data = await res.json().catch(() => null);
    if (!res.ok) return errorReply(data?.error ?? "Não consegui analisar a carteira agora. Tente de novo em instantes.");
    return rebalReply(data as AnalysisPayload);
  }

  async function transition(to: RiskProfile, from?: RiskProfile | null): Promise<Msg> {
    const q = new URLSearchParams({ to });
    if (from) q.set("from", from);
    const res = await fetch(`/api/risk-profile/transition?${q}`, { cache: "no-store" });
    const data = await res.json().catch(() => null);
    if (!res.ok || !data?.transition) return errorReply(data?.error ?? "Não consegui calcular o caminho agora. Tente de novo em instantes.", ["perfil", "rebal"]);
    return transitionReply(data.transition as ProfileTransition, data.profileSalvo ?? null);
  }

  /**
   * Pergunta aberta sem modelo de linguagem: atalho por palavra-chave, memória do Gênio
   * ou menu de ajuda. Não chama /api/bot/chat (custo zero).
   */
  async function askLocalOnly(userText: string): Promise<Msg> {
    const kw = keywordIntent(userText);
    if (kw === "rebal") return rebalance();
    const alvo = profileTarget(userText);
    if (kw === "transicao" && alvo) return transition(alvo);
    if (kw === "avisos") return alertsReply(visibleAlerts, hiddenAlertIds.length);
    if (kw) return replyFor(kw, botContext, await loadResearch());
    sendFeedback("sem_resposta", userText, "");
    return replyFor("help", botContext, researchCache.current);
  }

  function sendFeedback(kind: "up" | "down" | "sem_resposta", question: string, answer: string, runId?: number | null) {
    void fetch("/api/bot/feedback", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ kind, question, answer, ...(runId ? { runId } : {}) }),
    }).catch(() => {});
  }

  function rate(id: string, rated: "up" | "down") {
    const m = messages.find((x) => x.id === id);
    if (!m || m.role !== "bot" || !m.q || m.rated) return;
    setMessages((prev) => prev.map((x) => (x.id === id && x.role === "bot" ? { ...x, rated } : x)));
    sendFeedback(rated, m.q, m.ai ?? "", m.runId);
  }

  async function askViaAgent(
    userText: string,
    opts?: { confirmAction?: { approved: boolean; actionId?: string }; silentUser?: boolean },
  ) {
    if (busy) return;
    const botId = uid();
    if (!opts?.silentUser) {
      setMessages((prev) => [...prev, { id: uid(), role: "user", text: userText }]);
    }
    setBusy(true);
    setStatusLabel("Analisando sua pergunta…");
    try {
      const collectedCards: AgentCard[] = [];
      const collectedActions: AgentAction[] = [];
      let msgCreated = false;
      let resTextRef = "";
      const upsertBot = (text: string, extra?: Partial<Extract<Msg, { role: "bot" }>>) => {
        setMessages((prev) => {
          const nextMsg: Msg = {
            id: botId,
            role: "bot",
            blocks: text ? [{ kind: "md", text }] : [],
            ai: text,
            q: userText,
            followups: ["visao", "rebal"],
            ...(collectedCards.length ? { agentCards: [...collectedCards] } : {}),
            ...(collectedActions.length ? { agentActions: [...collectedActions] } : {}),
            ...extra,
          };
          if (!msgCreated) {
            msgCreated = true;
            return [...prev, nextMsg];
          }
          return prev.map((m) => (m.id === botId ? nextMsg : m));
        });
      };

      const res = await streamAgentChat({
        message: userText,
        threadId: agentThreadId,
        surface: "investimentos",
        pageContext: readBotPageContext() ?? undefined,
        confirmAction: opts?.confirmAction,
        onStatus: (st) => setStatusLabel(st.label),
        onCard: (c) => {
          collectedCards.push(c);
          upsertBot(resTextRef);
        },
        onAction: (a) => {
          collectedActions.push(a);
          upsertBot(resTextRef);
        },
        onDelta: (_chunk, acc) => {
          resTextRef = acc;
          upsertBot(acc);
        },
      });
      if (res.done?.threadId && res.done.threadId !== agentThreadId) {
        setAgentThreadId(res.done.threadId);
        try { localStorage.setItem(STORAGE_AGENT_THREAD, res.done.threadId); } catch { /* ignore */ }
      }
      setRevealId(botId);
      upsertBot(res.reply, {
        runId: res.done?.runId ?? null,
        agentCards: res.cards,
        agentActions: res.actions,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Sem conexão com o servidor. Verifique a internet e tente de novo.";
      const reply = errorReply(msg);
      setRevealId(reply.id);
      setMessages((prev) => [...prev, reply]);
    } finally {
      setStatusLabel(null);
      setBusy(false);
    }
  }

  async function ask(userText: string, intent: Intent, change?: { to: RiskProfile; from: RiskProfile | null }) {
    if (busy) return;
    if (
      agentEnabled &&
      !change &&
      intent !== "whatsapp" &&
      intent !== "perfil" &&
      intent !== "pdf" &&
      intent !== "rebal" &&
      intent !== "transicao"
    ) {
      await askViaAgent(userText);
      return;
    }
    const history = messages;
    setMessages((prev) => [...prev, { id: uid(), role: "user", text: userText }]);
    setBusy(true);
    try {
      let reply: Msg;
      const alvo = change?.to ?? (intent === "transicao" ? profileTarget(userText) : null);
      if (alvo) {
        reply = await transition(alvo, change?.from);
      } else if (intent === "rebal") {
        reply = await rebalance();
      } else if (intent === "help") {
        const localHit = matchLocalPortfolio(userText, {
          grandTotal: context.grandTotal,
          totalRendaMensal: context.totalRendaMensal,
          incomeGoal: context.incomeGoal,
          holdings: context.holdings,
          sources: context.sources,
          alerts: visibleAlerts,
          bolsaResultado: context.bolsaResultado ?? null,
          hasEmergenciaCaixinha: Boolean(context.hasEmergenciaCaixinha),
        });
        if (localHit?.kind === "intent" && localHit.intent === "rebal") {
          reply = await rebalance();
        } else {
          const research = await loadResearch();
          const cdi = research?.rates?.cdiAnual ?? FALLBACK_CDI;
          const local = localReply(userText, cdi, research?.rates ?? null);
          if (local) await new Promise((r) => setTimeout(r, THINK_MS));
          reply = local ?? (await learnedReply(userText)) ?? (await askLocalOnly(userText));
        }
      } else if (intent === "aporte_prazo") {
        reply = aporteDeadlineReply(userText, botContext);
      } else {
        const needsMarket = intent === "fiis" || intent === "visao" || intent === "meta" || intent === "explica_meta";
        const [research] = await Promise.all([
          needsMarket ? loadResearch() : Promise.resolve(researchCache.current),
          new Promise((r) => setTimeout(r, THINK_MS)),
        ]);
        reply = intent === "avisos" ? alertsReply(visibleAlerts, hiddenAlertIds.length) : replyFor(intent, botContext, research);
      }
      setRevealId(reply.id);
      setMessages((prev) => [...prev, reply]);
    } catch {
      const reply = errorReply("Sem conexão com o servidor. Verifique a internet e tente de novo.");
      setRevealId(reply.id);
      setMessages((prev) => [...prev, reply]);
    } finally {
      setBusy(false);
    }
  }

  // O botão "Explique" da tela de metas abre o bot e manda a pergunta, sem a pessoa digitar.
  const askRef = useRef<((text: string, intent: Intent) => Promise<void>) | null>(null);
  useEffect(() => {
    askRef.current = ask;
  });
  useEffect(() => {
    const onExplain = () => {
      setOpen(true);
      void askRef.current?.(EXPLAIN_GOAL_QUESTION, "explica_meta");
    };
    window.addEventListener(EXPLAIN_GOAL_EVENT, onExplain);
    return () => window.removeEventListener(EXPLAIN_GOAL_EVENT, onExplain);
  }, []);

  function handleSend() {
    const text = input.trim();
    if (!text) return;
    setInput("");
    void ask(text, detectIntent(text));
  }

  function resetChat() {
    if (agentEnabled && agentThreadId) {
      void deleteAgentThreadRemote(agentThreadId);
      setAgentThreadId(undefined);
      try { localStorage.removeItem(STORAGE_AGENT_THREAD); } catch { /* ignore */ }
    }
    setMessages([welcome()]);
    setRevealId(null);
    setInput("");
    inputRef.current?.focus();
  }

  /** Ao abrir com avisos novos, o bot já começa por eles. */
  function openPanel() {
    setOpen(true);
    if (unseenAlerts.length === 0) return;
    const reply = alertsReply(unseenAlerts);
    setRevealId(reply.id);
    setMessages((prev) => [...prev, reply]);
    const next = new Set([...seenAlerts, ...unseenAlerts.map((a) => a.id)]);
    setSeenAlerts(next);
    saveSeenAlerts(next);
  }

  /** Adiar tira o aviso de "visto" para ele voltar com selo quando o prazo acabar. */
  function chooseAlert(id: string, choice: "snooze" | "dismiss" | "undo") {
    const nextChoices = { ...alertChoices };
    const nextSeen = new Set(seenAlerts);
    if (choice === "undo") {
      delete nextChoices[id];
      nextSeen.add(id);
    } else {
      nextChoices[id] = choice === "snooze" ? snoozeChoice() : { kind: "dismiss" };
      if (choice === "snooze") nextSeen.delete(id);
    }
    setAlertChoices(nextChoices);
    setSeenAlerts(nextSeen);
    saveAlertChoices(nextChoices);
    saveSeenAlerts(nextSeen);
  }

  const noticeHandlers: NoticeHandlers = { status: (id) => alertStatus(alertChoices[id]), choose: chooseAlert };

  /** Fecha o painel para a folha de investir/vender ficar livre na tela. */
  function runAction(a: BotAction) {
    if (a.kind === "perfil") {
      void ask(`Quero ver o caminho para o perfil ${RISK_PROFILES[a.to].label.toLowerCase()}`, "transicao", { to: a.to, from: null });
      return;
    }
    setOpen(false);
    router.push(actionHref(a), { scroll: false });
  }

  function toggleExpanded() {
    setExpanded((v) => {
      try { localStorage.setItem(STORAGE_EXPANDED, v ? "0" : "1"); } catch { /* ignore */ }
      return !v;
    });
  }

  const lastBot = [...messages].reverse().find((m) => m.role === "bot");

  return (
    <>
      <button
        ref={fabRef}
        type="button"
        onClick={() => (open ? close() : openPanel())}
        className={cn(
          "fixed flex h-14 w-14 items-center justify-center rounded-full border border-border shadow-2xl transition-[transform,background-color] duration-150 ease-out touch-manipulation",
          overlay ? "z-[210]" : "z-[120]",
          "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background",
          "right-[max(1.25rem,var(--safe-right))]",
          "bottom-[calc(var(--bottom-nav-offset)+0.75rem)] md:bottom-5",
          open
            ? "bg-muted text-foreground hover:bg-muted/70"
            : "bg-background hover:scale-105 active:scale-95 motion-reduce:hover:scale-100",
          open && expanded && "md:hidden",
        )}
        aria-label={open
          ? "Fechar assistente Muvo"
          : unseenAlerts.length
            ? `Abrir assistente Muvo, ${unseenAlerts.length} ${unseenAlerts.length === 1 ? "aviso novo" : "avisos novos"}`
            : "Abrir assistente Muvo"}
        aria-expanded={open}
        aria-controls="muvo-bot-panel"
      >
        {open ? <X className="h-6 w-6" /> : <BotAvatar className="h-full w-full" />}
        {!open && unseenAlerts.length > 0 && (
          <span
            aria-hidden="true"
            className="absolute -top-1 -right-1 flex h-5 min-w-5 items-center justify-center rounded-full bg-cyan-400 px-1 text-[11px] font-bold tabular-nums text-[#05050A] ring-2 ring-background"
          >
            {unseenAlerts.length}
          </span>
        )}
      </button>

      {open && (
        <section
          id="muvo-bot-panel"
          aria-label="Assistente Muvo"
          className={cn(
            overlay ? "z-[210]" : "z-[120]",
            "muvo-panel fixed flex flex-col overflow-hidden border border-white/[0.08] bg-[#05050A] text-white shadow-2xl selection:bg-white selection:text-[#0D0D0D]",
            "w-[min(100vw-1.5rem,400px)] rounded-2xl",
            "h-[min(70dvh,560px)] max-h-[calc(100dvh_-_var(--bottom-nav-offset)_-_7rem)]",
            "left-1/2 -translate-x-1/2 bottom-[calc(var(--bottom-nav-offset)+5rem)]",
            "md:left-auto md:translate-x-0 md:right-[max(1.25rem,var(--safe-right))] md:bottom-[5.5rem]",
            expanded && "md:inset-y-0 md:right-0 md:bottom-0 md:h-[100dvh] md:max-h-none md:w-[440px] md:rounded-none md:border-y-0 md:border-r-0 lg:w-[480px]",
          )}
        >
          <header className="flex shrink-0 items-center gap-3 border-b border-white/[0.08] py-2.5 pl-4 pr-2">
            <BotAvatar className="h-9 w-9 ring-1 ring-white/15" />
            <div className="min-w-0 flex-1">
              <h2 className="font-display text-lg font-medium leading-none tracking-tight">Muvo</h2>
              <p className="mt-1 truncate text-[11px] text-white/45" aria-live="polite">
                {busy ? (statusLabel ?? "Analisando sua carteira…") : "Carteira · rebalanceamento · WhatsApp"}
              </p>
            </div>
            <IconButton label="Nova conversa" onClick={resetChat}>
              <RotateCcw className="h-4 w-4" aria-hidden="true" />
            </IconButton>
            <IconButton label={expanded ? "Recolher painel" : "Expandir painel"} onClick={toggleExpanded} className="hidden md:flex">
              {expanded ? <Minimize2 className="h-4 w-4" aria-hidden="true" /> : <Maximize2 className="h-4 w-4" aria-hidden="true" />}
            </IconButton>
            <IconButton label="Fechar" onClick={close}>
              <X className="h-4 w-4" aria-hidden="true" />
            </IconButton>
          </header>

          <div className="flex-1 overflow-y-auto overflow-x-hidden scrollbar-thin-dark px-4 py-4" role="log" aria-live="polite" aria-relevant="additions">
            <div className={cn("space-y-5", expanded && "md:mx-auto md:max-w-[26rem]")}>
              {messages.map((m) =>
                m.role === "user" ? (
                  <div key={m.id} className="flex justify-end">
                    <p className="max-w-[85%] rounded-2xl rounded-br-md bg-white px-3.5 py-2 text-sm font-medium text-[#0D0D0D]">{m.text}</p>
                  </div>
                ) : (
                  <article key={m.id} className="flex gap-2.5">
                    <BotAvatar className="mt-0.5 h-6 w-6" />
                    <div className="min-w-0 flex-1 space-y-3">
                      {m.blocks.map((b, i) => (
                        <div
                          key={i}
                          className={cn(m.id === revealId && "muvo-reveal")}
                          style={m.id === revealId ? { animationDelay: `${i * 90}ms` } : undefined}
                        >
                          <BlockView
                            block={b}
                            onPdf={onGeneratePdf}
                            onProfile={(p, prev) => void ask(`Quero mudar para o perfil ${RISK_PROFILES[p].label.toLowerCase()}`, "transicao", { to: p, from: prev })}
                            onAction={runAction}
                            notice={noticeHandlers}
                          />
                        </div>
                      ))}
                      {m.agentCards && m.agentCards.length > 0 && (
                        <div className="space-y-2">
                          {m.agentCards.map((card) => (
                            <section key={card.id} className="rounded-xl border border-white/[0.10] bg-white/[0.04] p-3">
                              <p className="text-xs font-semibold text-white">{card.title}</p>
                              {card.value && <p className="mt-1 text-lg font-semibold tabular-nums text-white">{card.value}</p>}
                              {card.lines && card.lines.length > 0 && (
                                <dl className="mt-2 space-y-1 text-xs">
                                  {card.lines.map((line, li) => (
                                    <div key={li} className="flex items-center justify-between gap-2">
                                      <dt className="text-white/50">{line.label}</dt>
                                      <dd className="font-medium text-white/85">{line.value}</dd>
                                    </div>
                                  ))}
                                </dl>
                              )}
                              {card.note && <p className="mt-2 text-[11px] text-white/45">{card.note}</p>}
                            </section>
                          ))}
                        </div>
                      )}
                      {m.agentActions && m.agentActions.length > 0 && (
                        <div className="flex flex-wrap gap-1.5">
                          {m.agentActions.map((act, ai) => (
                            <button
                              key={ai}
                              type="button"
                              disabled={busy}
                              onClick={() => {
                                if (act.kind === "navigate" && act.href) {
                                  setOpen(false);
                                  router.push(act.href, { scroll: false });
                                } else if (act.kind === "confirm") {
                                  const approved = Boolean(act.payload?.approved);
                                  const actionId = typeof act.payload?.actionId === "string" ? act.payload.actionId : undefined;
                                  void askViaAgent(approved ? "Confirmar" : "Cancelar", {
                                    confirmAction: { approved, actionId },
                                    silentUser: true,
                                  });
                                } else {
                                  const msg = typeof act.payload?.message === "string" ? act.payload.message : act.label;
                                  void ask(msg, detectIntent(msg));
                                }
                              }}
                              className={cn(
                                "inline-flex min-h-8 items-center gap-1.5 rounded-full px-3 text-xs font-medium transition-colors",
                                act.kind === "confirm" && act.payload?.approved
                                  ? "bg-white text-[#0D0D0D] hover:bg-white/90"
                                  : "border border-white/15 bg-white/[0.06] text-white/80 hover:bg-white/[0.12] hover:text-white",
                                FOCUS,
                              )}
                            >
                              {act.label}
                              {act.kind === "navigate" && <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />}
                            </button>
                          ))}
                        </div>
                      )}
                      {m.ai && m.q && <FeedbackRow rated={m.rated} onRate={(r) => rate(m.id, r)} />}
                      {m === lastBot && !busy && m.followups && m.followups.length > 0 && (
                        <div
                          className={cn("flex flex-wrap gap-1.5 pt-1", m.id === revealId && "muvo-reveal")}
                          style={m.id === revealId ? { animationDelay: `${m.blocks.length * 90}ms` } : undefined}
                        >
                          {m.followups.map((f) => {
                            if (f === "help") return null;
                            const it = INTENTS[f];
                            if (!it) return null;
                            const Icon = it.icon;
                            return (
                              <button
                                key={f}
                                type="button"
                                onClick={() => void ask(it.ask, f)}
                                className={cn("inline-flex min-h-8 items-center gap-1.5 rounded-full border border-white/15 bg-white/[0.06] px-3 text-xs font-medium text-white/75 transition-colors hover:bg-white/[0.12] hover:text-white", FOCUS)}
                              >
                                <Icon className="h-3.5 w-3.5" aria-hidden="true" />
                                {it.label}
                              </button>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  </article>
                ),
              )}

              {busy && (
                <div className="flex items-center gap-2.5 muvo-reveal">
                  <BotAvatar className="h-6 w-6" />
                  <span className="flex items-center gap-1" aria-hidden="true">
                    {[0, 150, 300].map((d) => (
                      <span key={d} className="muvo-dot h-1.5 w-1.5 rounded-full bg-white" style={{ animationDelay: `${d}ms` }} />
                    ))}
                  </span>
                  <span className="sr-only">Muvo está analisando</span>
                </div>
              )}
              <div ref={endRef} />
            </div>
          </div>

          <form
            className="shrink-0 border-t border-white/[0.08] p-3"
            onSubmit={(e) => { e.preventDefault(); handleSend(); }}
          >
            <div className={cn("flex items-center gap-2 rounded-xl border border-white/10 bg-white/[0.04] py-1 pl-3.5 pr-1 transition-colors focus-within:border-white/30", expanded && "md:mx-auto md:max-w-[26rem]")}>
              <label htmlFor="muvo-bot-input" className="sr-only">Mensagem para o Muvo</label>
              <input
                id="muvo-bot-input"
                ref={inputRef}
                value={input}
                onChange={(e) => setInput(e.target.value)}
                placeholder="Pergunte sobre sua carteira"
                autoComplete="off"
                enterKeyHint="send"
                className="min-h-10 flex-1 bg-transparent text-sm text-white caret-white placeholder:text-white/35 focus:outline-none"
              />
              <button
                type="submit"
                disabled={busy || !input.trim()}
                aria-label="Enviar"
                className={cn("flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-white text-[#0D0D0D] transition-colors hover:bg-white/90 disabled:bg-white/[0.08] disabled:text-white/35 touch-manipulation md:h-9 md:w-9", FOCUS)}
              >
                <ArrowUp className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>
          </form>
        </section>
      )}
    </>
  );
}
