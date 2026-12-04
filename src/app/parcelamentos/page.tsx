"use client";

import { useEffect, useState, useCallback, type FormEvent } from "react";
import { toast } from "sonner";
import { Plus, Trash2, Layers, CheckCircle2, Pencil, Loader2, Check } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, MOBILE_SHEET } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { HelpTip } from "@/components/ui/help-tip";
import { maskMoney, toMoneyMask } from "@/lib/money-mask";
import { useUser } from "@/context/user-context";
import { UserSelect } from "@/components/user-select";
import { PageHeader, PageShell, PageBody } from "@/components/mobile";
import { parcelaLabel, registroDePagamentos, verMaisLabel } from "@/lib/parcelamentos";
import { cn } from "@/lib/utils";

interface Plan {
  id: string;
  description: string;
  total_amount: number;
  installments: number;
  paid_installments: number;
  start_date: string | null;
  plan_group_id: string | null;
  created_at: string;
}

interface PlanGroup {
  id: string;
  name: string;
  color: string;
}

const NO_GROUP = "none";

function fmt(v: number | string) {
  return Number(v).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
}

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, init);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

async function fetchPlans(userId: string): Promise<Plan[]> {
  const data = await request<unknown>(`/api/parcelamentos?user=${userId}`);
  if (!Array.isArray(data)) throw new Error("Resposta inválida");
  return data as Plan[];
}

async function fetchGroups(): Promise<PlanGroup[]> {
  const data = await request<unknown>("/api/plan-groups");
  return Array.isArray(data) ? (data as PlanGroup[]) : [];
}

function updatePaid(id: string, paid_installments: number): Promise<Plan> {
  return request(`/api/parcelamentos/${id}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ paid_installments }),
  });
}

function editPlan(id: string, body: Partial<Plan>): Promise<Plan> {
  return request(`/api/parcelamentos/${id}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

async function deletePlan(id: string): Promise<void> {
  await request(`/api/parcelamentos/${id}`, { method: "DELETE" });
}

function createPlan(userId: string, body: Partial<Plan>): Promise<Plan> {
  return request(`/api/parcelamentos?user=${userId}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

type FormState = {
  description: string;
  total_amount: string;
  installments: string;
  paid_installments: string;
  start_date: string;
  plan_group_id: string;
};

type FormErrors = Partial<Record<keyof FormState, string>>;

const EMPTY_FORM: FormState = { description: "", total_amount: "", installments: "", paid_installments: "0", start_date: "", plan_group_id: NO_GROUP };

function todayIso(): string {
  const d = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function parseAmount(raw: string): number {
  const s = raw.trim();
  return parseFloat(s.includes(",") ? s.replace(/\./g, "").replace(",", ".") : s);
}

function validateForm(form: FormState): FormErrors {
  const errors: FormErrors = {};
  const amount = parseAmount(form.total_amount);
  const installments = Number(form.installments);
  const paid = Number(form.paid_installments || 0);

  if (!form.description.trim()) errors.description = "Informe uma descrição.";
  if (!form.total_amount) errors.total_amount = "Informe o valor total.";
  else if (!(amount > 0)) errors.total_amount = "O valor precisa ser maior que zero.";
  if (!form.installments) errors.installments = "Informe o número de parcelas.";
  else if (!Number.isInteger(installments) || installments < 1 || installments > 120) errors.installments = "Use de 1 a 120 parcelas.";
  if (!Number.isInteger(paid) || paid < 0) errors.paid_installments = "Use um número inteiro a partir de 0.";
  else if (!errors.installments && paid > installments) errors.paid_installments = `No máximo ${installments}.`;
  if (form.plan_group_id !== NO_GROUP && !form.start_date) errors.start_date = "Informe a 1ª parcela para lançar no planejamento.";

  return errors;
}

export default function ParcelamentosPage() {
  const { userId } = useUser();
  if (!userId) return <UserSelect />;
  return <ParcelamentosContent userId={userId} />;
}

function ParcelamentosContent({ userId }: { userId: string }) {
  const [plans, setPlans] = useState<Plan[]>([]);
  const [groups, setGroups] = useState<PlanGroup[]>([]);
  const [loading, setLoading] = useState(true);
  const [open, setOpen] = useState(false);
  const [editingPlan, setEditingPlan] = useState<Plan | null>(null);
  const [linking, setLinking] = useState<Plan | null>(null);
  const [deleteConfirm, setDeleteConfirm] = useState<{ id: string; label: string } | null>(null);
  const [loadError, setLoadError] = useState(false);
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [form, setForm] = useState<FormState>(EMPTY_FORM);
  const [errors, setErrors] = useState<FormErrors>({});

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [loadedPlans, loadedGroups] = await Promise.all([fetchPlans(userId), fetchGroups().catch(() => [])]);
      setPlans(loadedPlans);
      setGroups(loadedGroups);
      setLoadError(false);
    } catch {
      setLoadError(true);
    } finally {
      setLoading(false);
    }
  }, [userId]);

  function setField(field: keyof FormState, value: string) {
    setForm((prev) => ({ ...prev, [field]: value }));
    if (errors[field]) setErrors((prev) => ({ ...prev, [field]: undefined }));
  }

  useEffect(() => { load(); }, [load]);

  function openNew() {
    setEditingPlan(null);
    // O Plano fica desligado até o usuário escolher um grupo; a data de início já vem preenchida.
    setForm({ ...EMPTY_FORM, start_date: todayIso() });
    setErrors({});
    setOpen(true);
  }

  function chooseGroup(id: string) {
    setForm((prev) => ({
      ...prev,
      plan_group_id: id,
      start_date: id !== NO_GROUP && !prev.start_date ? todayIso() : prev.start_date,
    }));
    if (id === NO_GROUP && (errors.start_date || errors.plan_group_id)) {
      setErrors((prev) => ({ ...prev, start_date: undefined, plan_group_id: undefined }));
    }
  }

  function openEdit(plan: Plan) {
    setEditingPlan(plan);
    setForm({
      description: plan.description,
      total_amount: toMoneyMask(Number(plan.total_amount)),
      installments: String(plan.installments),
      paid_installments: String(plan.paid_installments),
      start_date: plan.start_date ? String(plan.start_date).slice(0, 10) : "",
      plan_group_id: plan.plan_group_id && groups.some((g) => g.id === plan.plan_group_id) ? plan.plan_group_id : NO_GROUP,
    });
    setErrors({});
    setOpen(true);
  }

  function closeForm() {
    setOpen(false);
    setEditingPlan(null);
    setForm(EMPTY_FORM);
    setErrors({});
  }

  async function handleSave(e: FormEvent) {
    e.preventDefault();
    if (saving) return;
    const found = validateForm(form);
    if (Object.keys(found).length > 0) {
      setErrors(found);
      document.getElementById(`plan-field-${Object.keys(found)[0]}`)?.focus();
      return;
    }
    const body = {
      description: form.description.trim(),
      total_amount: parseAmount(form.total_amount),
      installments: Number(form.installments),
      paid_installments: Number(form.paid_installments || 0),
      start_date: form.start_date || null,
      plan_group_id: form.plan_group_id === NO_GROUP ? null : form.plan_group_id,
    };
    setSaving(true);
    try {
      if (editingPlan) {
        const updated = await editPlan(editingPlan.id, body);
        setPlans((prev) => prev.map((p) => (p.id === editingPlan.id ? updated : p)));
        toast.success("Parcelamento atualizado");
      } else {
        await createPlan(userId, body);
        setPlans(await fetchPlans(userId));
        toast.success("Parcelamento adicionado");
      }
      closeForm();
    } catch {
      toast.error("Não foi possível salvar. Tente novamente.");
    } finally {
      setSaving(false);
    }
  }

  async function handlePay(plan: Plan, delta: number) {
    const next = Math.min(plan.installments, Math.max(0, plan.paid_installments + delta));
    if (next === plan.paid_installments) return;
    const label = parcelaLabel(plan.start_date, delta > 0 ? plan.paid_installments : next);
    setPlans((prev) => prev.map((p) => (p.id === plan.id ? { ...p, paid_installments: next } : p)));
    try {
      const updated = await updatePaid(plan.id, next);
      setPlans((prev) => prev.map((p) => (p.id === plan.id ? updated : p)));
      toast.success(delta > 0 ? `${label} pago` : `Pagamento de ${label} desfeito`);
    } catch {
      setPlans((prev) => prev.map((p) => (p.id === plan.id ? plan : p)));
      toast.error("Não foi possível atualizar a parcela.");
    }
  }

  async function handleLink(plan: Plan, groupId: string | null, startDate: string | null) {
    const body = {
      description: plan.description,
      total_amount: Number(plan.total_amount),
      installments: plan.installments,
      paid_installments: plan.paid_installments,
      start_date: startDate,
      plan_group_id: groupId,
    };
    setPlans((prev) => prev.map((p) => (p.id === plan.id ? { ...p, start_date: startDate, plan_group_id: groupId } : p)));
    setLinking(null);
    try {
      const updated = await editPlan(plan.id, body);
      setPlans((prev) => prev.map((p) => (p.id === plan.id ? updated : p)));
      toast.success(groupId ? "Parcelamento vinculado ao Plano" : "Parcelamento removido do Plano");
    } catch {
      setPlans((prev) => prev.map((p) => (p.id === plan.id ? plan : p)));
      toast.error("Não foi possível atualizar o vínculo com o Plano.");
    }
  }

  /** Marca +1 em cada ativo cuja próxima parcela vence no mês corrente. */
  async function handlePayMonth() {
    const due = plans.filter((p) => p.paid_installments < p.installments && isDueThisMonth(p));
    if (due.length === 0) {
      toast.info("Nenhuma parcela em aberto vence neste mês.");
      return;
    }
    const snapshot = new Map(due.map((p) => [p.id, p]));
    setPlans((prev) =>
      prev.map((p) => {
        const hit = snapshot.get(p.id);
        if (!hit) return p;
        return { ...p, paid_installments: hit.paid_installments + 1 };
      }),
    );
    const results = await Promise.allSettled(
      due.map((p) => updatePaid(p.id, p.paid_installments + 1)),
    );
    const failed: Plan[] = [];
    const succeeded: Plan[] = [];
    results.forEach((r, i) => {
      if (r.status === "fulfilled") succeeded.push(r.value);
      else failed.push(due[i]);
    });
    if (succeeded.length > 0) {
      const byId = new Map(succeeded.map((p) => [p.id, p]));
      setPlans((prev) => prev.map((p) => byId.get(p.id) ?? p));
    }
    if (failed.length > 0) {
      setPlans((prev) => prev.map((p) => failed.find((f) => f.id === p.id) ?? p));
      toast.error(
        failed.length === due.length
          ? "Não foi possível marcar as parcelas deste mês."
          : `Marquei ${succeeded.length}; ${failed.length} falharam. Tente de novo nessas.`,
      );
      return;
    }
    toast.success(
      due.length === 1 ? "1 parcela do mês marcada como paga." : `${due.length} parcelas do mês marcadas como pagas.`,
    );
  }

  function requestDelete() {
    if (!editingPlan) return;
    const target = { id: editingPlan.id, label: editingPlan.description };
    closeForm();
    setDeleteConfirm(target);
  }

  async function confirmDelete() {
    if (!deleteConfirm || deleting) return;
    setDeleting(true);
    try {
      await deletePlan(deleteConfirm.id);
      setPlans((prev) => prev.filter((p) => p.id !== deleteConfirm.id));
      setDeleteConfirm(null);
      toast.success("Parcelamento excluído");
    } catch {
      toast.error("Não foi possível excluir. Tente novamente.");
    } finally {
      setDeleting(false);
    }
  }

  const active = plans.filter((p) => p.paid_installments < p.installments);
  const done   = plans.filter((p) => p.paid_installments >= p.installments);

  const totalEmAberto    = active.reduce((s, p) => s + (p.installments - p.paid_installments) * (Number(p.total_amount) / p.installments), 0);
  const parcelasMesAtual = active.reduce((s, p) => s + Number(p.total_amount) / p.installments, 0);

  const isFormOpen = open || !!editingPlan;

  if (loading) {
    return (
      <PageShell>
        <PageHeader title="Parcelamentos" description="Compras parceladas em andamento" />
        <PageBody>
          <p role="status" className="py-6 text-sm text-muted-foreground">Carregando…</p>
        </PageBody>
      </PageShell>
    );
  }

  if (loadError) {
    return (
      <div className="flex flex-col items-center justify-center h-full gap-3">
        <p className="text-sm text-muted-foreground">Erro ao carregar parcelamentos.</p>
        <Button type="button" variant="outline" size="sm" onClick={load}>Tentar novamente</Button>
      </div>
    );
  }

  const dueThisMonth = active.filter((p) => isDueThisMonth(p));

  const headerActions = (
    <div className="flex flex-wrap items-center gap-2">
      {dueThisMonth.length > 0 && (
        <Button type="button" size="sm" variant="outline" className="min-h-10" onClick={() => void handlePayMonth()}>
          Marcar do mês ({dueThisMonth.length})
        </Button>
      )}
      <Button type="button" size="sm" className="min-h-10" onClick={openNew}>
        <Plus className="h-4 w-4" aria-hidden="true" />
        Novo parcelamento
      </Button>
    </div>
  );

  const emptyState = (
    <div className="flex flex-col items-center justify-center py-20 gap-3 text-center">
      <Layers className="h-12 w-12 text-muted-foreground/30" aria-hidden="true" />
      <p className="font-semibold">Nenhum parcelamento</p>
      <p className="text-sm text-muted-foreground max-w-[32ch]">
        Cadastre uma compra parcelada para acompanhar quanto falta e quando termina.
      </p>
      <Button type="button" className="mt-2" onClick={openNew}>
        <Plus className="h-4 w-4" aria-hidden="true" />
        Novo parcelamento
      </Button>
    </div>
  );

  const listas = (desktop: boolean) => {
    const sufixo = desktop ? "-desktop" : "";
    const grade = desktop ? "grid grid-cols-1 items-start gap-4 xl:grid-cols-2" : "grid items-start gap-3";
    return (
      <>
        <section className="space-y-2.5" aria-labelledby={`plans-active${sufixo}`}>
          <h2
            id={`plans-active${sufixo}`}
            className={cn("text-[10px] font-bold uppercase tracking-[0.18em] text-muted-foreground px-0.5", !desktop && done.length === 0 && "sr-only")}
          >
            Em andamento ({active.length})
          </h2>
          {active.length > 0 ? (
            <div className={grade}>
              {active.map((plan) => (
                <PlanCard key={plan.id} plan={plan} group={groups.find((g) => g.id === plan.plan_group_id)} onPay={handlePay} onEdit={openEdit} onLink={setLinking} />
              ))}
            </div>
          ) : (
            <div className="flex items-center gap-3 rounded-xl border bg-card px-4 py-4">
              <CheckCircle2 className="h-5 w-5 shrink-0 text-emerald-500" aria-hidden="true" />
              <div>
                <p className="text-sm font-semibold">Tudo quitado</p>
                <p className="text-xs text-muted-foreground">Nenhuma parcela em aberto.</p>
              </div>
            </div>
          )}
        </section>

        {done.length > 0 && (
          <section className="space-y-2.5" aria-labelledby={`plans-done${sufixo}`}>
            <h2 id={`plans-done${sufixo}`} className="text-[10px] font-bold uppercase tracking-[0.18em] text-muted-foreground px-0.5">
              Quitados ({done.length})
            </h2>
            <div className={grade}>
              {done.map((plan) => (
                <PlanCard key={plan.id} plan={plan} group={groups.find((g) => g.id === plan.plan_group_id)} onPay={handlePay} onEdit={openEdit} onLink={setLinking} />
              ))}
            </div>
          </section>
        )}
      </>
    );
  };

  return (
    <PageShell>
      {/* ── MOBILE / PWA: mesmo layout do app Android ──────────────────────── */}
      <div className="md:hidden">
        <PageHeader title={<span className="text-[26px] leading-tight">Parcelamentos</span>} bordered={false} />

        <PageBody className="pt-1">
          {plans.length > 0 && (
            <div className="rounded-xl border bg-card px-4 py-4">
              <p className="text-xs font-bold uppercase tracking-[0.18em] text-muted-foreground">Em aberto</p>
              <p className="mt-2.5 font-display text-[28px] font-black tabular-nums leading-none">{fmt(totalEmAberto)}</p>
              <p className="mt-2.5 text-[13px] text-muted-foreground">
                {active.length === 0
                  ? "Todos quitados"
                  : `${active.length} ${active.length === 1 ? "ativo" : "ativos"} · ${plans.length} no total`}
              </p>
            </div>
          )}

          {plans.length > 0 && (
            <div className="space-y-2">
              <Button type="button" className="min-h-12 w-full rounded-xl text-base" onClick={openNew}>
                <Plus className="h-4 w-4" aria-hidden="true" />
                Novo parcelamento
              </Button>
              {dueThisMonth.length > 0 && (
                <Button type="button" variant="outline" className="min-h-12 w-full rounded-xl text-base" onClick={() => void handlePayMonth()}>
                  Marcar do mês ({dueThisMonth.length})
                </Button>
              )}
            </div>
          )}

          {plans.length === 0 ? emptyState : listas(false)}
        </PageBody>
      </div>

      {/* ── DESKTOP: resumo à esquerda + cards em grade ─────────────────────── */}
      <div className="hidden md:block">
        <header className="flex items-end justify-between gap-6 border-b border-border px-8 py-5">
          <div className="min-w-0 space-y-1">
            <h1 className="font-display text-[1.75rem] font-semibold tracking-tight text-foreground">Parcelamentos</h1>
            <p className="text-sm text-muted-foreground">Compras parceladas em andamento</p>
          </div>
          <div className="shrink-0">{headerActions}</div>
        </header>

        {plans.length === 0 ? (
          <div className="px-8">{emptyState}</div>
        ) : (
          <div className="grid grid-cols-1 lg:grid-cols-[minmax(260px,320px)_minmax(0,1fr)]">
            <aside className="border-b border-border px-8 py-6 lg:border-b-0 lg:border-r lg:pr-7">
              <section className="space-y-5 lg:sticky lg:top-6" aria-labelledby="resumo-parcelamentos">
                <h2 id="resumo-parcelamentos" className="text-base font-bold tracking-tight text-foreground">Resumo</h2>
                <div className="space-y-1">
                  <p className="text-[10px] font-bold uppercase tracking-[0.16em] text-muted-foreground">Em aberto</p>
                  <p className="font-display text-3xl font-black tabular-nums leading-none">{fmt(totalEmAberto)}</p>
                  <p className="pt-1 text-xs text-muted-foreground">
                    {active.length === 0 ? "Todos quitados" : `${fmt(parcelasMesAtual)} por mês`}
                  </p>
                </div>
                <dl className="space-y-3 border-t border-border pt-4">
                  <div className="flex items-baseline justify-between gap-3">
                    <dt className="text-[10px] font-bold uppercase tracking-[0.16em] text-muted-foreground">Ativos</dt>
                    <dd className="font-display text-base font-black tabular-nums">{active.length}</dd>
                  </div>
                  <div className="flex items-baseline justify-between gap-3">
                    <dt className="text-[10px] font-bold uppercase tracking-[0.16em] text-muted-foreground">Quitados</dt>
                    <dd className="font-display text-base font-black tabular-nums">{done.length}</dd>
                  </div>
                  <div className="flex items-baseline justify-between gap-3">
                    <dt className="text-[10px] font-bold uppercase tracking-[0.16em] text-muted-foreground">No total</dt>
                    <dd className="font-display text-base font-black tabular-nums">{plans.length}</dd>
                  </div>
                </dl>
              </section>
            </aside>

            <main className="space-y-6 px-8 py-6">{listas(true)}</main>
          </div>
        )}
      </div>

      {/* ── Dialog: criar / editar ── */}
      <Dialog open={isFormOpen} onOpenChange={(v) => { if (!v) closeForm(); }}>
        <DialogContent className={cn("max-w-sm", MOBILE_SHEET)}>
          <DialogHeader>
            <DialogTitle>{editingPlan ? "Editar parcelamento" : "Novo parcelamento"}</DialogTitle>
          </DialogHeader>
          <form className="space-y-4" onSubmit={handleSave} noValidate>
            <div className="space-y-1.5">
              <Label htmlFor="plan-field-description">Descrição</Label>
              <Input
                id="plan-field-description"
                autoFocus
                placeholder="Ex: iPhone 16 Pro"
                value={form.description}
                onChange={(e) => setField("description", e.target.value)}
                {...fieldA11y("description", errors)}
              />
              <FieldError field="description" errors={errors} />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <Label htmlFor="plan-field-total_amount">Valor total (R$)</Label>
                <Input
                  id="plan-field-total_amount"
                  inputMode="numeric"
                  placeholder="3.000,00"
                  value={form.total_amount}
                  onChange={(e) => setField("total_amount", maskMoney(e.target.value))}
                  {...fieldA11y("total_amount", errors)}
                />
                <FieldError field="total_amount" errors={errors} />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="plan-field-installments">Parcelas</Label>
                <Input
                  id="plan-field-installments"
                  type="number"
                  inputMode="numeric"
                  min={1}
                  max={120}
                  placeholder="12"
                  value={form.installments}
                  onChange={(e) => setField("installments", e.target.value)}
                  {...fieldA11y("installments", errors)}
                />
                <FieldError field="installments" errors={errors} />
              </div>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="plan-field-paid_installments" className="flex items-center gap-1.5">
                Já pagas
                <HelpTip label="parcelas já pagas">
                  Quantas parcelas você já quitou. Serve para calcular quanto ainda falta. Depois use &quot;Marcar como pago&quot; no card a cada nova parcela paga.
                </HelpTip>
              </Label>
              <Input
                id="plan-field-paid_installments"
                type="number"
                inputMode="numeric"
                min={0}
                placeholder="0"
                value={form.paid_installments}
                onChange={(e) => setField("paid_installments", e.target.value)}
                {...fieldA11y("paid_installments", errors)}
              />
              <FieldError field="paid_installments" errors={errors} />
            </div>
            {parseAmount(form.total_amount) > 0 && Number(form.installments) >= 1 && (
              <p className="text-sm text-center bg-muted/50 rounded-md py-2 text-muted-foreground tabular-nums">
                {fmt(parseAmount(form.total_amount) / Number(form.installments))} por parcela
              </p>
            )}
            <div className="space-y-1.5">
              <Label htmlFor="plan-field-start_date" className="flex items-center gap-1.5">
                1ª parcela em{form.plan_group_id === NO_GROUP && <span className="font-normal text-muted-foreground">(opcional)</span>}
                <HelpTip label="data da primeira parcela">
                  Mês em que vence a primeira parcela (na fatura do cartão, em geral o mês seguinte à compra). Define o mês de cada parcela no registro de pagamentos e, no Plano, quando termina e em quais meses entra.
                </HelpTip>
              </Label>
              <Input
                id="plan-field-start_date"
                type="date"
                value={form.start_date}
                onChange={(e) => setField("start_date", e.target.value)}
                {...fieldA11y("start_date", errors)}
              />
              <FieldError field="start_date" errors={errors} />
            </div>
            {groups.length > 0 && (
              <div className="space-y-1.5">
                <Label className="flex items-center gap-1.5">
                  Lançar no Plano
                  <HelpTip label="lançar no plano">
                    Em cada mês do parcelamento, a parcela entra sozinha como gasto fixo no grupo escolhido (ex.: 3/10). Assim você não digita de novo todo mês. Opcional.
                  </HelpTip>
                </Label>
                <PlanGroupPicker groups={groups} value={form.plan_group_id} onChange={chooseGroup} />
              </div>
            )}
            <Button type="submit" className="w-full" disabled={saving}>
              {saving && <Loader2 className="h-4 w-4 motion-safe:animate-spin" aria-hidden="true" />}
              {editingPlan ? "Salvar alterações" : "Adicionar"}
            </Button>
            {editingPlan && (
              <Button
                type="button"
                variant="ghost"
                className="w-full text-destructive hover:text-destructive hover:bg-destructive/10"
                onClick={requestDelete}
                disabled={saving}
              >
                <Trash2 className="h-4 w-4" aria-hidden="true" />
                Excluir parcelamento
              </Button>
            )}
          </form>
        </DialogContent>
      </Dialog>

      {/* ── Dialog: lançar no Plano ── */}
      <LinkPlanDialog plan={linking} groups={groups} onClose={() => setLinking(null)} onSave={handleLink} />

      {/* ── Dialog: confirmar exclusão ── */}
      <Dialog open={deleteConfirm !== null} onOpenChange={(open) => { if (!open) setDeleteConfirm(null); }}>
        <DialogContent className={cn("max-w-sm", MOBILE_SHEET)}>
          <DialogHeader>
            <DialogTitle>Confirmar exclusão</DialogTitle>
          </DialogHeader>
          <p className="text-sm text-muted-foreground">
            Deseja excluir <span className="font-semibold text-foreground">{deleteConfirm?.label}</span>? Esta ação não pode ser desfeita.
          </p>
          <div className="flex gap-2 pt-2">
            <Button type="button" variant="outline" className="flex-1" onClick={() => setDeleteConfirm(null)} disabled={deleting}>Cancelar</Button>
            <Button type="button" variant="destructive" className="flex-1" onClick={confirmDelete} disabled={deleting}>
              {deleting && <Loader2 className="h-4 w-4 motion-safe:animate-spin" aria-hidden="true" />}
              Excluir
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </PageShell>
  );
}

function fieldA11y(field: keyof FormState, errors: FormErrors) {
  return errors[field]
    ? { "aria-invalid": true, "aria-describedby": `plan-field-${field}-error`, className: "border-destructive" }
    : {};
}

function FieldError({ field, errors }: { field: keyof FormState; errors: FormErrors }) {
  if (!errors[field]) return null;
  return (
    <p id={`plan-field-${field}-error`} className="text-xs text-destructive">
      {errors[field]}
    </p>
  );
}

/** Próxima parcela (índice = já pagas) cai no mês civil atual. Sem data, conta como deste mês. */
function isDueThisMonth(plan: Plan, now = new Date()): boolean {
  if (plan.paid_installments >= plan.installments) return false;
  if (!plan.start_date) return true;
  const dateStr = String(plan.start_date).slice(0, 10);
  const start = new Date(`${dateStr}T12:00:00`);
  if (Number.isNaN(start.getTime())) return true;
  const due = new Date(start.getFullYear(), start.getMonth() + plan.paid_installments, 1);
  return due.getFullYear() === now.getFullYear() && due.getMonth() === now.getMonth();
}

function PlanGroupPicker({ groups, value, onChange }: { groups: PlanGroup[]; value: string; onChange: (id: string) => void }) {
  const chip = (selected: boolean) =>
    cn(
      "inline-flex min-h-10 max-w-full items-center gap-1.5 rounded-full border px-3 text-xs font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring touch-manipulation",
      selected ? "border-foreground bg-foreground text-background" : "border-border text-muted-foreground hover:border-foreground/30 hover:text-foreground",
    );
  return (
    <div role="radiogroup" aria-label="Grupo do Plano" className="flex flex-wrap gap-2">
      <button type="button" role="radio" aria-checked={value === NO_GROUP} className={chip(value === NO_GROUP)} onClick={() => onChange(NO_GROUP)}>
        Fora do Plano
      </button>
      {groups.map((g) => (
        <button key={g.id} type="button" role="radio" aria-checked={value === g.id} className={chip(value === g.id)} onClick={() => onChange(g.id)}>
          <span className="h-2 w-2 shrink-0 rounded-full" style={{ backgroundColor: g.color }} aria-hidden="true" />
          <span className="truncate">{g.name}</span>
        </button>
      ))}
    </div>
  );
}

function LinkPlanDialog({
  plan,
  groups,
  onClose,
  onSave,
}: {
  plan: Plan | null;
  groups: PlanGroup[];
  onClose: () => void;
  onSave: (plan: Plan, groupId: string | null, startDate: string | null) => void;
}) {
  return (
    <Dialog open={plan !== null} onOpenChange={(v) => { if (!v) onClose(); }}>
      <DialogContent className={cn("max-w-sm", MOBILE_SHEET)}>
        {plan && <LinkPlanForm key={plan.id} plan={plan} groups={groups} onClose={onClose} onSave={onSave} />}
      </DialogContent>
    </Dialog>
  );
}

function LinkPlanForm({
  plan,
  groups,
  onClose,
  onSave,
}: {
  plan: Plan;
  groups: PlanGroup[];
  onClose: () => void;
  onSave: (plan: Plan, groupId: string | null, startDate: string | null) => void;
}) {
  const savedStart = plan.start_date ? String(plan.start_date).slice(0, 10) : "";
  const [groupId, setGroupId] = useState(plan.plan_group_id && groups.some((g) => g.id === plan.plan_group_id) ? plan.plan_group_id : NO_GROUP);
  const [startDate, setStartDate] = useState(savedStart || todayIso());
  const [error, setError] = useState("");

  function save() {
    if (groupId === NO_GROUP) {
      onSave(plan, null, savedStart || null);
      return;
    }
    if (!startDate) {
      setError("Informe a 1ª parcela para lançar no Plano.");
      return;
    }
    onSave(plan, groupId, startDate);
  }

  return (
    <>
      <DialogHeader>
        <DialogTitle>Lançar no Plano</DialogTitle>
        <DialogDescription>
          {plan.description}: a parcela entra em cada mês do Plano, no grupo escolhido.
        </DialogDescription>
      </DialogHeader>
      {groups.length === 0 ? (
        <p className="text-sm text-muted-foreground">Crie um grupo no Plano para lançar as parcelas nele.</p>
      ) : (
        <div className="space-y-4">
          <PlanGroupPicker groups={groups} value={groupId} onChange={(id) => { setGroupId(id); setError(""); }} />
          {groupId !== NO_GROUP && (
            <div className="space-y-1.5">
              <Label htmlFor="link-start-date">1ª parcela em</Label>
              <Input
                id="link-start-date"
                type="date"
                value={startDate}
                onChange={(e) => { setStartDate(e.target.value); setError(""); }}
                aria-invalid={error ? true : undefined}
                aria-describedby={error ? "link-start-date-error" : undefined}
                className={error ? "border-destructive" : undefined}
              />
              {error && <p id="link-start-date-error" className="text-xs text-destructive">{error}</p>}
            </div>
          )}
        </div>
      )}
      <div className="flex gap-2 pt-1">
        <Button type="button" variant="outline" className="flex-1" onClick={onClose}>Cancelar</Button>
        <Button type="button" className="flex-1" onClick={save} disabled={groups.length === 0}>Salvar</Button>
      </div>
    </>
  );
}

function PlanCard({
  plan,
  group,
  onPay,
  onEdit,
  onLink,
}: {
  plan: Plan;
  group?: PlanGroup;
  onPay: (plan: Plan, delta: number) => void;
  onEdit: (plan: Plan) => void;
  onLink: (plan: Plan) => void;
}) {
  const [historyOpen, setHistoryOpen] = useState(false);
  const perParcela    = Number(plan.total_amount) / plan.installments;
  const remaining     = plan.installments - plan.paid_installments;
  const progress      = (plan.paid_installments / plan.installments) * 100;
  const isDone        = plan.paid_installments >= plan.installments;
  const { visiveis, ocultos, ultimaPaga, proxima } = registroDePagamentos(plan, historyOpen);

  return (
    <article className={cn("overflow-hidden rounded-xl border", isDone ? "bg-card/50" : "bg-card")}>
      <div className="space-y-3.5 px-4 py-3.5">
        <div className="flex items-start gap-2">
          <div className="min-w-0 flex-1">
            <h3 className="line-clamp-2 break-words text-base font-semibold leading-snug">{plan.description}</h3>
            <p className="mt-0.5 text-[13px] tabular-nums text-muted-foreground">
              {fmt(plan.total_amount)} · {plan.installments}x de {fmt(perParcela)}
            </p>
          </div>
          <button
            type="button"
            className="-mr-2 -mt-1.5 flex h-11 w-11 shrink-0 items-center justify-center rounded-lg text-foreground/60 transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            onClick={() => onEdit(plan)}
            aria-label={`Editar ${plan.description}`}
          >
            <Pencil className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        <div className="space-y-1.5">
          <div className="flex items-center justify-between gap-2 text-[13px] tabular-nums text-muted-foreground">
            <span aria-live="polite">{plan.paid_installments} de {plan.installments} pagas</span>
            <span className={isDone ? "font-semibold text-emerald-600 dark:text-emerald-400" : undefined}>
              {isDone ? "Quitado" : `faltam ${remaining}`}
            </span>
          </div>
          <div className="h-1.5 overflow-hidden rounded-full bg-muted" aria-hidden="true">
            <div
              className={cn("h-full rounded-full motion-safe:transition-[width] motion-safe:duration-500 ease-out", isDone ? "bg-emerald-500" : "bg-foreground")}
              style={{ width: `${progress}%` }}
            />
          </div>
        </div>

        {ultimaPaga && (
          <div className="flex items-center gap-2.5 rounded-[10px] bg-emerald-500/10 px-3.5 py-3 text-base font-semibold text-emerald-600 dark:text-emerald-400">
            <Check className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span className="min-w-0 flex-1 truncate">{ultimaPaga} pago</span>
          </div>
        )}

        {proxima && (
          <button
            type="button"
            onClick={() => onPay(plan, +1)}
            className="flex min-h-12 w-full items-center justify-center gap-2 rounded-xl bg-foreground px-3.5 text-[15px] font-semibold text-background transition-opacity hover:opacity-90 active:opacity-80 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-card touch-manipulation"
          >
            <Check className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span className="min-w-0 truncate">Marcar {proxima} como pago</span>
          </button>
        )}

        {visiveis.length > 0 && (
          <section className="space-y-1.5" aria-label="Registro de pagamentos">
            <h4 className="text-xs font-bold uppercase tracking-[0.18em] text-muted-foreground">Registro de pagamentos</h4>
            <ul className="space-y-1.5">
              {visiveis.map((mes) => (
                <li key={mes} className="flex items-center gap-2 text-sm">
                  <span className="h-2 w-2 shrink-0 rounded-full bg-emerald-500" aria-hidden="true" />
                  <span className="min-w-0 flex-1 truncate">{mes} pago</span>
                </li>
              ))}
            </ul>
            {(ocultos > 0 || historyOpen) && (
              <button
                type="button"
                onClick={() => setHistoryOpen((v) => !v)}
                aria-expanded={historyOpen}
                className="-ml-1 min-h-9 rounded-md px-1 text-[13px] font-semibold text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                {historyOpen ? "Ocultar histórico" : verMaisLabel(ocultos)}
              </button>
            )}
          </section>
        )}

        <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
          <div className="shrink-0">
            <p className="whitespace-nowrap text-[13px] leading-none text-muted-foreground">Por parcela</p>
            <p className="mt-1.5 whitespace-nowrap text-base font-bold tabular-nums leading-none">{fmt(perParcela)}</p>
          </div>
          {plan.paid_installments > 0 && (
            <button
              type="button"
              onClick={() => onPay(plan, -1)}
              className="-mr-2 min-h-10 min-w-0 max-w-full truncate rounded-lg px-2 text-[13px] font-semibold text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              Desfazer {ultimaPaga ?? "último"}
            </button>
          )}
        </div>

        <button
          type="button"
          onClick={() => onLink(plan)}
          className="-ml-1 flex min-h-11 max-w-full items-center gap-1.5 rounded-lg px-1 text-[13px] font-medium transition-colors hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <Layers className="h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
          <span className={cn("min-w-0 truncate", group ? "text-emerald-600 dark:text-emerald-400" : "text-foreground")}>
            {group ? `No Plano: ${group.name}` : "Lançar no Plano"}
          </span>
        </button>
      </div>
    </article>
  );
}
