/**
 * Bancada de treino dos assistentes: roda as mesmas funções de resposta das telas, sem rede nem banco,
 * com uma carteira e um mês de exemplo. Serve para conversar com o bot como uma pessoa e registrar
 * o que ele acerta ou erra. Os números do exemplo são fictícios.
 */
import { faqReply, ratesReply, type RatesLite } from "@/lib/bot-faq";
import { detectIntent, keywordIntent, profileTarget, type Intent } from "@/lib/bot-intent";
import { matchLocalPortfolio, type LocalHit } from "@/lib/bot-local";
import { alertsReply, aporteDeadlineReply, replyFor, type BotPortfolioContext } from "@/lib/bot-replies";
import { msgToMarkdown } from "@/lib/bot-markdown";
import { asksExample, findTerms, termExample, termMarkdown, type Term } from "@/lib/glossary";
import { dayYieldReply, financeReply, missingPeriodReply, withPendingPeriod, yieldMemory, type DayYield } from "@/lib/genie/local-answer";
import { answerMarkdown, answer, type GenieAnswer, type PlanSnapshot } from "@/lib/genie/answer";
import { chatTopic, investorChatText, looksLikeWebQuestion } from "@/lib/genie/chat";
import { followUp, type GenieMemory } from "@/lib/genie/context";
import { parseGenie, type GenieCommand } from "@/lib/genie/parse";
import { normalize } from "@/lib/genie/calc";
import { buildRebalancePlan } from "@/lib/rebalance";
import { localBotReply } from "@/lib/server/bot-local";
import { botContextFromSnapshot, localPortfolioHit, PORTFOLIO_INTENTS, SOBRE_CARTEIRA } from "@/lib/server/bot-portfolio";
import type { UserSnapshot } from "@/lib/server/portfolio-snapshot";

export const CDI_TREINO = 14.65;
export const TAXAS_TREINO: RatesLite = { selicAnual: 14.75, cdiAnual: 14.65, ipca12m: 4.4 };

export const CARTEIRA_TREINO: BotPortfolioContext = {
  score: 72,
  totalRendaMensal: 412,
  incomeGoal: 1000,
  grandTotal: 48250,
  emerTotal: 9000,
  insights: [],
  sources: [
    { nome: "TURBO", tipo: "TURBO", capital: 12000, rendaMensal: 118 },
    { nome: "Tesouro Selic", tipo: "Renda Fixa", capital: 9000, rendaMensal: 84 },
    { nome: "HGLG11", tipo: "FII", capital: 8200, rendaMensal: 72 },
    { nome: "MXRF11", tipo: "FII", capital: 4100, rendaMensal: 38 },
    { nome: "ITUB4", tipo: "Ação", capital: 5400, rendaMensal: 100 },
  ],
  alerts: [],
  goal: null,
  holdings: [
    { ticker: "ITUB4", kind: "Ação", value: 5400 },
    { ticker: "BBAS3", kind: "Ação", value: 2100 },
    { ticker: "HGLG11", kind: "FII", value: 8200 },
    { ticker: "MXRF11", kind: "FII", value: 4100 },
    { ticker: "IVVB11", kind: "ETF", value: 3000 },
  ],
  bolsaResultado: -320,
  hasEmergenciaCaixinha: true,
};

export const PLANO_TREINO: PlanSnapshot = {
  month: "2026-12",
  monthLabel: "dezembro de 2026",
  salary: 5773,
  today: new Date("2026-12-04T12:00:00-03:00"),
  groups: [
    { id: "g1", name: "CASA" },
    { id: "g2", name: "PAGAMENTO" },
    { id: "g3", name: "VIAGEM" },
    { id: "g4", name: "MERCADO" },
  ],
  items: [
    { id: "i1", name: "Aluguel", groupId: "g1", type: "fixo", planned: 1800, actual: 1800 },
    { id: "i2", name: "Luz", groupId: "g1", type: "fixo", planned: 180, actual: 0 },
    { id: "i3", name: "Internet", groupId: "g1", type: "fixo", planned: 120, actual: 120 },
    { id: "i4", name: "Cartão", groupId: "g2", type: "fixo", planned: 900, actual: 762.84 },
    { id: "i5", name: "Mercado", groupId: "g4", type: "variavel", planned: 900, actual: 410 },
    { id: "i6", name: "Passagem", groupId: "g3", type: "fixo", planned: 600, actual: 0 },
  ],
};

export type Turno = { fala: string; bot: string; rota: string };

/** Conversa com o Assistente Muvo (investimentos): mesma ordem de decisão da tela e de /api/bot/chat. */
export class SessaoInvestidor {
  private pendingPeriod: string | null = null;
  private lastDay: DayYield | null = null;
  private lastTerm: Term | null = null;

  constructor(private ctx: BotPortfolioContext = CARTEIRA_TREINO, private cdi = CDI_TREINO) {}

  falar(fala: string): Turno {
    const intent = detectIntent(fala);
    const t = (bot: string, rota: string): Turno => ({ fala, bot, rota });

    if (profileTarget(fala) && intent === "transicao") return t("[abre o caminho de transição de perfil, calculado no servidor]", "transicao");
    if (intent === "rebal") return t("[abre o plano de rebalanceamento, calculado no servidor]", "rebal");
    if (intent === "aporte_prazo") return t(msgToMarkdown(aporteDeadlineReply(fala, this.ctx)), "aporte_prazo");
    if (intent !== "help") return t(this.tela(intent), `intent:${intent}`);

    const hit = this.hit(fala);
    if (hit?.kind === "intent" && hit.intent === "rebal") return t("[abre o plano de rebalanceamento, calculado no servidor]", "rebal");

    const local = this.local(fala, hit);
    if (local) return t(local.text, local.rota);

    if (looksLikeWebQuestion(fala) && !/\b(?:minha|meu|meus|minhas|tenho|carteira|aportei|investi)\b/i.test(fala)) {
      return t("[sem memória aprendida: o bot pesquisaria na web e aprenderia]", "web");
    }

    const kw = keywordIntent(fala);
    if (kw === "rebal") return t("[abre o plano de rebalanceamento]", "kw:rebal");
    if (kw === "transicao" && profileTarget(fala)) return t("[abre o caminho de transição de perfil]", "kw:transicao");
    if (kw === "avisos") return t(msgToMarkdown(alertsReply(this.ctx.alerts)), "kw:avisos");
    if (kw) return t(this.tela(kw), `kw:${kw}`);
    return t(msgToMarkdown(replyFor("help", this.ctx, null)), "AJUDA (sem resposta)");
  }

  private tela(intent: Intent): string {
    if (intent === "avisos") return msgToMarkdown(alertsReply(this.ctx.alerts));
    return msgToMarkdown(replyFor(intent, this.ctx, null));
  }

  private hit(fala: string): LocalHit | null {
    return matchLocalPortfolio(fala, {
      grandTotal: this.ctx.grandTotal,
      totalRendaMensal: this.ctx.totalRendaMensal,
      incomeGoal: this.ctx.incomeGoal,
      holdings: this.ctx.holdings,
      sources: this.ctx.sources,
      alerts: this.ctx.alerts,
      bolsaResultado: this.ctx.bolsaResultado ?? null,
      hasEmergenciaCaixinha: Boolean(this.ctx.hasEmergenciaCaixinha),
    });
  }

  private local(fala: string, hit: LocalHit | null): { text: string; rota: string } | null {
    const pending = this.pendingPeriod;
    this.pendingPeriod = null;
    const full = withPendingPeriod(pending, fala);
    const prev = this.lastTerm;
    this.lastTerm = null;
    if (prev && asksExample(fala)) {
      const ex = termExample(prev);
      this.lastTerm = prev;
      return { text: ex ? `**${prev.name.replace(/\s*\(.*\)$/, "")} na prática**\n\n${ex}` : termMarkdown(prev), rota: "glossario:exemplo" };
    }
    const topic = chatTopic(fala);
    if (topic) return { text: investorChatText(topic), rota: `conversa:${topic}` };
    const faq = faqReply(fala, prev?.id ?? null) ?? ratesReply(fala, TAXAS_TREINO);
    if (faq) {
      this.lastTerm = prev;
      return { text: faq, rota: "faq" };
    }
    const byDays = dayYieldReply(full, this.cdi, this.lastDay);
    if (byDays) {
      this.lastDay = byDays.cmd;
      return { text: answerMarkdown(byDays.answer), rota: "conta:dias" };
    }
    if (hit?.kind === "text") return { text: hit.text, rota: "carteira:texto" };
    if (hit?.kind === "intent") return { text: this.tela(hit.intent), rota: `carteira:${hit.intent}` };
    const terms = findTerms(fala);
    if (terms.length) {
      this.lastTerm = terms[terms.length - 1];
      return { text: terms.map(termMarkdown).join("\n\n"), rota: `glossario:${terms.map((x) => x.id).join("+")}` };
    }
    const calc = financeReply(full, this.cdi) ?? missingPeriodReply(full);
    if (!calc) return null;
    if (missingPeriodReply(full)) this.pendingPeriod = full;
    this.lastDay = yieldMemory(full) ?? this.lastDay;
    return { text: answerMarkdown(calc), rota: "conta" };
  }
}

/** Conversa com o Muvo Gênio (planejamento): mostra o comando entendido e, quando é consulta, a resposta. */
export class SessaoGenio {
  private mem: GenieMemory = { item: null, group: null, last: null };

  constructor(private snap: PlanSnapshot = PLANO_TREINO, private cdi = CDI_TREINO) {}

  falar(fala: string): Turno {
    const groups = this.snap.groups.map((g) => g.name);
    let said = fala;
    const fu = followUp(said, this.mem);
    if (fu?.kind === "text") said = fu.text;
    if (fu && fu.kind !== "text") return { fala, bot: `[follow-up: ${fu.kind}]`, rota: `followup:${fu.kind}` };
    const cmd = parseGenie(said, groups, this.cdi);
    return { fala, ...this.executar(cmd, said) };
  }

  private executar(cmd: GenieCommand, said: string): { bot: string; rota: string } {
    switch (cmd.kind) {
      case "unknown":
        return { bot: looksLikeWebQuestion(said) ? "[pergunta geral: pesquisaria na web]" : "[NÃO ENTENDI]", rota: looksLikeWebQuestion(said) ? "web" : "unknown" };
      case "chat": {
        const a = answer(cmd, this.snap, this.cdi);
        return { bot: a ? answerMarkdown(a) : "", rota: "chat" };
      }
      case "addItems":
      case "spend":
      case "setPlanned":
      case "addIncome":
      case "createGroups":
      case "remove":
      case "draftItem":
      case "draftIncome":
      case "draftSpend":
      case "realMode":
      case "focus":
        return { bot: `[AÇÃO ${cmd.kind}] ${JSON.stringify(cmd)}`, rota: `acao:${cmd.kind}` };
      default: {
        const a: GenieAnswer | null = answer(cmd, this.snap, this.cdi);
        return { bot: a ? answerMarkdown(a) : `[sem resposta para ${cmd.kind}]`, rota: `consulta:${cmd.kind}` };
      }
    }
  }
}

export { normalize };

export type TurnoServidor = Turno & { acoes: string[] };

/**
 * Conversa pela rota /api/bot/chat, que o app Android e o iOS usam: mesma ordem de decisão da rota
 * (intenção, números da carteira, respostas locais), sem rede nem banco. Telas inteiras da carteira
 * (visão, rebalanceamento) aparecem só como "[tela: …]", porque dependem do snapshot real.
 */
export class SessaoServidor {
  private historico: { role: "user" | "assistant"; content: string }[] = [];

  /** `snapshot`: carteira real do banco (fixture); a visão da carteira sai montada de verdade, como na rota. */
  constructor(private ctx: BotPortfolioContext = CARTEIRA_TREINO, private rates: RatesLite = TAXAS_TREINO, private snapshot: UserSnapshot | null = null) {}

  async falar(fala: string): Promise<TurnoServidor> {
    this.historico.push({ role: "user", content: fala });
    const intent = detectIntent(fala);
    let bot = "";
    let rota = "";
    let acoes: string[] = [];
    if (PORTFOLIO_INTENTS.includes(intent)) {
      bot = this.snapshot && intent === "visao" ? msgToMarkdown(replyFor("visao", botContextFromSnapshot(this.snapshot), null)) : `[tela: ${intent}]`;
      rota = `tela:${intent}`;
    } else {
      const hit = intent === "help" && SOBRE_CARTEIRA.test(normText(fala)) ? localPortfolioHit(fala, this.ctx) : null;
      if (hit?.kind === "text") {
        bot = hit.text;
        rota = "carteira";
        acoes = (hit.actions ?? []).map((a) => (a.kind === "vender" ? `vender:${a.ticker}` : a.kind));
      } else if (hit?.kind === "intent" && PORTFOLIO_INTENTS.includes(hit.intent)) {
        bot = `[tela: ${hit.intent}]`;
        rota = `tela:${hit.intent}`;
      } else {
        const local = await localBotReply(this.historico, this.rates.cdiAnual, this.rates);
        bot = local.text;
        rota = local.answered ? "local" : "sem_resposta";
      }
    }
    this.historico.push({ role: "assistant", content: bot });
    return { fala, bot, rota, acoes };
  }
}

const normText = (raw: string) => raw.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "");

/** Snapshot mínimo da carteira de uma pessoa (sem banco), para testar a visão montada no servidor. */
export function snapshotTreino(over: Partial<UserSnapshot> = {}): UserSnapshot {
  const plan = buildRebalancePlan({ rows: [], profile: "moderado", aporte: 1000, gastoMensal: null });
  return {
    userId: "treino",
    nome: "Treino",
    profile: "moderado",
    profileDefinido: true,
    metaRenda: null,
    aporte: 1000,
    aporteOrigem: "padrao",
    gastoMensal: null,
    portfolio: null,
    plan,
    holdings: [],
    turbos: [],
    accounts: [
      { nome: "Conta corrente", instituicao: "Banco", grupo: "saldo", saldo: 14000, turbo: null, taxa: null },
      { nome: "Tesouro Selic", instituicao: "Tesouro", grupo: "tesouro", saldo: 7406.41, turbo: null, taxa: null },
    ],
    saldoEmConta: 14000,
    stocks: [],
    movements: [],
    alerts: [],
    proventos: [],
    raw: { accounts: [], investments: [], trades: [], proventos: [] },
    history: [],
    goal: null,
    rates: { selicAnual: 14.75, cdiAnual: 14.65, ipca12m: 4.4, updatedAt: "2026-12-04", source: "fallback" },
    curve: { selic: [14.75], cdi: [14.65], ipca: [4.4], source: "neutro" },
    geradoEm: "2026-12-04T12:00:00.000Z",
    ...over,
  } as UserSnapshot;
}
