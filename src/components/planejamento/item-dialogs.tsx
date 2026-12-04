"use client";

import { useState } from "react";
import Link from "next/link";
import { Layers, Pencil, Trash2 } from "lucide-react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { MoneyInput } from "@/components/ui/money-input";
import { cn } from "@/lib/utils";
import type { ExpenseItem } from "./group-section";

function fmt(v: number) {
  return v.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
}

interface EditActualDialogProps {
  item: ExpenseItem | null;
  onClose: () => void;
  onSave: (item: ExpenseItem, actual: number) => void;
}

/** Edita só o gasto real de um item (toque no valor, no celular). */
export function EditActualDialog({ item, onClose, onSave }: EditActualDialogProps) {
  return (
    <Dialog open={!!item} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-w-sm">
        {item && <EditActualForm key={item.id} item={item} onClose={onClose} onSave={onSave} />}
      </DialogContent>
    </Dialog>
  );
}

function EditActualForm({ item, onClose, onSave }: { item: ExpenseItem; onClose: () => void; onSave: (item: ExpenseItem, actual: number) => void }) {
  const [actual, setActual] = useState(item.actual);

  function submit() {
    if (actual !== item.actual) onSave(item, actual);
    onClose();
  }

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
      className="space-y-4"
    >
      <DialogHeader>
        <DialogTitle>Gasto real</DialogTitle>
        <DialogDescription className="break-words">
          {item.name}
          {item.planned > 0 && ` · planejado ${fmt(item.planned)}`}
        </DialogDescription>
      </DialogHeader>
      <div className="space-y-1.5">
        <Label htmlFor="edit-actual-input">Quanto você gastou (R$)</Label>
        <MoneyInput id="edit-actual-input" autoFocus value={actual} onValueChange={setActual} />
      </div>
      <div className="flex gap-2">
        <Button type="button" variant="outline" className="flex-1" onClick={onClose}>
          Cancelar
        </Button>
        <Button type="submit" className="flex-1">
          Salvar
        </Button>
      </div>
    </form>
  );
}

interface ItemActionsDialogProps {
  item: ExpenseItem | null;
  onClose: () => void;
  onEdit: (item: ExpenseItem) => void;
  onEditActual: (item: ExpenseItem) => void;
  onDelete: (item: ExpenseItem) => void;
}

const ACTION =
  "flex min-h-12 w-full items-center gap-3 rounded-xl px-3 text-left text-sm font-medium transition-colors hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring touch-manipulation";

/** Ações de um item: editar, ajustar o gasto real e excluir (ou ir ao Parcelamento de origem). */
export function ItemActionsDialog({ item, onClose, onEdit, onEditActual, onDelete }: ItemActionsDialogProps) {
  return (
    <Dialog open={!!item} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-w-sm">
        {item && (
          <div className="space-y-2">
            <DialogHeader>
              <DialogTitle className="break-words">{item.name}</DialogTitle>
              <DialogDescription>O que você quer fazer com este item?</DialogDescription>
            </DialogHeader>
            <div className="space-y-1 pt-1">
              <button type="button" className={ACTION} onClick={() => { onEditActual(item); }}>
                <span className="flex h-5 w-5 items-center justify-center text-base font-semibold text-muted-foreground" aria-hidden="true">
                  R$
                </span>
                Editar gasto real
              </button>
              <button type="button" className={ACTION} onClick={() => { onEdit(item); }}>
                <Pencil className="h-5 w-5 text-muted-foreground" aria-hidden="true" />
                Editar item
              </button>
              {item.installment_id ? (
                <Link href="/parcelamentos" className={ACTION} onClick={onClose}>
                  <Layers className="h-5 w-5 text-muted-foreground" aria-hidden="true" />
                  Gerenciar em Parcelamentos
                </Link>
              ) : (
                <button type="button" className={cn(ACTION, "text-destructive hover:bg-destructive/10")} onClick={() => { onDelete(item); }}>
                  <Trash2 className="h-5 w-5" aria-hidden="true" />
                  Excluir item
                </button>
              )}
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
