"use client";

import Link from "next/link";
import { ChevronDown, Circle, CircleCheck, Layers, MoreVertical, Pencil, Plus, Share2, Trash2 } from "lucide-react";
import { useEffect, useState } from "react";
import { MoneyInput } from "@/components/ui/money-input";
import { cn } from "@/lib/utils";

export interface ExpenseGroup { id: string; user_id: string; name: string; color: string; done_months?: string[]; }export interface ExpenseItem {
  id: string; group_id: string; user_id: string; month: string;
  name: string; type: "fixo" | "variavel"; planned: number; actual: number;
  installment_id?: string | null;
  paid?: boolean;
}

function fmt(v: number) {
  return v.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
}

function ActualField({ item, onCommit }: { item: ExpenseItem; onCommit: (item: ExpenseItem, value: number) => void }) {
  const [draft, setDraft] = useState(item.actual);
  useEffect(() => setDraft(item.actual), [item.actual]);
  return (
    <MoneyInput
      aria-label={`Valor real de ${item.name}`}
      className="h-9 w-full border-border/40 bg-muted/30 text-right text-sm focus:bg-background"
      value={draft}
      onValueChange={setDraft}
      onBlur={() => { if (draft !== item.actual) onCommit(item, draft); }}
      onKeyDown={(e) => { if (e.key === "Enter") e.currentTarget.blur(); }}
    />
  );
}

const ICON_BTN = "flex h-10 w-10 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring touch-manipulation md:h-9 md:w-9";

/** Colunas da lista de itens: marcar, nome, gasto real, editar, excluir. Cabeçalho e linhas usam a mesma grade. */
const ITEM_GRID = "grid grid-cols-[2.5rem_minmax(0,1fr)_6rem_2.5rem_2.5rem] items-center gap-x-1 md:grid-cols-[2.25rem_minmax(0,1fr)_6.5rem_2.25rem_2.25rem]";

export function GroupSection({
  group, items, collapsed, done, onToggle, onToggleDone, onTogglePaid, onAddItem, onShare, onEditGroup, onDeleteGroup, onEditItem, onDeleteItem, onActual, onEditActual, onItemActions,
}: {
  group: ExpenseGroup;
  items: ExpenseItem[];
  collapsed: boolean;
  done: boolean;
  onToggle: () => void;
  onToggleDone: () => void;
  onTogglePaid: (item: ExpenseItem) => void;
  onAddItem: () => void;
  onShare: () => void;
  onEditGroup: () => void;
  onDeleteGroup: () => void;
  onEditItem: (item: ExpenseItem) => void;
  onDeleteItem: (item: ExpenseItem) => void;
  onActual: (item: ExpenseItem, value: number) => void;
  onEditActual: (item: ExpenseItem) => void;
  onItemActions: (item: ExpenseItem) => void;
}) {
  const planned = items.reduce((s, i) => s + i.planned, 0);
  const actual = items.reduce((s, i) => s + i.actual, 0);
  const over = planned > 0 && actual > planned;
  const under = planned > 0 && actual > 0 && actual < planned;
  const pct = planned > 0 ? Math.min(100, (actual / planned) * 100) : 0;
  const bodyId = `grupo-${group.id}`;
  const paidCount = items.filter((i) => i.paid).length;
  const remaining = items.reduce((s, i) => (i.paid ? s : s + Math.max(Number(i.planned) || 0, Number(i.actual) || 0)), 0);

  return (
    <section aria-label={group.name} className="overflow-hidden rounded-xl border bg-card">
      <div className="flex items-center gap-1 py-2.5 pl-1 pr-2.5 md:hidden">
        <button
          type="button"
          onClick={onToggle}
          aria-expanded={!collapsed}
          aria-controls={bodyId}
          className="flex min-w-0 flex-1 items-center rounded-lg py-1 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring touch-manipulation"
        >
          <span className="flex h-10 w-10 shrink-0 items-center justify-center">
            <ChevronDown
              className={cn("h-[18px] w-[18px] text-muted-foreground transition-transform duration-200", !collapsed && "rotate-180")}
              aria-hidden="true"
            />
          </span>
          <span className="min-w-0 flex-1">
            <span className="flex items-center gap-2">
              <span className="h-2 w-2 shrink-0 rounded-full" style={{ backgroundColor: group.color }} aria-hidden="true" />
              <span className={cn("truncate text-[13px] font-black uppercase tracking-[0.14em]", done && "text-muted-foreground")}>
                {group.name}
              </span>
            </span>
            <span className="mt-1 block truncate text-xs tabular-nums text-muted-foreground">
              {planned > 0 ? `planejado ${fmt(planned)} · ` : ""}{items.length} {items.length === 1 ? "item" : "itens"}
            </span>
          </span>
          <span className="shrink-0 pl-1.5 pr-1 text-right">
            <span className="block whitespace-nowrap text-base font-black tabular-nums">{fmt(actual)}</span>
            <span className={cn("block text-[13px]", done ? "text-emerald-600 dark:text-emerald-400" : "text-muted-foreground")}>
              {done ? "concluído" : "gasto"}
            </span>
          </span>
        </button>
        <button
          type="button"
          onClick={onAddItem}
          aria-label={`Adicionar item em ${group.name}`}
          className="inline-flex min-h-10 shrink-0 items-center gap-1 rounded-[10px] border px-2.5 text-[13px] font-semibold text-foreground transition-colors hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring touch-manipulation"
        >
          <Plus className="h-4 w-4" aria-hidden="true" />
          Item
        </button>
      </div>

      {!collapsed && (
        <div className="flex items-center gap-0.5 pb-1 pl-3 pr-1 md:hidden">
          <button
            type="button"
            onClick={onToggleDone}
            aria-pressed={done}
            aria-label={done ? `${group.name} está feito neste mês. Desmarcar` : `Marcar ${group.name} como feito neste mês`}
            className={cn(
              "min-h-10 rounded-lg px-1 text-[11px] font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring touch-manipulation",
              done ? "text-emerald-600 dark:text-emerald-400" : "text-muted-foreground hover:text-foreground",
            )}
          >
            {done ? "Feito" : "Marcar como feito"}
          </button>
          <span className="flex-1" />
          <button
            type="button"
            className="flex h-10 w-10 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring touch-manipulation"
            onClick={onShare}
            aria-label={`Compartilhar ${group.name} no WhatsApp`}
          >
            <Share2 className="h-4 w-4" aria-hidden="true" />
          </button>
          <button
            type="button"
            className="min-h-10 rounded-lg px-2 text-[11px] font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring touch-manipulation"
            onClick={onEditGroup}
          >
            Editar grupo
          </button>
          <button
            type="button"
            className="min-h-10 rounded-lg px-2 text-[11px] font-medium text-muted-foreground transition-colors hover:bg-destructive/10 hover:text-destructive focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring touch-manipulation"
            onClick={onDeleteGroup}
            aria-label={`Excluir grupo ${group.name}`}
          >
            Excluir
          </button>
        </div>
      )}

      <div className="hidden items-start gap-1 py-2 pl-3 pr-2 md:flex">
        <button
          type="button"
          onClick={onToggle}
          aria-expanded={!collapsed}
          aria-controls={bodyId}
          className="flex min-w-0 flex-1 items-start gap-2.5 rounded-lg px-1 py-1.5 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <ChevronDown
            className={`mt-0.5 h-4 w-4 shrink-0 text-muted-foreground transition-transform duration-200 ${collapsed ? "-rotate-90" : ""}`}
            aria-hidden="true"
          />
          <span className="min-w-0 flex-1">
            <span className="flex items-center gap-2">
              {done ? (
                <CircleCheck className="h-3 w-3 shrink-0 text-emerald-500" aria-hidden="true" />
              ) : (
                <span className="h-2 w-2 shrink-0 rounded-full" style={{ backgroundColor: group.color }} aria-hidden="true" />
              )}
              <h2 id={`${bodyId}-titulo`} className={cn("truncate text-[11px] font-black uppercase tracking-[0.18em]", done && "text-muted-foreground")}>
                {group.name}
              </h2>
            </span>
            <span className="mt-1.5 flex flex-wrap items-baseline gap-x-1.5">
              <span className={cn("font-display text-xl font-black leading-none tabular-nums", done ? "text-muted-foreground" : over && "text-destructive")}>
                {fmt(actual)}
              </span>
              {(over || under) && (
                <span
                  className={cn(
                    "self-center rounded-full px-1.5 py-0.5 text-[10px] font-semibold leading-none tabular-nums",
                    over ? "bg-destructive/10 text-destructive" : "bg-emerald-500/10 text-emerald-600 dark:text-emerald-400",
                  )}
                >
                  {fmt(Math.abs(planned - actual))} {over ? "acima" : "abaixo"}
                </span>
              )}
              <span className="text-[11px] tabular-nums text-muted-foreground">
                gasto{planned > 0 ? ` de ${fmt(planned)} planejado` : ""} · {items.length} {items.length === 1 ? "item" : "itens"}
                {!done && paidCount > 0 && (
                  <span className="text-emerald-600 dark:text-emerald-400">
                    {" · "}{paidCount} {paidCount === 1 ? "pago" : "pagos"}
                  </span>
                )}
                {!done && paidCount > 0 && remaining > 0 && (
                  <span className="font-medium text-foreground/80">{" · "}falta {fmt(remaining)}</span>
                )}
              </span>
            </span>
          </span>
        </button>
        <button
          type="button"
          onClick={onAddItem}
          aria-label={`Adicionar item em ${group.name}`}
          className="inline-flex min-h-10 shrink-0 items-center gap-1 rounded-[10px] border px-2.5 text-xs font-semibold text-foreground transition-colors hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring touch-manipulation md:h-9 md:w-9 md:justify-center md:border-0 md:px-0 md:text-muted-foreground md:hover:text-foreground"
        >
          <Plus className="h-4 w-4 md:h-3.5 md:w-3.5" aria-hidden="true" />
          <span className="md:sr-only">Item</span>
        </button>
        <div className="hidden md:flex">
          <button type="button" className={ICON_BTN} onClick={onShare} aria-label={`Compartilhar ${group.name} no WhatsApp`} title="Compartilhar">
            <Share2 className="h-3.5 w-3.5" />
          </button>
          <button type="button" className={ICON_BTN} onClick={onEditGroup} aria-label={`Editar grupo ${group.name}`} title="Editar grupo">
            <Pencil className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            className={`${ICON_BTN} hover:bg-destructive/10 hover:text-destructive`}
            onClick={onDeleteGroup}
            aria-label={`Excluir grupo ${group.name}`}
            title="Excluir grupo"
          >
            <Trash2 className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      <div className="hidden items-center gap-3 pb-3 pl-4 pr-3 md:flex">
        {planned > 0 ? (
          <div
            className={cn("h-1 flex-1 overflow-hidden rounded-full transition-opacity duration-300", done && "opacity-35")}
            aria-hidden="true"
            style={{ backgroundColor: `${group.color}26` }}
          >
            <div
              className="h-full rounded-full transition-[width] duration-500"
              style={{ width: `${pct}%`, backgroundColor: over && !done ? "hsl(var(--destructive))" : group.color }}
            />
          </div>
        ) : (
          <span className="flex-1" />
        )}
        <button
          type="button"
          onClick={onToggleDone}
          aria-pressed={done}
          aria-label={done ? `${group.name} está feito neste mês. Desmarcar` : `Marcar ${group.name} como feito neste mês`}
          className={cn(
            "inline-flex min-h-10 shrink-0 items-center gap-1.5 rounded-full border px-3 text-[11px] font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring touch-manipulation md:min-h-8",
            done
              ? "border-emerald-500/40 bg-emerald-500/15 text-emerald-600 hover:bg-emerald-500/25 dark:text-emerald-400"
              : "border-border text-muted-foreground hover:border-foreground/30 hover:text-foreground",
          )}
        >
          {done ? <CircleCheck className="h-3.5 w-3.5" aria-hidden="true" /> : <Circle className="h-3.5 w-3.5" aria-hidden="true" />}
          {done ? "Feito" : "Marcar como feito"}
        </button>
      </div>

      {!collapsed && (
        <div id={bodyId} className="border-t">
          {items.length === 0 ? (
            <button
              type="button"
              onClick={onAddItem}
              className="flex w-full items-center justify-center gap-1.5 px-4 py-4 text-xs font-medium text-muted-foreground transition-colors hover:bg-muted/30 hover:text-foreground"
            >
              <Plus className="h-3.5 w-3.5" />
              Adicionar o primeiro item
            </button>
          ) : (
            <ul className="divide-y divide-border/40">
              <li aria-hidden="true" className={`${ITEM_GRID} max-md:hidden pb-1 pl-2 pr-2 pt-2 text-[10px] font-semibold uppercase tracking-[0.14em] text-muted-foreground/70`}>
                <span />
                <span className="whitespace-nowrap pl-[0.875rem]">Item</span>
                <span className="whitespace-nowrap pr-3 text-right">Gasto real</span>
                <span />
                <span />
              </li>
              {items.map((item) => (
                <li key={item.id}>
                  <div className="flex min-h-12 items-center gap-1 py-1 pl-1 pr-1 md:hidden">
                    <button
                      type="button"
                      onClick={() => onTogglePaid(item)}
                      aria-pressed={!!item.paid}
                      aria-label={item.paid ? `${item.name} está pago. Desmarcar` : `Marcar ${item.name} como pago`}
                      className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring touch-manipulation"
                    >
                      <span
                        className={cn(
                          "h-[18px] w-[18px] rounded-full border-2 transition-colors",
                          item.paid ? "border-emerald-400 bg-emerald-400/25" : "border-muted-foreground",
                        )}
                        aria-hidden="true"
                      />
                    </button>
                    <button
                      type="button"
                      onClick={() => onEditActual(item)}
                      aria-label={`Editar gasto real de ${item.name}`}
                      className="flex min-h-10 min-w-0 flex-1 items-center gap-2 rounded-lg px-1 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring touch-manipulation"
                    >
                      <span
                        className={cn("h-1.5 w-1.5 shrink-0 rounded-full", item.type === "fixo" ? "bg-blue-500" : "bg-orange-400", item.paid && "opacity-40")}
                        title={item.type === "fixo" ? "Fixo" : "Variável"}
                      />
                      <span className={cn("min-w-0 flex-1 truncate text-[15px] font-medium", item.paid && "text-muted-foreground")}>{item.name}</span>
                      <span className="shrink-0 pl-1 text-[15px] font-bold tabular-nums">{fmt(item.actual)}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => onItemActions(item)}
                      aria-label={`Ações de ${item.name}`}
                      className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring touch-manipulation"
                    >
                      <MoreVertical className="h-[18px] w-[18px]" aria-hidden="true" />
                    </button>
                  </div>
                  <div className={`hidden ${ITEM_GRID} py-2 pl-2 pr-2 transition-colors hover:bg-muted/10 md:grid`}>
                    <button
                      type="button"
                      onClick={() => onTogglePaid(item)}
                      aria-pressed={!!item.paid}
                      aria-label={item.paid ? `${item.name} está pago. Desmarcar` : `Marcar ${item.name} como pago`}
                      title={item.paid ? "Pago" : "Marcar como pago"}
                      className="flex h-10 w-10 items-center justify-center rounded-lg transition-colors hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring touch-manipulation md:h-9 md:w-9"
                    >
                      {item.paid ? (
                        <CircleCheck className="h-[18px] w-[18px] text-emerald-500" aria-hidden="true" />
                      ) : (
                        <Circle className="h-[18px] w-[18px] text-muted-foreground/50" aria-hidden="true" />
                      )}
                    </button>
                    <div className="flex min-w-0 items-center gap-2">
                      <span
                        className={cn("h-1.5 w-1.5 shrink-0 rounded-full", item.type === "fixo" ? "bg-blue-500" : "bg-orange-400", item.paid && "opacity-40")}
                        title={item.type === "fixo" ? "Fixo" : "Variável"}
                      />
                      <div className="min-w-0">
                        <span className={cn("block truncate text-sm font-medium leading-snug", item.paid && "text-muted-foreground")}>{item.name}</span>
                        {item.installment_id ? (
                          <span className="block truncate text-[10px] text-muted-foreground/70">Parcelamento · lançado automaticamente</span>
                        ) : item.planned > 0 && (
                          <span className={`block truncate text-[10px] tabular-nums ${item.actual > item.planned ? "text-destructive" : "text-muted-foreground/70"}`}>
                            Planejado {fmt(item.planned)}
                            {item.actual > item.planned && ` · ${fmt(item.actual - item.planned)} acima`}
                            {item.actual > 0 && item.actual < item.planned && (
                              <span className="text-emerald-600 dark:text-emerald-400">{` · ${fmt(item.planned - item.actual)} abaixo`}</span>
                            )}
                          </span>
                        )}
                      </div>
                    </div>
                    <ActualField item={item} onCommit={onActual} />
                    <button type="button" className={ICON_BTN} onClick={() => onEditItem(item)} aria-label={`Editar ${item.name}`}>
                      <Pencil className="h-3 w-3" />
                    </button>
                    {item.installment_id ? (
                      <Link
                        href="/parcelamentos"
                        className={ICON_BTN}
                        aria-label={`Gerenciar ${item.name} em Parcelamentos`}
                        title="Gerenciar em Parcelamentos"
                      >
                        <Layers className="h-3 w-3" />
                      </Link>
                    ) : (
                      <button
                        type="button"
                        className={`${ICON_BTN} hover:bg-destructive/10 hover:text-destructive`}
                        onClick={() => onDeleteItem(item)}
                        aria-label={`Excluir ${item.name}`}
                      >
                        <Trash2 className="h-3 w-3" />
                      </button>
                    )}
                  </div>
                </li>
              ))}
            </ul>
          )}
          {items.length > 0 && (
            <button
              type="button"
              onClick={onAddItem}
              className="flex min-h-11 w-full items-center justify-center gap-1.5 border-t border-border/40 px-4 text-xs font-semibold text-foreground transition-colors hover:bg-muted/30 md:hidden"
            >
              <Plus className="h-4 w-4" aria-hidden="true" />
              Adicionar item
            </button>
          )}
        </div>
      )}
    </section>
  );
}

