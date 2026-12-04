"use client";

import { useState, useEffect, useCallback, useMemo, useRef } from "react";
import { motion, useReducedMotion } from "motion/react";
import Image from "next/image";
import { toast } from "sonner";
import { useUser } from "@/context/user-context";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { MoneyInput } from "@/components/ui/money-input";
import { Label } from "@/components/ui/label";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Pencil, FolderPlus, TrendingUp, TrendingDown,
  ChevronLeft, ChevronRight, Copy, FileDown, Loader2,
} from "lucide-react";
import { format, addMonths, subMonths, startOfMonth, parseISO } from "date-fns";
import { ptBR } from "date-fns/locale";
import type { PlanReportGroup } from "@/lib/report/plan-share";
import { USERS } from "@/lib/user";
import { PageShell, PageBody } from "@/components/mobile";
import { PAGE_CONTENT } from "@/components/mobile/page-shell";
import { cn } from "@/lib/utils";
import { HelpTip } from "@/components/ui/help-tip";
import { IncomeDialog, type PlanIncome } from "@/components/planejamento/income-dialog";
import { EditActualDialog, ItemActionsDialog } from "@/components/planejamento/item-dialogs";
import { GroupSection, type ExpenseGroup, type ExpenseItem } from "@/components/planejamento/group-section";
import { PlanGenie } from "@/components/planejamento/plan-genie";
import { GroupShareDialog } from "@/components/planejamento/group-share-dialog";

// ─── Constants ────────────────────────────────────────────────────────────────

const GROUP_COLORS = [
  "#3b82f6", "#ec4899", "#10b981", "#f59e0b",
  "#8b5cf6", "#ef4444", "#06b6d4", "#84cc16",
];
const DEFAULT_GROUPS = [
  { name: "COMPRAS",    color: "#3b82f6" },
  { name: "ALIMENTAÇÃO",color: "#ec4899" },
  { name: "VEÍCULO",   color: "#10b981" },
  { name: "CASA",       color: "#f59e0b" },
];

function fmt(v: number) {
  return v.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
}

function toItem(r: Record<string, unknown>): ExpenseItem {
  return { ...r, planned: Number(r.planned), actual: Number(r.actual) } as ExpenseItem;
}

const COLLAPSED_KEY = "muvo_plan_collapsed";

// ─── Page ─────────────────────────────────────────────────────────────────────

export default function PlanejamentoPage() {
  const { userId } = useUser();
  if (!userId) return null;
  return <PlanejamentoContent userId={userId} />;
}

/** Mês no formato AAAA-MM, o mesmo que a API aceita. Fica aqui para não puxar o banco para o navegador. */
const MONTH_RE = /^\d{4}-\d{2}$/;

function PlanejamentoContent({ userId }: { userId: string }) {
  const prefersReduced = useReducedMotion();
  const currentUser = USERS.find(u => u.id === userId);
  const [currentMonth, setCurrentMonth] = useState(() => format(startOfMonth(new Date()), "yyyy-MM"));
  const [groups, setGroups] = useState<ExpenseGroup[]>([]);
  const [items, setItems] = useState<ExpenseItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());

  useEffect(() => {
    try {
      const saved = localStorage.getItem(COLLAPSED_KEY);
      if (saved) setCollapsed(new Set(JSON.parse(saved) as string[]));
    } catch { /* todos abertos */ }
  }, []);

  function toggleGroup(id: string) {
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      try { localStorage.setItem(COLLAPSED_KEY, JSON.stringify([...next])); } catch { /* ignore */ }
      return next;
    });
  }

  // Group form
  const [groupOpen, setGroupOpen] = useState(false);
  const [editingGroup, setEditingGroup] = useState<ExpenseGroup | null>(null);
  const [groupName, setGroupName] = useState("");
  const [groupColor, setGroupColor] = useState(GROUP_COLORS[0]);

  // Item form
  const [itemOpen, setItemOpen] = useState(false);
  const [itemSaving, setItemSaving] = useState(false);
  const [editingItem, setEditingItem] = useState<ExpenseItem | null>(null);
  const [itemForm, setItemForm] = useState({
    groupId: "", name: "", type: "fixo" as "fixo" | "variavel", planned: "", actual: "",
  });

  // Copy dialog
  const [copyOpen, setCopyOpen] = useState(false);

  // Confirm delete dialog
  const [confirmDialog, setConfirmDialog] = useState<{
    type: "group" | "item";
    id: string;
    name: string;
    warning?: string;
  } | null>(null);

  // Renda: receitas detalhadas; o total é a renda do mês
  const [incomes, setIncomes] = useState<PlanIncome[]>([]);
  const [salaryOpen, setSalaryOpen] = useState(false);
  const salary = incomes.reduce((s, i) => s + i.amount, 0);

  // ── Data loading ───────────────────────────────────────────────────────────

  const seedingGroups = useRef(false);

  const loadGroups = useCallback(async () => {
    try {
      const res = await fetch(`/api/plan-groups?user=${userId}`);
      const data = await res.json();
      if (!Array.isArray(data)) {
        setGroups([]);
        return;
      }
      if (data.length === 0) {
        // Evita seed paralelo (Strict Mode / remount) que duplicava os grupos padrão.
        if (seedingGroups.current) return;
        seedingGroups.current = true;
        try {
          const created = await Promise.all(
            DEFAULT_GROUPS.map((g) =>
              fetch("/api/plan-groups", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ user_id: userId, name: g.name, color: g.color }),
              }).then((r) => r.json())
            )
          );
          setGroups(created.filter((g): g is ExpenseGroup => Boolean(g?.id)));
        } finally {
          seedingGroups.current = false;
        }
      } else {
        setGroups(data);
      }
      setLoadError(null);
    } catch (err) {
      console.error("Erro ao carregar grupos de planejamento:", err);
      setLoadError("Não foi possível carregar seu planejamento. Verifique sua conexão.");
    }
  }, [userId]);

  const loadItems = useCallback(async (month: string) => {
    try {
      const [itemsRes, incomeRes] = await Promise.all([
        fetch(`/api/plan-items?user=${userId}&month=${month}`),
        fetch(`/api/plan-income?month=${month}`),
      ]);
      const data: Record<string, unknown>[] = await itemsRes.json();
      const incomeData = await incomeRes.json();
      if (!itemsRes.ok) throw new Error((data as { error?: string })?.error || "Falha ao carregar itens");
      if (!incomeRes.ok) throw new Error(incomeData?.error);
      setItems(Array.isArray(data) ? data.map(toItem) : []);
      setIncomes(Array.isArray(incomeData.incomes) ? incomeData.incomes : []);
      setLoadError(null);
    } catch (err) {
      console.error("Erro ao carregar itens de planejamento:", err);
      setLoadError("Não foi possível carregar seu planejamento. Verifique sua conexão.");
    }
  }, [userId]);

  useEffect(() => {
    setLoading(true);
    loadGroups().finally(() => setLoading(false));
  }, [loadGroups]);

  // O mês vem da URL (?mes=AAAA-MM), assim um recarregamento mantém o mês escolhido.
  // Só depois de lê-lo é que os itens são buscados, para não carregar o mês atual à toa.
  const [monthReady, setMonthReady] = useState(false);
  useEffect(() => {
    const saved = new URLSearchParams(window.location.search).get("mes");
    if (saved && MONTH_RE.test(saved)) setCurrentMonth(saved);
    setMonthReady(true);
  }, []);

  useEffect(() => {
    if (!monthReady) return;
    loadItems(currentMonth);
  }, [currentMonth, loadItems, monthReady]);

  useEffect(() => {
    if (!monthReady) return;
    const url = new URL(window.location.href);
    url.searchParams.set("mes", currentMonth);
    window.history.replaceState(window.history.state, "", url.toString());
  }, [currentMonth, monthReady]);

  // ── Month navigation ───────────────────────────────────────────────────────

  const prevMonth = format(subMonths(parseISO(currentMonth + "-01"), 1), "yyyy-MM");
  const monthLabel = format(parseISO(currentMonth + "-01"), "MMMM yyyy", { locale: ptBR });
  const prevMonthLabel = format(parseISO(prevMonth + "-01"), "MMMM yyyy", { locale: ptBR });

  function goToPrev() { setCurrentMonth((m) => format(subMonths(parseISO(m + "-01"), 1), "yyyy-MM")); }
  function goToNext() { setCurrentMonth((m) => format(addMonths(parseISO(m + "-01"), 1), "yyyy-MM")); }

  // ── Copy from previous month ───────────────────────────────────────────────

  async function copyFromPrevious() {
    try {
      const res = await fetch(`/api/plan-items?user=${userId}&month=${prevMonth}`);
      const data: Record<string, unknown>[] = await res.json();
      const prev = Array.isArray(data) ? data.filter((item) => !item.installment_id) : [];
      if (prev.length === 0) {
        toast.error("Nenhum item encontrado no mês anterior.");
        setCopyOpen(false);
        return;
      }
      await Promise.all(
        prev.map((item) =>
          fetch("/api/plan-items", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              user_id: userId,
              group_id: item.group_id,
              month: currentMonth,
              name: item.name,
              type: item.type,
              planned: item.planned,
              actual: 0,
            }),
          })
        )
      );
      await loadItems(currentMonth);
      toast.success(`${prev.length} itens copiados do mês anterior`);
    } catch {
      toast.error("Erro ao copiar. Tente novamente.");
    }
    setCopyOpen(false);
  }

  // ── Group actions ──────────────────────────────────────────────────────────

  function openNewGroup() {
    setEditingGroup(null);
    setGroupName("");
    setGroupColor(GROUP_COLORS[groups.length % GROUP_COLORS.length]);
    setGroupOpen(true);
  }

  function openEditGroup(g: ExpenseGroup) {
    setEditingGroup(g);
    setGroupName(g.name);
    setGroupColor(g.color);
    setGroupOpen(true);
  }

  async function submitGroup() {
    if (!groupName.trim()) return;
    try {
      if (editingGroup) {
        await fetch(`/api/plan-groups/${editingGroup.id}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ name: groupName.trim(), color: groupColor }),
        });
      } else {
        await fetch("/api/plan-groups", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ user_id: userId, name: groupName.trim(), color: groupColor }),
        });
      }
      await loadGroups();
      toast.success(editingGroup ? "Grupo atualizado" : "Grupo criado");
    } catch {
      toast.error("Erro ao salvar grupo. Tente novamente.");
    }
    setGroupOpen(false);
  }

  function openDeleteGroup(g: ExpenseGroup) {
    const count = items.filter((i) => i.group_id === g.id).length;
    setConfirmDialog({
      type: "group",
      id: g.id,
      name: g.name,
      warning: count > 0 ? `Isso também excluirá ${count} ${count === 1 ? "item" : "itens"}.` : undefined,
    });
  }

  const isDone = (g: ExpenseGroup) => !!g.done_months?.includes(currentMonth);
  const doneCount = groups.filter(isDone).length;
  const orderedGroups = [...groups.filter((g) => !isDone(g)), ...groups.filter(isDone)];

  /** O custo de um item é o maior entre planejado e gasto; falta pagar o que não está pago nem em grupo feito. */
  const itemCost = (i: ExpenseItem) => Math.max(i.planned, i.actual);
  const doneIds = new Set(groups.filter(isDone).map((g) => g.id));
  const pendingItems = items.filter((i) => !i.paid && !doneIds.has(i.group_id) && itemCost(i) > 0);
  const pendingTotal = pendingItems.reduce((s, i) => s + itemCost(i), 0);
  const pendingGroups = new Set(pendingItems.map((i) => i.group_id));
  const monthTotal = items.filter((i) => groups.some((g) => g.id === i.group_id)).reduce((s, i) => s + itemCost(i), 0);

  async function toggleDone(g: ExpenseGroup) {
    const done = !isDone(g);
    const month = currentMonth;
    const setMonths = (months: string[]) =>
      setGroups((prev) => prev.map((x) => (x.id === g.id ? { ...x, done_months: months } : x)));
    const before = g.done_months ?? [];
    const itemsBefore = items;
    setMonths(done ? [...before.filter((m) => m !== month), month] : before.filter((m) => m !== month));
    setItems((prev) => prev.map((i) => (i.group_id === g.id ? { ...i, paid: done } : i)));
    if (done && !collapsed.has(g.id)) toggleGroup(g.id);
    try {
      const res = await fetch(`/api/plan-groups/${g.id}/done`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ month, done }),
      });
      if (!res.ok) throw new Error();
      toast.success(done ? `${g.name} marcado como feito em ${monthLabel}` : `${g.name} voltou a ficar pendente`);
    } catch {
      setMonths(before);
      setItems(itemsBefore);
      toast.error("Não foi possível salvar. Tente novamente.");
    }
  }

  async function togglePaid(item: ExpenseItem) {
    const paid = !item.paid;
    const setPaid = (value: boolean) =>
      setItems((prev) => prev.map((i) => (i.id === item.id ? { ...i, paid: value } : i)));
    setPaid(paid);
    try {
      const res = await fetch(`/api/plan-items/${item.id}/paid`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ paid }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error();
      const group = groups.find((g) => g.id === item.group_id);
      if (!group) return;
      const wasDone = isDone(group);
      const nowDone = (data.done_months as string[]).includes(currentMonth);
      setGroups((prev) => prev.map((g) => (g.id === group.id ? { ...g, done_months: data.done_months } : g)));
      if (nowDone && !wasDone) {
        if (!collapsed.has(group.id)) toggleGroup(group.id);
        toast.success(`Tudo pago em ${group.name}: grupo marcado como feito`);
      }
    } catch {
      setPaid(!paid);
      toast.error("Não foi possível salvar. Tente novamente.");
    }
  }

  async function confirmDeleteGroup(id: string) {
    try {
      await fetch(`/api/plan-groups/${id}`, { method: "DELETE" });
      await loadGroups();
      setItems((prev) => prev.filter((i) => i.group_id !== id));
      toast.success("Grupo excluído");
    } catch {
      toast.error("Erro ao excluir. Tente novamente.");
    }
    setConfirmDialog(null);
  }

  // ── Item actions ───────────────────────────────────────────────────────────

  function openNewItem(groupId: string) {
    setEditingItem(null);
    setItemForm({ groupId, name: "", type: "fixo", planned: "", actual: "" });
    setItemOpen(true);
  }

  function openEditItem(item: ExpenseItem) {
    setEditingItem(item);
    setItemForm({
      groupId: item.group_id,
      name: item.name,
      type: item.type,
      planned: item.planned ? String(item.planned) : "",
      actual: item.actual ? String(item.actual) : "",
    });
    setItemOpen(true);
  }

  async function submitItem() {
    if (!itemForm.name.trim() || !itemForm.groupId || itemSaving) return;
    const body = {
      user_id: userId,
      group_id: itemForm.groupId,
      month: currentMonth,
      name: itemForm.name.trim(),
      type: itemForm.type,
      planned: parseFloat(itemForm.planned) || 0,
      actual: parseFloat(itemForm.actual) || 0,
    };
    setItemSaving(true);
    try {
      // A rota devolve a linha salva: a lista é atualizada com ela, sem recarregar tudo.
      const res = await fetch(editingItem ? `/api/plan-items/${editingItem.id}` : "/api/plan-items", {
        method: editingItem ? "PATCH" : "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      if (!res.ok) throw new Error();
      const saved = (await res.json()) as ExpenseItem;
      if (editingItem) setItems((prev) => prev.map((i) => (i.id === editingItem.id ? { ...i, ...saved } : i)));
      else setItems((prev) => [...prev, saved]);
      toast.success(editingItem ? "Item atualizado" : "Item adicionado");
      setItemOpen(false);
    } catch {
      // Diálogo continua aberto para a pessoa tentar de novo, sem perder o que digitou.
      toast.error("Erro ao salvar item. Tente novamente.");
    } finally {
      setItemSaving(false);
    }
  }

  function openDeleteItem(item: ExpenseItem) {
    setConfirmDialog({ type: "item", id: item.id, name: item.name });
  }

  async function confirmDeleteItem(id: string) {
    try {
      await fetch(`/api/plan-items/${id}`, { method: "DELETE" });
      setItems((prev) => prev.filter((i) => i.id !== id));
      toast.success("Item excluído");
    } catch {
      toast.error("Erro ao excluir. Tente novamente.");
    }
    setConfirmDialog(null);
  }

  async function updateActual(item: ExpenseItem, actual: number) {
    const previous = item.actual;
    const setActual = (value: number) =>
      setItems((prev) => prev.map((i) => (i.id === item.id ? { ...i, actual: value } : i)));
    setActual(actual);
    try {
      const res = await fetch(`/api/plan-items/${item.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          group_id: item.group_id, name: item.name,
          type: item.type, planned: item.planned, actual,
        }),
      });
      if (!res.ok) throw new Error();
    } catch {
      setActual(previous);
      toast.error("Erro ao salvar. Tente novamente.");
    }
  }

  const [actualItem, setActualItem] = useState<ExpenseItem | null>(null);
  const [actionsItem, setActionsItem] = useState<ExpenseItem | null>(null);

  // ── Totals ─────────────────────────────────────────────────────────────────

  const totalFixoPlanned = items.filter(i => i.type === "fixo").reduce((s, i) => s + i.planned, 0);
  const totalFixoActual  = items.filter(i => i.type === "fixo").reduce((s, i) => s + i.actual, 0);
  const totalVarPlanned  = items.filter(i => i.type === "variavel").reduce((s, i) => s + i.planned, 0);
  const totalVarActual   = items.filter(i => i.type === "variavel").reduce((s, i) => s + i.actual, 0);
  const totalPlanned = totalFixoPlanned + totalVarPlanned;
  const totalActual  = totalFixoActual  + totalVarActual;
  const sobra        = salary - totalActual;

  // ── Relatórios ─────────────────────────────────────────────────────────────

  const [shareGroupId, setShareGroupId] = useState<string | null>(null);
  const [pdfBusy, setPdfBusy] = useState(false);

  const reportGroups = useMemo<PlanReportGroup[]>(
    () => groups.map((g) => ({
      name: g.name,
      color: g.color,
      items: items
        .filter((i) => i.group_id === g.id)
        .map((i) => ({ name: i.name, type: i.type, planned: i.planned, actual: i.actual })),
    })),
    [groups, items],
  );
  const shareGroup = useMemo(() => {
    const index = groups.findIndex((g) => g.id === shareGroupId);
    return index >= 0 ? reportGroups[index] : null;
  }, [groups, reportGroups, shareGroupId]);

  // ── Render ─────────────────────────────────────────────────────────────────

  if (loadError) {
    return (
      <div className="flex flex-col items-center justify-center h-full gap-3 px-6 text-center">
        <p className="text-destructive font-medium">{loadError}</p>
        <button
          type="button"
          onClick={() => { loadGroups(); loadItems(currentMonth); }}
          className="rounded-xl bg-primary px-4 py-2 text-sm font-semibold text-white hover:bg-primary/90"
        >
          Tentar de novo
        </button>
      </div>
    );
  }

  async function exportPdf() {
    if (pdfBusy) return;
    setPdfBusy(true);
    try {
      const userName = currentUser?.name ?? userId;
      const [{ renderPlanPdf, planPdfFilename }, logo] = await Promise.all([
        import("@/lib/report/plan-pdf"),
        fetch("/brand/muvo-lockup-light.png").then((r) => {
          if (!r.ok) throw new Error("logo");
          return r.arrayBuffer();
        }),
      ]);
      const bytes = await renderPlanPdf({
        groups: reportGroups,
        monthLabel,
        userName,
        incomes: incomes.map((i) => ({ description: i.description, amount: i.amount })),
        logo: new Uint8Array(logo),
      });
      const url = URL.createObjectURL(new Blob([bytes as BlobPart], { type: "application/pdf" }));
      const a = document.createElement("a");
      a.href = url;
      a.download = planPdfFilename(userName, monthLabel);
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
      toast.success("Relatório de planejamento gerado.");
    } catch (err) {
      console.error("Erro ao gerar PDF do planejamento:", err);
      toast.error("Não foi possível gerar o PDF. Tente novamente.");
    } finally {
      setPdfBusy(false);
    }
  }
  const allCollapsed = groups.length > 0 && groups.every(g => collapsed.has(g.id));

  function setAllCollapsed(value: boolean) {
    const next = value ? new Set(groups.map(g => g.id)) : new Set<string>();
    setCollapsed(next);
    try { localStorage.setItem(COLLAPSED_KEY, JSON.stringify([...next])); } catch { /* ignore */ }
  }

  const rendaUsadaPct = salary > 0 ? Math.min(100, Math.round((totalActual / salary) * 100)) : 0;
  const progressTone =
    salary <= 0
      ? "bg-muted-foreground/40"
      : totalActual > salary
        ? "bg-destructive"
        : rendaUsadaPct >= 85
          ? "bg-amber-400"
          : "bg-foreground";

  const monthNav = (
    <div className="flex items-center rounded-2xl border bg-card">
      <button
        type="button"
        onClick={goToPrev}
        aria-label="Mês anterior"
        className="flex h-12 w-12 shrink-0 items-center justify-center rounded-l-2xl text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
      >
        <ChevronLeft className="h-5 w-5" />
      </button>
      <span className="min-w-0 flex-1 text-center text-[15px] font-bold capitalize tracking-tight">
        {monthLabel}
      </span>
      <button
        type="button"
        onClick={goToNext}
        aria-label="Próximo mês"
        className="flex h-12 w-12 shrink-0 items-center justify-center rounded-r-2xl text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
      >
        <ChevronRight className="h-5 w-5" />
      </button>
    </div>
  );

  const groupsList = (desktop: boolean) => (
    loading ? (
      <p role="status" className="py-16 text-center text-sm text-muted-foreground">
        Carregando planejamento…
      </p>
    ) : groups.length === 0 ? (
      <motion.div
        className="flex flex-col items-center justify-center py-20 gap-2"
        initial={{ opacity: 0, scale: prefersReduced ? 1 : 0.92 }}
        animate={{ opacity: 1, scale: 1 }}
        transition={{ duration: 0.45, ease: [0.16, 1, 0.3, 1] }}
      >
        <Image src="/logo-dark.png" alt="" width={64} height={64} className="h-16 w-16 object-contain opacity-30 dark:hidden" />
        <Image src="/logo-white.png" alt="" width={64} height={64} className="h-16 w-16 object-contain opacity-30 hidden dark:block" />
        <p className="font-semibold text-foreground/70">Nenhum grupo criado</p>
        <p className="text-sm text-muted-foreground/50">Clique em &quot;Novo grupo&quot; para começar</p>
      </motion.div>
    ) : (
      <div className={cn("space-y-3", desktop ? "pb-10" : "pt-4 pb-24 sm:pt-6")}>
        <div className="flex items-end justify-between gap-2">
          <div className="min-w-0 space-y-1">
            <p className="text-[10px] font-black uppercase tracking-[0.18em] text-foreground/55">
              {groups.length} {groups.length === 1 ? "grupo" : "grupos"}
              {doneCount > 0 && (
                <span className="text-emerald-600 dark:text-emerald-400">
                  {" · "}{doneCount === groups.length ? "todos feitos" : `${doneCount} ${doneCount === 1 ? "feito" : "feitos"}`}
                </span>
              )}
            </p>
            {monthTotal > 0 && (
              <p className="text-sm" aria-live="polite">
                {pendingTotal > 0 ? (
                  <>
                    <span className="text-muted-foreground">Falta pagar </span>
                    <span className="font-display font-black tabular-nums">{fmt(pendingTotal)}</span>
                    <span className="text-muted-foreground">
                      {" "}em {pendingGroups.size} {pendingGroups.size === 1 ? "grupo" : "grupos"}
                    </span>
                  </>
                ) : (
                  <span className="font-semibold text-emerald-600 dark:text-emerald-400">Tudo pago neste mês</span>
                )}
              </p>
            )}
          </div>
          <button
            type="button"
            onClick={() => setAllCollapsed(!allCollapsed)}
            className="min-h-9 rounded-lg px-2.5 text-[11px] font-medium text-muted-foreground hover:bg-muted hover:text-foreground transition-colors"
          >
            {allCollapsed ? "Expandir todos" : "Recolher todos"}
          </button>
        </div>
        {monthTotal > 0 && (
          <div className="h-1 overflow-hidden rounded-full bg-border/60" aria-hidden="true">
            <div
              className="h-full rounded-full bg-emerald-500 transition-[width] duration-500"
              style={{ width: `${((monthTotal - pendingTotal) / monthTotal) * 100}%` }}
            />
          </div>
        )}
        <div
          className={cn(
            desktop
              ? "grid grid-cols-1 gap-4 xl:grid-cols-2 xl:items-start"
              : "mx-auto flex max-w-2xl flex-col gap-3",
          )}
        >
          {orderedGroups.map((group) => (
            <motion.div
              key={group.id}
              layout={prefersReduced ? false : "position"}
              transition={{ duration: 0.35, ease: [0.16, 1, 0.3, 1] }}
            >
              <GroupSection
                group={group}
                items={items.filter((i) => i.group_id === group.id)}
                collapsed={collapsed.has(group.id)}
                done={isDone(group)}
                onToggle={() => toggleGroup(group.id)}
                onToggleDone={() => toggleDone(group)}
                onTogglePaid={togglePaid}
                onAddItem={() => openNewItem(group.id)}
                onShare={() => setShareGroupId(group.id)}
                onEditGroup={() => openEditGroup(group)}
                onDeleteGroup={() => openDeleteGroup(group)}
                onEditItem={openEditItem}
                onDeleteItem={openDeleteItem}
                onActual={updateActual}
                onEditActual={setActualItem}
                onItemActions={setActionsItem}
              />
            </motion.div>
          ))}
          <button
            type="button"
            onClick={openNewGroup}
            className={cn(
              "flex min-h-14 items-center justify-center gap-2 rounded-2xl border border-dashed text-xs font-medium text-muted-foreground transition-colors hover:border-foreground/30 hover:bg-muted/20 hover:text-foreground",
              desktop && "xl:col-span-2",
            )}
          >
            <FolderPlus className="h-4 w-4" />
            Novo grupo
          </button>
        </div>
      </div>
    )
  );

  return (
    <PageShell>
      <PageBody width="full" className="pt-0 space-y-0 md:flex-1 md:min-h-0 md:flex md:flex-col md:overflow-hidden">
        {/* ── MOBILE / PWA: coluna do app (intacta) ───────────────────────────── */}
        <div className="md:hidden">
          <div className="sticky top-0 z-20 border-b border-border/70 bg-background">
            <div className={cn(PAGE_CONTENT, "space-y-2 py-2")}>
              <div className="flex items-center">
                <button
                  type="button"
                  onClick={goToPrev}
                  aria-label="Mês anterior"
                  className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring touch-manipulation"
                >
                  <ChevronLeft className="h-5 w-5" aria-hidden="true" />
                </button>
                <span className="min-w-0 flex-1 text-center text-[15px] font-bold capitalize tracking-tight" aria-live="polite">
                  {monthLabel}
                </span>
                <button
                  type="button"
                  onClick={goToNext}
                  aria-label="Próximo mês"
                  className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring touch-manipulation"
                >
                  <ChevronRight className="h-5 w-5" aria-hidden="true" />
                </button>
              </div>

              <div className="grid grid-cols-3 gap-2">
                <button
                  type="button"
                  onClick={() => setSalaryOpen(true)}
                  aria-label={incomes.length === 0 ? "Informar renda do mês" : "Ver receitas do mês"}
                  className="min-w-0 rounded-xl border bg-card px-2.5 py-1.5 text-left transition-colors hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring touch-manipulation"
                >
                  <span className="flex items-center gap-1 text-[10px] font-bold uppercase tracking-[0.14em] text-muted-foreground">
                    Renda
                    <Pencil className="h-2.5 w-2.5" aria-hidden="true" />
                  </span>
                  <span className={cn("block whitespace-nowrap font-display text-[13px] font-black tabular-nums leading-tight min-[380px]:text-sm", salary > 0 ? "text-foreground" : "text-muted-foreground/50")}>
                    {salary > 0 ? fmt(salary) : "Informar"}
                  </span>
                </button>
                <div className="min-w-0 rounded-xl border bg-card px-2.5 py-1.5">
                  <span className="block text-[10px] font-bold uppercase tracking-[0.14em] text-muted-foreground">Gastos</span>
                  <span className="block whitespace-nowrap font-display text-[13px] font-black tabular-nums leading-tight min-[380px]:text-sm">
                    {fmt(totalActual)}
                  </span>
                </div>
                <div className="min-w-0 rounded-xl border bg-card px-2.5 py-1.5">
                  <span className="block text-[10px] font-bold uppercase tracking-[0.14em] text-muted-foreground">Sobra</span>
                  <span
                    className={cn(
                      "block whitespace-nowrap font-display text-[13px] font-black tabular-nums leading-tight min-[380px]:text-sm",
                      salary <= 0
                        ? "text-muted-foreground/50"
                        : sobra >= 0
                          ? "text-emerald-500 dark:text-emerald-400"
                          : "text-destructive",
                    )}
                  >
                    {salary > 0 ? fmt(sobra) : "—"}
                  </span>
                </div>
              </div>

              <div
                className="h-1 overflow-hidden rounded-full bg-muted"
                role="progressbar"
                aria-label="Renda usada"
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={rendaUsadaPct}
              >
                <div
                  className={cn("h-full rounded-full transition-all duration-500", progressTone)}
                  style={{ width: `${salary > 0 ? Math.min(100, (totalActual / salary) * 100) : 0}%` }}
                />
              </div>
            </div>
          </div>

          <div className={cn(PAGE_CONTENT, "space-y-3 pt-3")}>
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
              <Button onClick={openNewGroup} className="min-h-11">
                <FolderPlus className="h-4 w-4" />
                Novo grupo
              </Button>
              <Button variant="outline" className="min-h-11" onClick={() => setCopyOpen(true)}>
                <Copy className="h-4 w-4" />
                Repetir mês
              </Button>
              <Button
                variant="ghost"
                className="min-h-11 col-span-2 sm:col-span-1"
                onClick={exportPdf}
                disabled={items.length === 0 || pdfBusy}
              >
                {pdfBusy ? <Loader2 className="h-4 w-4 animate-spin" /> : <FileDown className="h-4 w-4" />}
                Gerar PDF
              </Button>
            </div>

            <div className="grid grid-cols-2 rounded-xl border bg-card py-2.5 text-xs">
              <div className="space-y-0.5 px-3">
                <p className="flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-[0.14em] text-blue-500">
                  Fixos
                  <HelpTip label="fixos">
                    Soma do que você já gastou (valor real) nos itens fixos. O &quot;de R$&quot; é o planejado.
                  </HelpTip>
                </p>
                <p className="font-display text-sm font-black tabular-nums">{fmt(totalFixoActual)}</p>
                <p className="text-[11px] text-muted-foreground tabular-nums">de {fmt(totalFixoPlanned)}</p>
              </div>
              <div className="space-y-0.5 border-l border-border px-3">
                <p className="flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-[0.14em] text-orange-400">
                  Variáveis
                  <HelpTip label="variáveis">
                    Soma do que você já gastou (valor real) nos itens variáveis. O &quot;de R$&quot; é o planejado.
                  </HelpTip>
                </p>
                <p className="font-display text-sm font-black tabular-nums">{fmt(totalVarActual)}</p>
                <p className="text-[11px] text-muted-foreground tabular-nums">de {fmt(totalVarPlanned)}</p>
              </div>
            </div>
          </div>

          <div className={cn(PAGE_CONTENT)}>{groupsList(false)}</div>
        </div>

        {/* ── DESKTOP: resumo à esquerda + grupos wide ────────────────────────── */}
        <div className="hidden md:flex md:flex-1 md:min-h-0 md:flex-col md:overflow-hidden">
          <header className="flex shrink-0 items-end justify-between gap-6 border-b border-border px-8 py-5">
            <div className="min-w-0 space-y-1">
              <h1 className="font-display text-[1.75rem] font-semibold tracking-tight text-foreground">
                Plano
              </h1>
              <p className="text-sm text-muted-foreground">
                Organize o mês sem perder o que importa.
              </p>
            </div>
            <div className="w-full max-w-xs shrink-0">{monthNav}</div>
          </header>

          <div className="grid min-h-0 flex-1 grid-cols-1 gap-0 lg:grid-cols-[minmax(280px,340px)_minmax(0,1fr)]">
            <aside className="space-y-5 overflow-y-auto border-b border-border px-8 py-6 lg:border-b-0 lg:border-r lg:pr-7">
              <section className="space-y-5" aria-labelledby="resumo-desktop">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0 space-y-0.5">
                    <h2 id="resumo-desktop" className="text-base font-bold tracking-tight text-foreground">
                      Resumo do mês
                    </h2>
                    <p className="text-[11px] text-muted-foreground">
                      {incomes.length === 0
                        ? "Renda ainda não informada"
                        : `${incomes.length} ${incomes.length === 1 ? "receita" : "receitas"} cadastradas`}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => setSalaryOpen(true)}
                    className="inline-flex min-h-9 shrink-0 items-center gap-1.5 rounded-md border px-3 text-[12px] font-bold text-foreground/80 transition-colors hover:bg-muted hover:text-foreground"
                  >
                    <Pencil className="h-3.5 w-3.5 text-muted-foreground" />
                    {incomes.length === 0 ? "Informar renda" : "Ver receitas"}
                  </button>
                </div>

                <div className="space-y-4">
                  <div className="space-y-1">
                    <p className="text-[10px] font-bold uppercase tracking-[0.16em] text-muted-foreground">Renda</p>
                    <p className={cn(
                      "font-display text-3xl font-black tabular-nums leading-none",
                      salary > 0 ? "text-foreground" : "text-muted-foreground/50",
                    )}>
                      {salary > 0 ? fmt(salary) : "—"}
                    </p>
                  </div>
                  <div className="space-y-1">
                    <p className="text-[10px] font-bold uppercase tracking-[0.16em] text-muted-foreground">Sobra</p>
                    <p className={cn(
                      "font-display text-3xl font-black tabular-nums leading-none",
                      salary <= 0
                        ? "text-muted-foreground/50"
                        : sobra >= 0
                          ? "text-emerald-500 dark:text-emerald-400"
                          : "text-destructive",
                    )}>
                      {salary > 0 ? fmt(sobra) : "—"}
                    </p>
                  </div>
                </div>

                <div className="space-y-2">
                  <div className="h-[7px] overflow-hidden rounded-full bg-muted">
                    <div
                      className={cn("h-full rounded-full transition-all duration-500", progressTone)}
                      style={{ width: `${salary > 0 ? Math.min(100, (totalActual / salary) * 100) : 0}%` }}
                    />
                  </div>
                  <div className="flex justify-between gap-3 text-[11px]">
                    <span className="text-muted-foreground">
                      {salary > 0 ? `${rendaUsadaPct}% da renda usada` : "Informe a renda para acompanhar o mês"}
                    </span>
                    <span className="shrink-0 font-semibold tabular-nums text-foreground">{fmt(totalActual)} gastos</span>
                  </div>
                </div>

                <dl className="space-y-3 border-t border-border pt-4">
                  <div className="flex items-baseline justify-between gap-3">
                    <dt className="flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-[0.16em] text-blue-500">
                      Fixos
                      <HelpTip label="fixos">
                        Soma do que você já gastou (valor real) nos itens fixos. O &quot;de R$&quot; é o planejado.
                      </HelpTip>
                    </dt>
                    <dd className="text-right">
                      <span className="font-display text-base font-black tabular-nums">{fmt(totalFixoActual)}</span>
                      <span className="mt-0.5 block text-[11px] text-muted-foreground tabular-nums">de {fmt(totalFixoPlanned)}</span>
                    </dd>
                  </div>
                  <div className="flex items-baseline justify-between gap-3">
                    <dt className="flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-[0.16em] text-orange-400">
                      Variáveis
                      <HelpTip label="variáveis">
                        Soma do que você já gastou (valor real) nos itens variáveis. O &quot;de R$&quot; é o planejado.
                      </HelpTip>
                    </dt>
                    <dd className="text-right">
                      <span className="font-display text-base font-black tabular-nums">{fmt(totalVarActual)}</span>
                      <span className="mt-0.5 block text-[11px] text-muted-foreground tabular-nums">de {fmt(totalVarPlanned)}</span>
                    </dd>
                  </div>
                </dl>
              </section>

              <div className="flex flex-col gap-2">
                <Button onClick={openNewGroup} className="min-h-10 w-full justify-start">
                  <FolderPlus className="h-4 w-4" />
                  Novo grupo
                </Button>
                <Button variant="outline" className="min-h-10 w-full justify-start" onClick={() => setCopyOpen(true)}>
                  <Copy className="h-4 w-4" />
                  Repetir mês
                </Button>
                <Button
                  variant="ghost"
                  className="min-h-10 w-full justify-start"
                  onClick={exportPdf}
                  disabled={items.length === 0 || pdfBusy}
                >
                  {pdfBusy ? <Loader2 className="h-4 w-4 animate-spin" /> : <FileDown className="h-4 w-4" />}
                  Gerar PDF
                </Button>
              </div>
            </aside>

            <main className="min-h-0 overflow-y-auto px-8 py-6">
              {groupsList(true)}
            </main>
          </div>
        </div>
      </PageBody>

      <GroupShareDialog
        group={shareGroup}
        monthLabel={monthLabel}
        onOpenChange={(open) => { if (!open) setShareGroupId(null); }}
      />

      <EditActualDialog item={actualItem} onClose={() => setActualItem(null)} onSave={updateActual} />
      <ItemActionsDialog
        item={actionsItem}
        onClose={() => setActionsItem(null)}
        onEdit={(item) => { setActionsItem(null); openEditItem(item); }}
        onEditActual={(item) => { setActionsItem(null); setActualItem(item); }}
        onDelete={(item) => { setActionsItem(null); openDeleteItem(item); }}
      />

      {/* ── Dialog: Renda do mês ─────────────────────────────────────────────── */}
      <IncomeDialog
        open={salaryOpen}
        onOpenChange={setSalaryOpen}
        month={currentMonth}
        monthLabel={monthLabel}
        prevMonth={prevMonth}
        prevMonthLabel={prevMonthLabel}
        incomes={incomes}
        onChange={setIncomes}
      />

      <PlanGenie
        userId={userId}
        month={currentMonth}
        monthLabel={monthLabel}
        salary={salary}
        groups={groups}
        items={items}
        incomes={incomes}
        colors={GROUP_COLORS}
        reloadGroups={loadGroups}
        reloadItems={() => loadItems(currentMonth)}
        onIncomes={setIncomes}
      />

      {/* ── Dialog: Copiar mês anterior ─────────────────────────────────────── */}
      <Dialog open={copyOpen} onOpenChange={setCopyOpen}>
        <DialogContent className="max-w-sm">
          <DialogHeader><DialogTitle>Copiar do mês anterior</DialogTitle></DialogHeader>
          <p className="text-sm text-muted-foreground">
            Copia todos os itens de <strong className="capitalize">{prevMonthLabel}</strong> para{" "}
            <strong className="capitalize">{monthLabel}</strong>, zerando os valores reais.
          </p>
          <div className="flex gap-2 pt-2">
            <Button variant="outline" className="flex-1" onClick={() => setCopyOpen(false)}>Cancelar</Button>
            <Button className="flex-1" onClick={copyFromPrevious}>Copiar</Button>
          </div>
        </DialogContent>
      </Dialog>

      {/* ── Dialog: Grupo ───────────────────────────────────────────────────── */}
      <Dialog open={groupOpen} onOpenChange={setGroupOpen}>
        <DialogContent className="max-w-sm">
          <DialogHeader><DialogTitle>{editingGroup ? "Editar grupo" : "Novo grupo"}</DialogTitle></DialogHeader>
          <div className="space-y-4">
            <div className="space-y-1.5">
              <Label htmlFor="group-name-input">Nome do grupo</Label>
              <Input id="group-name-input" placeholder="Ex: CASA, VEÍCULO, LAZER"
                value={groupName}
                onChange={(e) => setGroupName(e.target.value.toUpperCase())}
                onKeyDown={(e) => e.key === "Enter" && submitGroup()}
                autoFocus />
            </div>
            <div className="space-y-1.5">
              <Label>Cor</Label>
              <div className="flex gap-2 flex-wrap">
                {GROUP_COLORS.map((c) => (
                  <button key={c} onClick={() => setGroupColor(c)}
                    aria-label={`Selecionar cor ${c}`}
                    aria-pressed={groupColor === c}
                    className={`h-9 w-9 rounded-full transition-all ${groupColor === c ? "ring-2 ring-offset-2 ring-foreground scale-110" : "hover:scale-105"}`}
                    style={{ backgroundColor: c }} />
                ))}
              </div>
            </div>
            <div className="flex gap-2 pt-1">
              <Button variant="outline" className="flex-1" onClick={() => setGroupOpen(false)}>Cancelar</Button>
              <Button className="flex-1" onClick={submitGroup}>{editingGroup ? "Salvar" : "Criar grupo"}</Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      {/* ── Dialog: Item ────────────────────────────────────────────────────── */}
      <Dialog open={itemOpen} onOpenChange={setItemOpen}>
        <DialogContent className="max-w-sm">
          <DialogHeader><DialogTitle>{editingItem ? "Editar item" : "Novo item"}</DialogTitle></DialogHeader>
          <div className="space-y-4">
            <div className="space-y-1.5">
              <Label htmlFor="item-group-select">Grupo</Label>
              <Select value={itemForm.groupId} onValueChange={(v) => setItemForm({ ...itemForm, groupId: v })}>
                <SelectTrigger id="item-group-select"><SelectValue placeholder="Selecione um grupo" /></SelectTrigger>
                <SelectContent>
                  {groups.map((g) => (
                    <SelectItem key={g.id} value={g.id}>
                      <div className="flex items-center gap-2">
                        <span className="h-2 w-2 rounded-full inline-block" style={{ backgroundColor: g.color }} />
                        {g.name}
                      </div>
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="item-name-input">Descrição</Label>
              <Input id="item-name-input" placeholder="Ex: Aluguel, Supermercado, Combustível"
                value={itemForm.name}
                autoFocus
                onChange={(e) => setItemForm({ ...itemForm, name: e.target.value })} />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="item-type-select" className="flex items-center gap-1.5">
                Tipo
                <HelpTip label="tipo do gasto">
                  <strong>Fixo</strong> é o que se repete com o mesmo valor todo mês, como aluguel, internet e assinaturas.{" "}
                  <strong>Variável</strong> muda de um mês para outro, como mercado, combustível e lazer. A separação mostra onde dá para economizar.
                </HelpTip>
              </Label>
              <Select value={itemForm.type} onValueChange={(v) => setItemForm({ ...itemForm, type: v as "fixo" | "variavel" })}>
                <SelectTrigger id="item-type-select"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="fixo">
                    <div className="flex items-center gap-2">
                      <TrendingDown className="h-3.5 w-3.5 text-blue-500" />
                      Fixo — mesmo valor todo mês
                    </div>
                  </SelectItem>
                  <SelectItem value="variavel">
                    <div className="flex items-center gap-2">
                      <TrendingUp className="h-3.5 w-3.5 text-orange-400" />
                      Variável — valor muda todo mês
                    </div>
                  </SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <Label htmlFor="item-planned-input" className="flex items-center gap-1.5">
                  Valor planejado (R$)
                  <HelpTip label="valor planejado">
                    Quanto você <strong>pretende</strong> gastar com este item no mês: é o seu orçamento. Serve de meta: a barra do grupo mostra quanto do planejado você já usou e fica vermelha se passar.
                  </HelpTip>
                </Label>
                <MoneyInput id="item-planned-input" value={Number(itemForm.planned) || 0}
                  onValueChange={(v) => setItemForm((f) => ({ ...f, planned: v ? String(v) : "" }))} />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="item-actual-input" className="flex items-center gap-1.5">
                  Valor real (R$)
                  <HelpTip label="valor real">
                    Quanto você <strong>de fato gastou</strong>. É o valor usado no &quot;Gasto&quot; e na &quot;Sobra&quot; do mês. Você pode preencher depois, direto na lista, conforme as contas chegam.
                  </HelpTip>
                </Label>
                <MoneyInput id="item-actual-input" value={Number(itemForm.actual) || 0}
                  onValueChange={(v) => setItemForm((f) => ({ ...f, actual: v ? String(v) : "" }))} />
              </div>
            </div>
            <div className="flex gap-2 pt-1">
              <Button variant="outline" className="flex-1" onClick={() => setItemOpen(false)}>Cancelar</Button>
              <Button className="flex-1" onClick={submitItem} disabled={itemSaving} aria-busy={itemSaving}>
                {itemSaving ? (
                  <><Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" />{editingItem ? "Salvando…" : "Adicionando…"}</>
                ) : editingItem ? "Salvar" : "Adicionar"}
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      {/* ── Dialog: Confirmar exclusão ──────────────────────────────────────── */}
      <Dialog open={!!confirmDialog} onOpenChange={(open) => !open && setConfirmDialog(null)}>
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle>{confirmDialog?.type === "group" ? "Excluir grupo" : "Excluir item"}</DialogTitle>
          </DialogHeader>
          <p className="text-sm text-muted-foreground">
            {confirmDialog?.type === "group"
              ? <>Excluir <strong>&quot;{confirmDialog.name}&quot;</strong>?{confirmDialog.warning && <> <span className="text-destructive/80">{confirmDialog.warning}</span></>}</>
              : <>Excluir <strong>&quot;{confirmDialog?.name}&quot;</strong>? Esta ação não pode ser desfeita.</>
            }
          </p>
          <div className="flex gap-2 pt-2">
            <Button variant="outline" className="flex-1" onClick={() => setConfirmDialog(null)}>Cancelar</Button>
            <Button variant="destructive" className="flex-1" onClick={() => {
              if (!confirmDialog) return;
              confirmDialog.type === "group" ? confirmDeleteGroup(confirmDialog.id) : confirmDeleteItem(confirmDialog.id);
            }}>Excluir</Button>
          </div>
        </DialogContent>
      </Dialog>
    </PageShell>
  );
}
