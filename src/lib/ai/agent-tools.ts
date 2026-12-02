import { z } from "zod";
import type { AgentAction, AgentCard } from "@/lib/ai/agent-sse";
import type { ToolDef } from "@/lib/ai/llm";
import { firstName, redactNames, redactPii } from "@/lib/ai/pii";
import { TOOL_RISK as BOT_TOOL_RISK, type ToolRisk } from "@/lib/ai/tools";

export const TOOL_RISK: Record<string, ToolRisk> = {
  ...BOT_TOOL_RISK,
  load_user_snapshot: "read",
  project_goal: "read",
  fetch_market_rates: "read",
  fetch_yahoo_quote: "read",
  finance_calc: "read",
  read_plan_month: "read",
  search_knowledge: "read",
  open_app_screen: "redirect_only",
  move_money: "redirect_only",
  create_plan_group: "write_confirm",
  create_plan_item: "write_confirm",
  update_plan_item: "write_confirm",
  mark_plan_item_paid: "write_confirm",
  delete_plan_item: "write_confirm",
  delete_plan_group: "write_confirm",
  add_plan_income: "write_confirm",
};
import { compound } from "@/lib/genie/answer";
import { financeAnswer } from "@/lib/genie/finance-answer";
import type { Product } from "@/lib/finance-calc";
import { conservativeGoal, projectGoal } from "@/lib/goal-projection";
import { FALLBACK_CDI } from "@/lib/investment-rates";
import { fetchYahooQuote, TICKER_RE, type MarketQuote } from "@/lib/market-quotes";
import { fetchMarketRates, type MarketRates } from "@/lib/market-research";
import { getMonthIncomes } from "@/lib/plan-income";
import { ensurePlanGroupSchema } from "@/lib/plan-groups";
import sql from "@/lib/db";
import { getCachedSnapshot, type UserSnapshot } from "@/lib/server/portfolio-snapshot";
import {
  addPlanIncomeForUser,
  createPlanGroupForUser,
  createPlanItemForUser,
  deletePlanGroupForUser,
  deletePlanItemForUser,
  markPlanItemPaidForUser,
  updatePlanItemForUser,
} from "@/lib/server/plan-agent-actions";
import { searchKnowledgeBase } from "@/lib/ai/knowledge-rag";

const PRODUTOS = ["cdb", "lci", "lca", "tesouro", "poupanca", "lc", "rdb", "debenture"] as const;

export const AGENT_TOOL_DEFS: ToolDef[] = [
  {
    name: "load_user_snapshot",
    description:
      "Carrega o resumo atual da carteira do usuário (patrimônio, reserva, contas, ações/FIIs, alertas e meta de renda) sem expor dados pessoais.",
    input_schema: { type: "object", properties: {} },
  },
  {
    name: "project_goal",
    description:
      "Projeta em quantos meses o usuário atinge a meta de renda mensal desejada e quanto precisa aportar para cumprir um prazo.",
    input_schema: {
      type: "object",
      properties: {
        meta_renda_mensal: { type: "number", description: "Renda mensal desejada em reais (ex.: 5000)." },
        patrimonio: { type: "number", description: "Patrimônio atual em reais." },
        aporte_mensal: { type: "number", description: "Aporte mensal em reais." },
        retorno_anual_pct: { type: "number", description: "Retorno nominal anual esperado em % (ex.: 11.5)." },
        ipca_anual_pct: { type: "number", description: "Inflação anual esperada em % (ex.: 4.5)." },
        prazo_ano: { type: "integer", description: "Ano-alvo opcional (ex.: 2032)." },
      },
      required: ["meta_renda_mensal", "patrimonio", "aporte_mensal", "retorno_anual_pct", "ipca_anual_pct"],
    },
  },
  {
    name: "fetch_market_rates",
    description: "Consulta Selic, CDI, IPCA 12m e projeções Focus oficiais do Banco Central.",
    input_schema: { type: "object", properties: {} },
  },
  {
    name: "fetch_yahoo_quote",
    description: "Consulta preço, dividend yield 12m e variação do dia de um ticker da B3 (ex.: PETR4, MXRF11).",
    input_schema: {
      type: "object",
      properties: {
        ticker: { type: "string", description: "Ticker da B3 (4 a 7 caracteres, ex.: MXRF11, VALE3)." },
      },
      required: ["ticker"],
    },
  },
  {
    name: "finance_calc",
    description:
      "Calculadora determinística do Muvo para rendimentos (dias ou meses), comparação entre produtos e juros compostos mensais.",
    input_schema: {
      type: "object",
      properties: {
        modo: {
          type: "string",
          enum: ["dayYield", "netYield", "compareYield", "compound"],
          description: "Tipo de conta financeira.",
        },
        valor: { type: "number", description: "Valor principal ou inicial em reais." },
        aporte_mensal: { type: "number", description: "Aporte mensal para juros compostos (modo compound)." },
        produto: { type: "string", enum: [...PRODUTOS] },
        percentual_cdi: { type: "number", description: "Percentual do CDI (ex.: 100)." },
        taxa_anual: { type: "number", description: "Taxa anual prefixada em % (ex.: 12)." },
        dias: { type: "integer", description: "Prazo em dias corridos (modo dayYield)." },
        meses: { type: "integer", description: "Prazo em meses (modos netYield, compareYield ou compound)." },
        produto_b: { type: "string", enum: [...PRODUTOS], description: "Segundo produto para comparar (modo compareYield)." },
        percentual_cdi_b: { type: "number", description: "Percentual do CDI do segundo produto (modo compareYield)." },
      },
      required: ["modo"],
    },
  },
  {
    name: "read_plan_month",
    description:
      "Lê os grupos, itens planejados/pagos, receitas e sobra do planejamento mensal do usuário (somente leitura).",
    input_schema: {
      type: "object",
      properties: {
        mes: { type: "string", description: "Mês no formato YYYY-MM. Se omitido, usa o mês atual." },
      },
    },
  },
  {
    name: "search_knowledge",
    description:
      "Consulta a base de conhecimento curada do Muvo (ajuda do app, educação financeira e tributação BR) com fonte e data de atualização.",
    input_schema: {
      type: "object",
      properties: {
        pergunta: { type: "string", description: "Tema ou dúvida a pesquisar (ex.: FGC, IR de ações, cancelamento Muvo)." },
        categoria: {
          type: "string",
          enum: ["ajuda_muvo", "educacao_financeira", "tributacao_br"],
          description: "Filtro opcional de categoria.",
        },
      },
      required: ["pergunta"],
    },
  },
  {
    name: "open_app_screen",
    description:
      "Gera atalho seguro para abrir uma tela do Muvo (o robô nunca movimenta dinheiro diretamente).",
    input_schema: {
      type: "object",
      properties: {
        tela: {
          type: "string",
          enum: ["investimentos", "metas", "planejamento", "resgate", "aporte"],
        },
        motivo: { type: "string", description: "Motivo curto do redirecionamento." },
      },
      required: ["tela"],
    },
  },
  {
    name: "create_plan_group",
    description: "Cria um ou mais grupos de orçamento no planejamento mensal (exige confirmação do usuário).",
    input_schema: {
      type: "object",
      properties: {
        nomes: { type: "array", items: { type: "string" }, description: "Nomes dos grupos." },
      },
      required: ["nomes"],
    },
  },
  {
    name: "create_plan_item",
    description: "Cria um item planejado ou já gasto no planejamento do mês (exige confirmação do usuário).",
    input_schema: {
      type: "object",
      properties: {
        mes: { type: "string", description: "Mês YYYY-MM." },
        grupo: { type: "string", description: "Nome do grupo (ex.: Moradia, Lazer)." },
        nome: { type: "string", description: "Nome do item." },
        tipo: { type: "string", enum: ["fixo", "variavel"] },
        planejado: { type: "number", description: "Valor planejado em reais." },
        gasto_real: { type: "number", description: "Valor já gasto em reais (opcional)." },
        pago: { type: "boolean", description: "Se já está pago." },
      },
      required: ["nome", "planejado"],
    },
  },
  {
    name: "update_plan_item",
    description: "Atualiza o valor planejado ou gasto real de um item existente no planejamento (exige confirmação).",
    input_schema: {
      type: "object",
      properties: {
        mes: { type: "string" },
        item_id: { type: "string" },
        nome: { type: "string" },
        grupo: { type: "string" },
        planejado: { type: "number" },
        gasto_real: { type: "number" },
        somar_gasto: { type: "number", description: "Valor adicional a somar no gasto real atual." },
        pago: { type: "boolean" },
      },
    },
  },
  {
    name: "mark_plan_item_paid",
    description: "Marca ou desmarca um item do planejamento como pago (exige confirmação).",
    input_schema: {
      type: "object",
      properties: {
        mes: { type: "string" },
        item_id: { type: "string" },
        nome: { type: "string" },
        pago: { type: "boolean" },
        gasto_real: { type: "number" },
      },
    },
  },
  {
    name: "delete_plan_item",
    description: "Remove um item do planejamento mensal (exige confirmação).",
    input_schema: {
      type: "object",
      properties: {
        mes: { type: "string" },
        item_id: { type: "string" },
        nome: { type: "string" },
      },
    },
  },
  {
    name: "delete_plan_group",
    description: "Remove um grupo inteiro e seus itens do planejamento (exige confirmação).",
    input_schema: {
      type: "object",
      properties: {
        grupo_id: { type: "string" },
        nome: { type: "string" },
      },
    },
  },
  {
    name: "add_plan_income",
    description: "Adiciona uma receita/entrada no mês do planejamento (exige confirmação).",
    input_schema: {
      type: "object",
      properties: {
        mes: { type: "string" },
        descricao: { type: "string" },
        valor: { type: "number" },
      },
      required: ["valor"],
    },
  },
];

export type PlanMonthData = {
  month: string;
  groups: { id: string; name: string }[];
  items: { id: string; name: string; groupId: string; type: string; planned: number; actual: number; paid: boolean }[];
  incomes: { id: string; description: string; amount: number }[];
};

export type PlanMutationHandlers = {
  createPlanGroup?: typeof createPlanGroupForUser;
  createPlanItem?: typeof createPlanItemForUser;
  updatePlanItem?: typeof updatePlanItemForUser;
  markPlanItemPaid?: typeof markPlanItemPaidForUser;
  deletePlanItem?: typeof deletePlanItemForUser;
  deletePlanGroup?: typeof deletePlanGroupForUser;
  addPlanIncome?: typeof addPlanIncomeForUser;
};

export type AgentToolContext = {
  userId: string;
  fullName?: string;
  confirmed?: boolean;
  loadUserSnapshot?: (userId: string) => Promise<UserSnapshot>;
  fetchMarketRates?: () => Promise<MarketRates>;
  fetchYahooQuote?: (ticker: string) => Promise<MarketQuote | null>;
  readPlanMonth?: (userId: string, month: string) => Promise<PlanMonthData>;
  planMutations?: PlanMutationHandlers;
};

export type AgentToolExecution = {
  output: string;
  ok: boolean;
  risk: ToolRisk;
  blocked?: boolean;
  requiresConfirmation?: boolean;
  card?: AgentCard;
  action?: AgentAction;
};

const ProjectGoalArgs = z.object({
  meta_renda_mensal: z.number().positive().max(10_000_000),
  patrimonio: z.number().min(0).max(1_000_000_000),
  aporte_mensal: z.number().min(0).max(10_000_000),
  retorno_anual_pct: z.number().min(0).max(100),
  ipca_anual_pct: z.number().min(0).max(50),
  prazo_ano: z.number().int().min(2025).max(2125).optional(),
});

const QuoteArgs = z.object({
  ticker: z.string().trim().min(4).max(8),
});

const FinanceCalcArgs = z.object({
  modo: z.enum(["dayYield", "netYield", "compareYield", "compound"]),
  valor: z.number().min(0).max(1_000_000_000).optional(),
  aporte_mensal: z.number().min(0).max(100_000_000).optional(),
  produto: z.enum(PRODUTOS).optional(),
  percentual_cdi: z.number().min(0).max(300).optional(),
  taxa_anual: z.number().min(0).max(100).optional(),
  dias: z.number().int().min(1).max(720).optional(),
  meses: z.number().int().min(1).max(600).optional(),
  produto_b: z.enum(PRODUTOS).optional(),
  percentual_cdi_b: z.number().min(0).max(300).optional(),
});

const ReadPlanArgs = z.object({
  mes: z.string().regex(/^\d{4}-\d{2}$/).optional(),
});

const SearchKnowledgeArgs = z.object({
  pergunta: z.string().trim().min(2).max(400),
  categoria: z.enum(["ajuda_muvo", "educacao_financeira", "tributacao_br"]).optional(),
});

const OpenScreenArgs = z.object({
  tela: z.enum(["investimentos", "metas", "planejamento", "resgate", "aporte"]),
  motivo: z.string().max(160).optional(),
});

const CreatePlanGroupArgs = z.object({
  nomes: z.array(z.string().trim().min(1).max(60)).min(1).max(10),
});

const CreatePlanItemArgs = z.object({
  mes: z.string().regex(/^\d{4}-\d{2}$/).optional(),
  grupo: z.string().trim().min(1).max(60).optional(),
  nome: z.string().trim().min(1).max(120),
  tipo: z.enum(["fixo", "variavel"]).optional(),
  planejado: z.number().min(0).max(1_000_000_000),
  gasto_real: z.number().min(0).max(1_000_000_000).optional(),
  pago: z.boolean().optional(),
});

const UpdatePlanItemArgs = z.object({
  mes: z.string().regex(/^\d{4}-\d{2}$/).optional(),
  item_id: z.string().trim().min(1).optional(),
  nome: z.string().trim().min(1).max(120).optional(),
  grupo: z.string().trim().min(1).max(60).optional(),
  planejado: z.number().min(0).max(1_000_000_000).optional(),
  gasto_real: z.number().min(0).max(1_000_000_000).optional(),
  somar_gasto: z.number().min(0).max(1_000_000_000).optional(),
  pago: z.boolean().optional(),
});

const MarkPlanItemPaidArgs = z.object({
  mes: z.string().regex(/^\d{4}-\d{2}$/).optional(),
  item_id: z.string().trim().min(1).optional(),
  nome: z.string().trim().min(1).max(120).optional(),
  pago: z.boolean().optional(),
  gasto_real: z.number().min(0).max(1_000_000_000).optional(),
});

const DeletePlanItemArgs = z.object({
  mes: z.string().regex(/^\d{4}-\d{2}$/).optional(),
  item_id: z.string().trim().min(1).optional(),
  nome: z.string().trim().min(1).max(120).optional(),
});

const DeletePlanGroupArgs = z.object({
  grupo_id: z.string().trim().min(1).optional(),
  nome: z.string().trim().min(1).max(60).optional(),
});

const AddPlanIncomeArgs = z.object({
  mes: z.string().regex(/^\d{4}-\d{2}$/).optional(),
  descricao: z.string().trim().min(1).max(80).optional(),
  valor: z.number().positive().max(1_000_000_000),
});

const SCREEN_HREF: Record<z.infer<typeof OpenScreenArgs>["tela"], { href: string; label: string }> = {
  investimentos: { href: "/investimentos", label: "Abrir Investimentos" },
  metas: { href: "/metas", label: "Abrir Metas" },
  planejamento: { href: "/planejamento", label: "Abrir Planejamento" },
  resgate: { href: "/investimentos", label: "Ir para Investimentos (resgate manual)" },
  aporte: { href: "/investimentos", label: "Ir para Investimentos (novo aporte)" },
};

function sanitizeStringFields(value: unknown, fullName?: string): unknown {
  if (typeof value === "string") {
    return redactPii(redactNames(value, fullName));
  }
  if (Array.isArray(value)) {
    return value.map((item) => sanitizeStringFields(item, fullName));
  }
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      out[k] = sanitizeStringFields(v, fullName);
    }
    return out;
  }
  return value;
}

function serializeSafe(payload: unknown, fullName?: string): string {
  return redactPii(redactNames(JSON.stringify(payload), fullName));
}

async function defaultReadPlanMonth(userId: string, month: string): Promise<PlanMonthData> {
  await ensurePlanGroupSchema();
  const [groupRows, itemRows, incomes] = await Promise.all([
    sql`SELECT id, name FROM plan_groups WHERE user_id = ${userId} ORDER BY created_at`,
    sql`SELECT id, name, group_id, type, planned, actual, paid FROM plan_items WHERE user_id = ${userId} AND month = ${month} ORDER BY created_at`,
    getMonthIncomes(userId, month),
  ]);
  return {
    month,
    groups: groupRows.map((g) => ({ id: String(g.id), name: String(g.name) })),
    items: itemRows.map((i) => ({
      id: String(i.id),
      name: String(i.name),
      groupId: String(i.group_id),
      type: String(i.type),
      planned: Number(i.planned ?? 0),
      actual: Number(i.actual ?? 0),
      paid: Boolean(i.paid),
    })),
    incomes,
  };
}

function summarizeSnapshotSafe(s: UserSnapshot) {
  const patrimonioTotal = Math.round((s.accounts.reduce((acc, a) => acc + a.saldo, 0) + s.stocks.reduce((acc, st) => acc + st.valorAtual, 0)) * 100) / 100;
  return {
    primeiro_nome: firstName(s.nome) || null,
    perfil_risco: s.profile,
    perfil_definido: s.profileDefinido,
    patrimonio_total: patrimonioTotal,
    saldo_em_conta: s.saldoEmConta,
    meta_renda_mensal: s.metaRenda,
    aporte_mensal: s.aporte,
    aporte_origem: s.aporteOrigem,
    gasto_mensal_medio: s.gastoMensal,
    taxas_referencia: {
      cdi_anual: s.rates.cdiAnual,
      selic_anual: s.rates.selicAnual,
      ipca_12m: s.rates.ipca12m ?? null,
      fonte: s.rates.source,
      atualizado_em: s.rates.updatedAt,
    },
    contas: s.accounts.map((a) => ({
      nome: a.nome,
      grupo: a.grupo,
      saldo: a.saldo,
      turbo: a.turbo,
      taxa: a.taxa,
    })),
    bolsa: s.stocks.map((st) => ({
      ticker: st.ticker,
      tipo: st.tipo,
      quantidade: st.quantidade,
      preco_atual: st.precoAtual,
      valor_atual: st.valorAtual,
      resultado: st.resultado,
      resultado_pct: st.resultadoPct,
    })),
    alertas: s.alerts.map((al) => ({
      nivel: al.nivel,
      titulo: al.titulo,
      detalhe: al.detalhe,
    })),
    meta_projecao: s.goal,
    gerado_em: s.geradoEm,
  };
}

/**
 * Executa qualquer ferramenta tipada do agente aplicando:
 * 1) Matriz de autonomia (`TOOL_RISK`) no código do servidor.
 * 2) Validação Zod dos parâmetros.
 * 3) Sanitização de PII na entrada e na saída (`redactPii` + `redactNames`).
 */
export async function executeAgentTool(
  name: string,
  rawArgs: unknown,
  ctx: AgentToolContext,
): Promise<AgentToolExecution> {
  const risk = TOOL_RISK[name];
  if (!risk) {
    return {
      ok: false,
      risk: "read",
      blocked: true,
      output: serializeSafe({ erro: `Ferramenta desconhecida: ${name}` }, ctx.fullName),
    };
  }

  if (name === "move_money") {
    return {
      ok: false,
      risk: "redirect_only",
      blocked: true,
      output: serializeSafe(
        {
          erro: "O Muvo nunca movimenta dinheiro, aplica, resgata ou transfere valores. Redirecione o usuário para a tela do app.",
          tela_sugerida: "/investimentos",
        },
        ctx.fullName,
      ),
      action: { label: "Abrir Investimentos", kind: "navigate", href: "/investimentos" },
    };
  }

  if (risk === "write_confirm" && !ctx.confirmed) {
    return {
      ok: false,
      risk,
      blocked: true,
      requiresConfirmation: true,
      output: serializeSafe(
        {
          erro: "Ação exige confirmação explícita do usuário antes de executar.",
          ferramenta: name,
        },
        ctx.fullName,
      ),
    };
  }

  const cleanArgs = sanitizeStringFields(
    rawArgs && typeof rawArgs === "object" ? rawArgs : {},
    ctx.fullName,
  );

  const loadRates = ctx.fetchMarketRates ?? fetchMarketRates;
  const loadSnapshot = ctx.loadUserSnapshot ?? getCachedSnapshot;
  const loadQuote = ctx.fetchYahooQuote ?? ((ticker: string) => fetchYahooQuote(ticker));
  const loadPlan = ctx.readPlanMonth ?? defaultReadPlanMonth;

  if (name === "load_user_snapshot") {
    const snap = await loadSnapshot(ctx.userId);
    return {
      ok: true,
      risk,
      output: serializeSafe(summarizeSnapshotSafe(snap), ctx.fullName),
    };
  }

  if (name === "project_goal") {
    const parsed = ProjectGoalArgs.safeParse(cleanArgs);
    if (!parsed.success) {
      return {
        ok: false,
        risk,
        output: serializeSafe({ erro: "Parâmetros inválidos para projeção de meta." }, ctx.fullName),
      };
    }
    const proj = projectGoal({
      metaRendaMensal: parsed.data.meta_renda_mensal,
      patrimonio: parsed.data.patrimonio,
      aporteMensal: parsed.data.aporte_mensal,
      retornoAnualPct: parsed.data.retorno_anual_pct,
      ipcaAnualPct: parsed.data.ipca_anual_pct,
      prazoAno: parsed.data.prazo_ano ?? null,
    });
    if (!proj) {
      return {
        ok: false,
        risk,
        output: serializeSafe({ erro: "Não foi possível projetar a meta com os valores informados." }, ctx.fullName),
      };
    }
    const rates = await loadRates().catch(() => null);
    const cdi = rates?.cdiAnual ?? FALLBACK_CDI;
    const conservador = conservativeGoal(proj, cdi);
    return {
      ok: true,
      risk,
      output: serializeSafe({ projecao: proj, cenario_conservador_cdi: conservador }, ctx.fullName),
    };
  }

  if (name === "fetch_market_rates") {
    const rates = await loadRates();
    return {
      ok: true,
      risk,
      output: serializeSafe(rates, ctx.fullName),
      card: {
        id: `rates-${Date.now()}`,
        kind: "market",
        title: "Taxas oficiais de referência",
        value: `CDI ${rates.cdiAnual.toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}% a.a.`,
        lines: [
          {
            label: "Selic meta",
            value: `${rates.selicAnual.toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}% a.a.`,
          },
          ...(rates.ipca12m != null
            ? [
                {
                  label: "IPCA 12m",
                  value: `${rates.ipca12m.toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}%`,
                },
              ]
            : []),
        ],
        note: `Fonte: ${rates.source === "bcb" ? "Banco Central" : "referência local"}`,
      },
    };
  }

  if (name === "fetch_yahoo_quote") {
    const parsed = QuoteArgs.safeParse(cleanArgs);
    if (!parsed.success) {
      return {
        ok: false,
        risk,
        output: serializeSafe({ erro: "Informe um ticker válido da B3 (ex.: MXRF11)." }, ctx.fullName),
      };
    }
    const ticker = parsed.data.ticker.toUpperCase().replace(/\.SA$/, "");
    if (!TICKER_RE.test(ticker)) {
      return {
        ok: false,
        risk,
        output: serializeSafe({ erro: `Ticker inválido: ${ticker}` }, ctx.fullName),
      };
    }
    const quote = await loadQuote(ticker);
    if (!quote) {
      return {
        ok: false,
        risk,
        output: serializeSafe(
          { erro: `Cotação indisponível no momento para ${ticker}.`, ticker },
          ctx.fullName,
        ),
      };
    }
    return {
      ok: true,
      risk,
      output: serializeSafe(
        {
          ...quote,
          fonte: "Yahoo Finance (~15 min de atraso na B3)",
          atualizado_em: quote.time ? new Date(quote.time).toISOString() : null,
        },
        ctx.fullName,
      ),
    };
  }

  if (name === "finance_calc") {
    const parsed = FinanceCalcArgs.safeParse(cleanArgs);
    if (!parsed.success) {
      return {
        ok: false,
        risk,
        output: serializeSafe({ erro: "Parâmetros inválidos para o cálculo financeiro." }, ctx.fullName),
      };
    }
    const rates = await loadRates().catch(() => null);
    const cdi = rates?.cdiAnual ?? FALLBACK_CDI;
    const d = parsed.data;
    const prodA: Product = d.produto ?? "cdb";

    if (d.modo === "dayYield") {
      if (!d.valor || d.valor <= 0 || !d.dias) {
        return { ok: false, risk, output: serializeSafe({ erro: "Informe valor e dias." }, ctx.fullName) };
      }
      const ans = financeAnswer(
        {
          kind: "dayYield",
          amount: d.valor,
          product: prodA,
          pct: d.taxa_anual != null ? null : (d.percentual_cdi ?? 100),
          rateYear: d.taxa_anual ?? null,
          days: d.dias,
          businessDays: null,
          mil: false,
        },
        cdi,
        null,
      );
      return {
        ok: true,
        risk,
        output: serializeSafe(ans, ctx.fullName),
        card: {
          id: `calc-${Date.now()}`,
          kind: "simulation",
          title: ans.title,
          value: ans.value,
          lines: ans.lines?.map((l) => ({ label: l.label, value: l.value })),
          note: ans.note,
        },
      };
    }

    if (d.modo === "netYield") {
      if (!d.valor || d.valor <= 0 || !d.meses) {
        return { ok: false, risk, output: serializeSafe({ erro: "Informe valor e meses." }, ctx.fullName) };
      }
      const ans = financeAnswer(
        {
          kind: "netYield",
          amount: d.valor,
          product: prodA,
          pct: d.taxa_anual != null ? null : (d.percentual_cdi ?? 100),
          rateYear: d.taxa_anual ?? null,
          months: d.meses,
        },
        cdi,
        null,
      );
      return {
        ok: true,
        risk,
        output: serializeSafe(ans, ctx.fullName),
        card: {
          id: `calc-${Date.now()}`,
          kind: "simulation",
          title: ans.title,
          value: ans.value,
          lines: ans.lines?.map((l) => ({ label: l.label, value: l.value })),
          note: ans.note,
        },
      };
    }

    if (d.modo === "compareYield") {
      const months = d.meses ?? 12;
      const ans = financeAnswer(
        {
          kind: "compareYield",
          months,
          options: [
            { product: prodA, pct: d.percentual_cdi ?? 100 },
            { product: d.produto_b ?? "lci", pct: d.percentual_cdi_b ?? 90 },
          ],
        },
        cdi,
        null,
      );
      return {
        ok: true,
        risk,
        output: serializeSafe(ans, ctx.fullName),
        card: {
          id: `calc-${Date.now()}`,
          kind: "simulation",
          title: ans.title,
          value: ans.value,
          lines: ans.lines?.map((l) => ({ label: l.label, value: l.value })),
          note: ans.note,
        },
      };
    }

    const months = d.meses ?? 12;
    const initial = d.valor ?? 0;
    const monthly = d.aporte_mensal ?? 0;
    if (initial <= 0 && monthly <= 0) {
      return { ok: false, risk, output: serializeSafe({ erro: "Informe valor inicial ou aporte mensal." }, ctx.fullName) };
    }
    const annualPct = d.taxa_anual ?? ((d.percentual_cdi ?? 100) / 100) * cdi;
    const rMonth = Math.pow(1 + annualPct / 100, 1 / 12) - 1;
    const sim = compound(initial, monthly, rMonth, months);
    return {
      ok: true,
      risk,
      output: serializeSafe(
        {
          meses: months,
          taxa_anual_pct: Math.round(annualPct * 100) / 100,
          valor_final_bruto: Math.round(sim.fv * 100) / 100,
          total_investido: Math.round(sim.invested * 100) / 100,
          juros_brutos: Math.round(sim.interest * 100) / 100,
          premissa: d.taxa_anual != null ? `${d.taxa_anual}% a.a.` : `${d.percentual_cdi ?? 100}% do CDI (${cdi}% a.a.)`,
        },
        ctx.fullName,
      ),
    };
  }

  if (name === "read_plan_month") {
    const parsed = ReadPlanArgs.safeParse(cleanArgs);
    if (!parsed.success) {
      return { ok: false, risk, output: serializeSafe({ erro: "Mês inválido. Use YYYY-MM." }, ctx.fullName) };
    }
    const month = parsed.data.mes ?? new Date().toISOString().slice(0, 7);
    const data = await loadPlan(ctx.userId, month);
    const groupById = new Map(data.groups.map((g) => [g.id, g.name]));
    const rendaTotal = data.incomes.reduce((s, i) => s + i.amount, 0);
    const planejadoTotal = data.items.reduce((s, i) => s + i.planned, 0);
    const pagoTotal = data.items.reduce((s, i) => s + i.actual, 0);

    return {
      ok: true,
      risk,
      output: serializeSafe(
        {
          mes: data.month,
          renda_total: Math.round(rendaTotal * 100) / 100,
          planejado_total: Math.round(planejadoTotal * 100) / 100,
          pago_total: Math.round(pagoTotal * 100) / 100,
          sobra_planejada: Math.round((rendaTotal - planejadoTotal) * 100) / 100,
          sobra_real: Math.round((rendaTotal - pagoTotal) * 100) / 100,
          receitas: data.incomes.map((i) => ({
            descricao: i.description,
            valor: i.amount,
          })),
          itens: data.items.map((i) => ({
            nome: i.name,
            grupo: groupById.get(i.groupId) ?? "Sem grupo",
            tipo: i.type,
            planejado: i.planned,
            pago_real: i.actual,
            pago: i.paid,
          })),
        },
        ctx.fullName,
      ),
    };
  }

  if (name === "open_app_screen") {
    const parsed = OpenScreenArgs.safeParse(cleanArgs);
    if (!parsed.success) {
      return { ok: false, risk, output: serializeSafe({ erro: "Tela inválida." }, ctx.fullName) };
    }
    const target = SCREEN_HREF[parsed.data.tela];
    return {
      ok: true,
      risk: "redirect_only",
      output: serializeSafe(
        {
          acao: "abrir_tela",
          href: target.href,
          label: target.label,
          motivo: parsed.data.motivo ?? null,
          aviso: "O Muvo não movimenta dinheiro automaticamente; o usuário conclui na tela.",
        },
        ctx.fullName,
      ),
      action: { label: target.label, kind: "navigate", href: target.href },
    };
  }

  if (name === "search_knowledge") {
    const parsed = SearchKnowledgeArgs.safeParse(cleanArgs);
    if (!parsed.success) {
      return { ok: false, risk, output: serializeSafe({ erro: "Informe a pergunta para busca." }, ctx.fullName) };
    }
    const res = await searchKnowledgeBase(parsed.data.pergunta, {
      category: parsed.data.categoria,
      limit: 3,
    });
    return {
      ok: true,
      risk,
      output: serializeSafe(
        {
          backend: res.backend,
          resultados: res.hits.map((h) => ({
            documento_id: h.documentId,
            titulo: h.title,
            secao: h.heading,
            categoria: h.category,
            trecho: h.snippet,
            citacao: h.citationLabel,
            atualizado_em: h.updatedAt,
          })),
        },
        ctx.fullName,
      ),
    };
  }

  const fmtBrl = (v: number) => v.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });

  if (name === "create_plan_group") {
    const parsed = CreatePlanGroupArgs.safeParse(cleanArgs);
    if (!parsed.success) return { ok: false, risk, output: serializeSafe({ erro: "Informe os nomes dos grupos." }, ctx.fullName) };
    const fn = ctx.planMutations?.createPlanGroup ?? createPlanGroupForUser;
    const res = await fn(ctx.userId, parsed.data.nomes);
    return {
      ok: true,
      risk,
      output: serializeSafe(res, ctx.fullName),
      card: {
        id: `plan-group-${Date.now()}`,
        kind: "plan_action",
        title: "Grupo(s) no planejamento",
        lines: [
          ...(res.created.length ? [{ label: "Criados", value: res.created.map((c) => c.name).join(", ") }] : []),
          ...(res.skipped.length ? [{ label: "Já existiam", value: res.skipped.join(", ") }] : []),
        ],
      },
    };
  }

  if (name === "create_plan_item") {
    const parsed = CreatePlanItemArgs.safeParse(cleanArgs);
    if (!parsed.success) return { ok: false, risk, output: serializeSafe({ erro: "Parâmetros inválidos para criar item." }, ctx.fullName) };
    const fn = ctx.planMutations?.createPlanItem ?? createPlanItemForUser;
    const res = await fn(ctx.userId, {
      month: parsed.data.mes,
      groupName: parsed.data.grupo,
      name: parsed.data.nome,
      type: parsed.data.tipo,
      planned: parsed.data.planejado,
      actual: parsed.data.gasto_real,
      paid: parsed.data.pago,
    });
    if (!res.ok) return { ok: false, risk, output: serializeSafe({ erro: res.error }, ctx.fullName) };
    return {
      ok: true,
      risk,
      output: serializeSafe(res, ctx.fullName),
      card: {
        id: `plan-item-${res.id}`,
        kind: "plan_action",
        title: "Item criado no planejamento",
        value: fmtBrl(res.planned),
        lines: [
          { label: "Item", value: res.name },
          { label: "Grupo", value: res.groupName },
          ...(res.actual > 0 ? [{ label: "Gasto real", value: fmtBrl(res.actual) }] : []),
        ],
      },
    };
  }

  if (name === "update_plan_item") {
    const parsed = UpdatePlanItemArgs.safeParse(cleanArgs);
    if (!parsed.success) return { ok: false, risk, output: serializeSafe({ erro: "Parâmetros inválidos para atualizar item." }, ctx.fullName) };
    const fn = ctx.planMutations?.updatePlanItem ?? updatePlanItemForUser;
    const res = await fn(ctx.userId, {
      month: parsed.data.mes,
      itemId: parsed.data.item_id,
      itemName: parsed.data.nome,
      groupName: parsed.data.grupo,
      planned: parsed.data.planejado,
      actual: parsed.data.gasto_real,
      addActual: parsed.data.somar_gasto,
      paid: parsed.data.pago,
    });
    if (!res.ok) return { ok: false, risk, output: serializeSafe({ erro: res.error }, ctx.fullName) };
    return {
      ok: true,
      risk,
      output: serializeSafe(res, ctx.fullName),
      card: {
        id: `plan-upd-${res.id}`,
        kind: "plan_action",
        title: "Item atualizado",
        value: fmtBrl(res.actual || res.planned),
        lines: [
          { label: "Item", value: res.name },
          { label: "Planejado", value: fmtBrl(res.planned) },
          { label: "Gasto real", value: fmtBrl(res.actual) },
        ],
      },
    };
  }

  if (name === "mark_plan_item_paid") {
    const parsed = MarkPlanItemPaidArgs.safeParse(cleanArgs);
    if (!parsed.success) return { ok: false, risk, output: serializeSafe({ erro: "Parâmetros inválidos para marcar como pago." }, ctx.fullName) };
    const fn = ctx.planMutations?.markPlanItemPaid ?? markPlanItemPaidForUser;
    const res = await fn(ctx.userId, {
      month: parsed.data.mes,
      itemId: parsed.data.item_id,
      itemName: parsed.data.nome,
      paid: parsed.data.pago ?? true,
      actual: parsed.data.gasto_real,
    });
    if (!res.ok) return { ok: false, risk, output: serializeSafe({ erro: res.error }, ctx.fullName) };
    return {
      ok: true,
      risk,
      output: serializeSafe(res, ctx.fullName),
      card: {
        id: `plan-paid-${res.id}`,
        kind: "plan_action",
        title: res.paid ? "Marcado como pago" : "Marcado como pendente",
        lines: [{ label: "Item", value: res.name }],
      },
    };
  }

  if (name === "delete_plan_item") {
    const parsed = DeletePlanItemArgs.safeParse(cleanArgs);
    if (!parsed.success) return { ok: false, risk, output: serializeSafe({ erro: "Parâmetros inválidos para excluir item." }, ctx.fullName) };
    const fn = ctx.planMutations?.deletePlanItem ?? deletePlanItemForUser;
    const res = await fn(ctx.userId, {
      month: parsed.data.mes,
      itemId: parsed.data.item_id,
      itemName: parsed.data.nome,
    });
    if (!res.ok) return { ok: false, risk, output: serializeSafe({ erro: res.error }, ctx.fullName) };
    return {
      ok: true,
      risk,
      output: serializeSafe(res, ctx.fullName),
      card: {
        id: `plan-del-${res.id}`,
        kind: "plan_action",
        title: "Item removido",
        lines: [{ label: "Item", value: res.name }],
      },
    };
  }

  if (name === "delete_plan_group") {
    const parsed = DeletePlanGroupArgs.safeParse(cleanArgs);
    if (!parsed.success) return { ok: false, risk, output: serializeSafe({ erro: "Parâmetros inválidos para excluir grupo." }, ctx.fullName) };
    const fn = ctx.planMutations?.deletePlanGroup ?? deletePlanGroupForUser;
    const res = await fn(ctx.userId, {
      groupId: parsed.data.grupo_id,
      groupName: parsed.data.nome,
    });
    if (!res.ok) return { ok: false, risk, output: serializeSafe({ erro: res.error }, ctx.fullName) };
    return {
      ok: true,
      risk,
      output: serializeSafe(res, ctx.fullName),
      card: {
        id: `plan-delg-${res.id}`,
        kind: "plan_action",
        title: "Grupo removido",
        lines: [{ label: "Grupo", value: res.name }],
      },
    };
  }

  if (name === "add_plan_income") {
    const parsed = AddPlanIncomeArgs.safeParse(cleanArgs);
    if (!parsed.success) return { ok: false, risk, output: serializeSafe({ erro: "Informe um valor positivo para a receita." }, ctx.fullName) };
    const fn = ctx.planMutations?.addPlanIncome ?? addPlanIncomeForUser;
    const res = await fn(ctx.userId, {
      month: parsed.data.mes,
      description: parsed.data.descricao ?? "Receita",
      amount: parsed.data.valor,
    });
    return {
      ok: true,
      risk,
      output: serializeSafe(res, ctx.fullName),
      card: {
        id: `plan-inc-${res.id}`,
        kind: "plan_action",
        title: "Receita adicionada",
        value: fmtBrl(res.amount),
        lines: [
          { label: "Descrição", value: res.description },
          { label: "Renda total no mês", value: fmtBrl(res.totalSalary) },
        ],
      },
    };
  }

  return {
    ok: false,
    risk,
    output: serializeSafe({ erro: `Ferramenta não implementada: ${name}` }, ctx.fullName),
  };
}

export function createAgentToolRunner(ctx: AgentToolContext) {
  return {
    definitions: AGENT_TOOL_DEFS,
    riskOf: (name: string): ToolRisk | null => TOOL_RISK[name] ?? null,
    execute: async (name: string, input: unknown, opts?: { confirmed?: boolean }) => {
      const res = await executeAgentTool(name, input, {
        ...ctx,
        confirmed: opts?.confirmed ?? ctx.confirmed,
      });
      return {
        output: res.output,
        ok: res.ok,
        blocked: res.blocked,
        requiresConfirmation: res.requiresConfirmation,
        card: res.card,
        action: res.action,
      };
    },
  };
}
