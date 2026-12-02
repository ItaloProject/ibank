import { describe, expect, it } from "vitest";
import { executeAgentTool, TOOL_RISK } from "./agent-tools";
import type { UserSnapshot } from "@/lib/server/portfolio-snapshot";

const baseSnapshot: UserSnapshot = {
  userId: "user-secret-999",
  nome: "Carlos Eduardo Mendes",
  profile: "moderado",
  profileDefinido: true,
  metaRenda: 5000,
  aporte: 1500,
  aporteOrigem: "meta",
  gastoMensal: 4200,
  portfolio: null,
  plan: null,
  holdings: [],
  turbos: [],
  accounts: [
    {
      nome: "Reserva CDB",
      instituicao: "Banco X",
      grupo: "emergencia",
      saldo: 25000,
      turbo: null,
      taxa: { indexador: "CDI", valor: 100, vencimento: null, isentoIr: false },
    },
  ],
  saldoEmConta: 2000,
  stocks: [
    {
      ticker: "MXRF11",
      tipo: "FII",
      quantidade: 100,
      precoMedio: 10,
      precoAtual: 10.2,
      investido: 1000,
      valorAtual: 1020,
      resultado: 20,
      resultadoPct: 2,
    },
  ],
  movements: [],
  alerts: [
    {
      id: "al-1",
      nivel: "media",
      titulo: "Contato Carlos Eduardo Mendes 11999998888",
      detalhe: "Email carlos@exemplo.com",
    },
  ],
  proventos: [],
  raw: { accounts: [], investments: [], trades: [], proventos: [] },
  history: [],
  goal: null,
  rates: { cdiAnual: 12.25, selicAnual: 12.25, ipca12m: 4.5, updatedAt: "2026-12-01T12:00:00Z", source: "bcb" },
  curve: { points: [], cdiAnual: 12.25, selicAnual: 12.25, ipcaAnual: 4.5, fonte: "bcb" } as unknown as UserSnapshot["curve"],
  geradoEm: "2026-12-02T12:00:00Z",
};

const ctx = {
  userId: "user-secret-999",
  fullName: "Carlos Eduardo Mendes",
  loadUserSnapshot: async () => baseSnapshot,
  fetchMarketRates: async () => ({
    cdiAnual: 12.25,
    selicAnual: 12.25,
    ipca12m: 4.5,
    updatedAt: "2026-12-01T12:00:00Z",
    source: "bcb" as const,
  }),
  fetchYahooQuote: async (ticker: string) => ({
    ticker,
    price: 10.2,
    dividends12m: 1.12,
    dy12m: 10.98,
    time: 1764676800000,
    changePct: 0.5,
    previousClose: 10.15,
    weekChangePct: 1.2,
  }),
  readPlanMonth: async (_uid: string, month: string) => ({
    month,
    groups: [{ id: "g1", name: "CASA" }],
    items: [
      {
        id: "i1",
        name: "Pix CPF 52998224725 Mendes",
        groupId: "g1",
        type: "fixo",
        planned: 1800,
        actual: 1800,
        paid: true,
      },
    ],
    incomes: [{ id: "inc1", description: "Salário Carlos Eduardo Mendes", amount: 7000 }],
  }),
};

describe("agent-tools + TOOL_RISK + sanitização PII", () => {
  it("declara níveis de risco para leitura, escrita e redirecionamento", () => {
    expect(TOOL_RISK.load_user_snapshot).toBe("read");
    expect(TOOL_RISK.project_goal).toBe("read");
    expect(TOOL_RISK.fetch_market_rates).toBe("read");
    expect(TOOL_RISK.fetch_yahoo_quote).toBe("read");
    expect(TOOL_RISK.finance_calc).toBe("read");
    expect(TOOL_RISK.read_plan_month).toBe("read");
    expect(TOOL_RISK.open_app_screen).toBe("redirect_only");
    expect(TOOL_RISK.move_money).toBe("redirect_only");
    expect(TOOL_RISK.create_plan_item).toBe("write_confirm");
    expect(TOOL_RISK.create_plan_group).toBe("write_confirm");
    expect(TOOL_RISK.update_plan_item).toBe("write_confirm");
    expect(TOOL_RISK.mark_plan_item_paid).toBe("write_confirm");
    expect(TOOL_RISK.add_plan_income).toBe("write_confirm");
    expect(TOOL_RISK.delete_plan_group).toBe("write_confirm");
    expect(TOOL_RISK.delete_plan_item).toBe("write_confirm");
  });

  it("load_user_snapshot minimiza PII (só primeiro nome, sem userId/email/telefone/sobrenome)", async () => {
    const res = await executeAgentTool("load_user_snapshot", {}, ctx);
    expect(res.ok).toBe(true);
    expect(res.output).toContain("Carlos");
    expect(res.output).not.toContain("user-secret-999");
    expect(res.output).not.toContain("Mendes");
    expect(res.output).not.toContain("carlos@exemplo.com");
    expect(res.output).not.toContain("11999998888");
    expect(res.output).toContain("[EMAIL]");
    expect(res.output).toContain("[TELEFONE]");
  });

  it("read_plan_month calcula totais corretos e sanitiza CPF/sobrenome de itens", async () => {
    const res = await executeAgentTool("read_plan_month", { mes: "2026-12" }, ctx);
    expect(res.ok).toBe(true);
    const parsed = JSON.parse(res.output);
    expect(parsed.renda_total).toBe(7000);
    expect(parsed.planejado_total).toBe(1800);
    expect(parsed.sobra_planejada).toBe(5200);
    expect(res.output).not.toContain("52998224725");
    expect(res.output).not.toContain("Mendes");
    expect(res.output).toContain("[CPF]");
  });

  it("executa project_goal, fetch_market_rates, fetch_yahoo_quote e finance_calc", async () => {
    const goal = await executeAgentTool(
      "project_goal",
      { meta_renda_mensal: 5000, patrimonio: 100000, aporte_mensal: 2000, retorno_anual_pct: 11, ipca_anual_pct: 4.5 },
      ctx,
    );
    expect(goal.ok).toBe(true);
    expect(JSON.parse(goal.output).projecao.capitalNecessario).toBeGreaterThan(0);

    const rates = await executeAgentTool("fetch_market_rates", {}, ctx);
    expect(rates.ok).toBe(true);
    expect(rates.card?.kind).toBe("market");

    const quote = await executeAgentTool("fetch_yahoo_quote", { ticker: "mxrf11" }, ctx);
    expect(quote.ok).toBe(true);
    expect(quote.output).toContain("MXRF11");

    const calc = await executeAgentTool(
      "finance_calc",
      { modo: "netYield", valor: 5000, meses: 12, produto: "cdb", percentual_cdi: 100 },
      ctx,
    );
    expect(calc.ok).toBe(true);
    expect(calc.card?.kind).toBe("simulation");
  });

  it("bloqueia movimentação financeira e escrita sensível sem confirmação", async () => {
    const money = await executeAgentTool("move_money", { valor: 500 }, ctx);
    expect(money.ok).toBe(false);
    expect(money.blocked).toBe(true);
    expect(money.risk).toBe("redirect_only");
    expect(money.action?.href).toBe("/investimentos");

    const del = await executeAgentTool("delete_plan_item", { id: "i1" }, ctx);
    expect(del.ok).toBe(false);
    expect(del.blocked).toBe(true);
    expect(del.requiresConfirmation).toBe(true);

    const createUnconfirmed = await executeAgentTool(
      "create_plan_item",
      { nome: "Netflix", planejado: 55, mes: "2026-12" },
      ctx,
    );
    expect(createUnconfirmed.ok).toBe(false);
    expect(createUnconfirmed.requiresConfirmation).toBe(true);
  });

  it("executa tools de escrita no planejamento apenas quando confirmed: true", async () => {
    const createConfirmed = await executeAgentTool(
      "create_plan_item",
      { nome: "Netflix", planejado: 55, mes: "2026-12" },
      {
        ...ctx,
        confirmed: true,
        planMutations: {
          createPlanGroup: async (_u, nomes) => ({ created: nomes.map((name) => ({ id: "g-new", name })), skipped: [] }),
          createPlanItem: async (_u, p) => ({
            ok: true,
            id: "i-new",
            name: p.name,
            groupName: "Lazer",
            planned: p.planned ?? 0,
            actual: p.actual ?? 0,
          }),
          updatePlanItem: async (_u, p) => ({
            ok: true,
            id: p.itemId ?? "i-new",
            name: p.itemName ?? "Item",
            planned: p.planned ?? 0,
            actual: p.actual ?? 0,
          }),
          markPlanItemPaid: async (_u, p) => ({
            ok: true,
            id: p.itemId ?? "i-new",
            name: p.itemName ?? "Item",
            paid: p.paid ?? true,
          }),
          deletePlanItem: async () => ({ ok: true, id: "i-new", name: "Item" }),
          deletePlanGroup: async () => ({ ok: true, id: "g-new", name: "Grupo" }),
          addPlanIncome: async (_u, p) => ({
            ok: true,
            id: "inc-new",
            description: p.description ?? "Renda",
            amount: p.amount,
            totalSalary: p.amount,
          }),
        },
      },
    );
    expect(createConfirmed.ok).toBe(true);
    expect(createConfirmed.card?.kind).toBe("plan_action");
    expect(createConfirmed.output).toContain("Netflix");
  });
});
