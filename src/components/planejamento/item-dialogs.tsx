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
  MOBILE_SHEET,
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
      <DialogContent className={cn("max-w-sm", MOBILE_SHEET)}>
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
        <DialogTitle className="break-words">{item.name}</DialogTitle>
        <DialogDescription>
          Atualize o gasto real do mês{item.planned > 0 && ` · planejado ${fmt(item.planned)}`}
        </DialogDescription>
      </DialogHeader>
      <div className="space-y-2">
        <Label htmlFor="edit-actual-input" className="text-[13px] font-semibold tracking-[0.08em] text-muted-foreground">
          Gasto real
        </Label>
        <div className="relative">
          <span className="pointer-events-none absolute left-4 top-1/2 -translate-y-1/2 text-base text-muted-foreground" aria-hidden="true">
            R$
          </span>
          <MoneyInput
            id="edit-actual-input"
            autoFocus
            value={actual}
            onValueChange={setActual}
            className="h-14 rounded-xl pl-12 text-xl font-bold"
          />
        </div>
      </div>
      <div className="flex gap-3 pt-1">
        <Button type="button" variant="outline" className="h-12 flex-1 rounded-xl text-base" onClick={onClose}>
          Cancelar
        </Button>
        <Button type="submit" className="h-12 flex-1 rounded-xl text-base">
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
  onDelete: (item: ExpenseItem) => void;
}

/** Ações de um item: editar e excluir (ou ir ao Parcelamento de origem). O gasto real se edita tocando no valor. */
export function ItemActionsDialog({ item, onClose, onEdit, onDelete }: ItemActionsDialogProps) {
  return (
    <Dialog open={!!item} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className={cn("max-w-sm", MOBILE_SHEET)}>
        {item && (
          <div>
            <DialogHeader>
              <DialogTitle className="break-words">{item.name}</DialogTitle>
              <DialogDescription>Ações do item</DialogDescription>
            </DialogHeader>
            <div className="space-y-2.5 pt-3">
              <Button type="button" variant="outline" className="h-12 w-full rounded-xl text-base" onClick={() => onEdit(item)}>
                <Pencil className="h-4 w-4" aria-hidden="true" />
                Editar item
              </Button>
              {item.installment_id ? (
                <Button asChild variant="outline" className="h-12 w-full rounded-xl text-base">
                  <Link href="/parcelamentos" onClick={onClose}>
                    <Layers className="h-4 w-4" aria-hidden="true" />
                    Gerenciar em Parcelamentos
                  </Link>
                </Button>
              ) : (
                <Button type="button" variant="destructive" className="h-12 w-full rounded-xl text-base" onClick={() => onDelete(item)}>
                  <Trash2 className="h-4 w-4" aria-hidden="true" />
                  Excluir item
                </Button>
              )}
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
