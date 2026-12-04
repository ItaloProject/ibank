/** Regras de exibição dos parcelamentos: mês de cada parcela e registro de pagamentos. Sem acesso ao banco. */

const MESES = [
  "Janeiro", "Fevereiro", "Março", "Abril", "Maio", "Junho",
  "Julho", "Agosto", "Setembro", "Outubro", "Novembro", "Dezembro",
];

export interface ParcelaRef {
  installments: number;
  paid_installments: number;
  start_date: string | null;
}

/** Ano e mês (0-11) da 1ª parcela, aceitando "AAAA-MM-DD", ISO completo ou "AAAA-MM". */
function inicio(startDate: string | null): { year: number; month: number } | null {
  if (!startDate) return null;
  const match = /^(\d{4})-(\d{2})/.exec(String(startDate).trim());
  if (!match) return null;
  const month = Number(match[2]) - 1;
  if (month < 0 || month > 11) return null;
  return { year: Number(match[1]), month };
}

/**
 * Rótulo da parcela de índice `index` (0 = primeira): "Dezembro 2026" quando há data de início,
 * senão "1ª parcela", "2ª parcela"…
 */
export function parcelaLabel(startDate: string | null, index: number): string {
  const base = inicio(startDate);
  if (!base) return `${index + 1}ª parcela`;
  const total = base.year * 12 + base.month + index;
  return `${MESES[((total % 12) + 12) % 12]} ${Math.floor(total / 12)}`;
}

export interface RegistroPagamentos {
  /** Parcelas pagas, da mais recente para a mais antiga, já limitadas quando o histórico está fechado. */
  visiveis: string[];
  ocultos: number;
  /** Rótulo da última parcela paga (a que "Desfazer" desfaz). */
  ultimaPaga: string | null;
  /** Rótulo da próxima parcela a pagar; null quando quitado. */
  proxima: string | null;
}

export const HISTORICO_RESUMIDO = 3;

export function registroDePagamentos(plan: ParcelaRef, expandido: boolean): RegistroPagamentos {
  const pagas = Math.min(Math.max(plan.paid_installments, 0), plan.installments);
  const todas = Array.from({ length: pagas }, (_, i) => parcelaLabel(plan.start_date, i)).reverse();
  const visiveis = expandido ? todas : todas.slice(0, HISTORICO_RESUMIDO);
  return {
    visiveis,
    ocultos: todas.length - visiveis.length,
    ultimaPaga: todas[0] ?? null,
    proxima: pagas < plan.installments ? parcelaLabel(plan.start_date, pagas) : null,
  };
}

/** "Ver mais 1 pago" / "Ver mais 4 pagos". */
export function verMaisLabel(ocultos: number): string {
  return `Ver mais ${ocultos} ${ocultos === 1 ? "pago" : "pagos"}`;
}
