/**
 * Planos comerciais do MUVO.
 *
 * - gratuito: permanente, com limites (Play Store / freemium)
 * - teste: 3 dias com tudo liberado (entrada Google)
 * - assinante: pago, app completo sem bot, sem pesquisa de mercado com IA
 * - completo: pago, app + bot + pesquisa de mercado com IA
 *
 * Nomes que o usuário vê: Grátis, Teste grátis, Assinante e Completo. Toda mensagem de bloqueio
 * deve usar esses nomes (veja `upgradeMessage`).
 */

export const PLANO_GRATUITO = "gratuito";
export const PLANO_TESTE = "teste";
export const PLANO_ASSINANTE = "assinante";
export const PLANO_COMPLETO = "completo";

export type PlanId =
  | typeof PLANO_GRATUITO
  | typeof PLANO_TESTE
  | typeof PLANO_ASSINANTE
  | typeof PLANO_COMPLETO;

export type PlanLimits = {
  /** Grupos de planejamento. null = sem teto. */
  planGroups: number | null;
  /** Itens de planejamento por mês. null = sem teto. */
  planItemsPerMonth: number | null;
  /** Contas de investimento. null = sem teto. */
  investmentAccounts: number | null;
};

/** Cotas diárias por usuário (janela de 24h, contadas em `bot_usage`). 0 = recurso indisponível no plano. */
export type PlanQuotas = {
  /** Mensagens ao Assistente Muvo (motor determinístico, custo ~0). */
  botMessagesPerDay: number;
  /** Pesquisas na web do Muvo Gênio (cota gratuita única do Tavily, protegida também por teto global). */
  marketSearchesPerDay: number;
  /**
   * Turnos do agente com IA (LLM). Reservado: ainda não é consumido por nenhuma rota, porque o LLM
   * segue desligado em produção. Existe para o teto de custo já nascer definido por plano.
   */
  aiTurnsPerDay: number;
};

export type PlanEntitlements = {
  plan: PlanId;
  /** Acesso ao app (não fica na tela de bloqueio). */
  appAccess: boolean;
  /** Assistente Muvo, relatório e WhatsApp: planos Completo, Teste grátis e Admin. */
  bot: boolean;
  /** Pesquisa de mercado / análise com IA: mesmos planos do bot. */
  marketAi: boolean;
  /** Imposto de renda detalhado. */
  impostos: boolean;
  limits: PlanLimits;
  quotas: PlanQuotas;
  label: string;
};

const NO_QUOTAS: PlanQuotas = { botMessagesPerDay: 0, marketSearchesPerDay: 0, aiTurnsPerDay: 0 };

const COMPLETO_QUOTAS: PlanQuotas = { botMessagesPerDay: 60, marketSearchesPerDay: 10, aiTurnsPerDay: 40 };

/** Teste de 3 dias: mesmas mensagens do Completo (não custam nada), mas IA e pesquisa mais conservadoras. */
const TRIAL_QUOTAS: PlanQuotas = { botMessagesPerDay: 60, marketSearchesPerDay: 5, aiTurnsPerDay: 15 };

const UNLIMITED: PlanLimits = {
  planGroups: null,
  planItemsPerMonth: null,
  investmentAccounts: null,
};

const FREE_LIMITS: PlanLimits = {
  planGroups: 3,
  planItemsPerMonth: 20,
  investmentAccounts: 2,
};

const FULL_NO_BOT: PlanEntitlements = {
  plan: PLANO_ASSINANTE,
  appAccess: true,
  bot: false,
  marketAi: false,
  impostos: true,
  limits: UNLIMITED,
  quotas: NO_QUOTAS,
  label: "Assinante",
};

const FULL_WITH_BOT: PlanEntitlements = {
  plan: PLANO_COMPLETO,
  appAccess: true,
  bot: true,
  marketAi: true,
  impostos: true,
  limits: UNLIMITED,
  quotas: COMPLETO_QUOTAS,
  label: "Completo",
};

const FREE: PlanEntitlements = {
  plan: PLANO_GRATUITO,
  appAccess: true,
  bot: false,
  marketAi: false,
  impostos: false,
  limits: FREE_LIMITS,
  quotas: NO_QUOTAS,
  label: "Grátis",
};

const TRIAL: PlanEntitlements = {
  plan: PLANO_TESTE,
  appAccess: true,
  bot: true,
  marketAi: true,
  impostos: true,
  limits: UNLIMITED,
  quotas: TRIAL_QUOTAS,
  label: "Teste grátis",
};

export function normalizePlan(plan: string | null | undefined): PlanId {
  if (plan === PLANO_GRATUITO) return PLANO_GRATUITO;
  if (plan === PLANO_TESTE) return PLANO_TESTE;
  if (plan === PLANO_COMPLETO) return PLANO_COMPLETO;
  return PLANO_ASSINANTE;
}

/**
 * Direitos efetivos. Teste ativo = tudo liberado.
 * Assinante/completo pagos usam bot_enabled para o bot.
 */
export function entitlementsFor(row: {
  plan?: string | null;
  bot_enabled?: boolean | null;
  is_admin?: boolean | null;
  trialActive?: boolean;
}): PlanEntitlements {
  if (row.is_admin) {
    return { ...FULL_WITH_BOT, plan: PLANO_COMPLETO, label: "Admin" };
  }
  if (row.trialActive) {
    return TRIAL;
  }
  const plan = normalizePlan(row.plan);
  if (plan === PLANO_GRATUITO) return FREE;
  if (plan === PLANO_TESTE) {
    // Teste vencido ainda marcado como teste: sem acesso até Continuar grátis ou assinar.
    return { ...FREE, plan: PLANO_TESTE, appAccess: false, label: "Teste encerrado" };
  }
  if (plan === PLANO_COMPLETO || row.bot_enabled) {
    return FULL_WITH_BOT;
  }
  return FULL_NO_BOT;
}

export function freeLimitMessage(kind: keyof PlanLimits): string {
  const n = FREE_LIMITS[kind];
  const mapa: Record<keyof PlanLimits, string> = {
    planGroups: `No plano grátis você pode ter até ${n} grupos de planejamento. Assine para liberar sem limite.`,
    planItemsPerMonth: `No plano grátis o limite é ${n} itens de planejamento por mês. Assine para liberar sem limite.`,
    investmentAccounts: `No plano grátis você pode ter até ${n} contas de investimento. Assine para liberar sem limite.`,
  };
  return mapa[kind];
}

export type PaidFeature = "bot" | "marketAi" | "impostos";

const UPGRADE_MESSAGES: Record<PaidFeature, string> = {
  bot: "O Assistente Muvo faz parte do plano Completo.",
  marketAi: "A pesquisa de mercado com IA faz parte do plano Completo.",
  impostos: "O módulo de Imposto de Renda está nos planos Assinante e Completo.",
};

/** Mensagem de bloqueio com os nomes reais dos planos; igual em toda rota e na tela. */
export function upgradeMessage(feature: PaidFeature): string {
  return UPGRADE_MESSAGES[feature];
}
