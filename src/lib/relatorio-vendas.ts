/** Pedido finalizado, como vem do banco, para o relatório de vendas do mês */
export type LinhaVenda = {
  numero: number | string;
  criado_em: string | Date;
  modo: string;
  pagamento: string;
  pagamento_status: string;
  total: number | string;
};

export type VendaRelatorio = {
  numero: number;
  data: string;
  modo: string;
  pagamento: string;
  /** Só para Pix: se a pizzaria já confirmou o recebimento; null nas outras formas */
  pix_confirmado: boolean | null;
  total: number;
};

export type ResumoVendas = {
  quantidade: number;
  total: number;
  ticket_medio: number;
  por_pagamento: { forma: string; quantidade: number; total: number }[];
};

const reais = (valor: number) => Math.round(valor * 100) / 100;

/** Mês do relatório no formato AAAA-MM, com mês de 01 a 12 */
export function mesValido(mes: string): boolean {
  return /^\d{4}-(0[1-9]|1[0-2])$/.test(mes);
}

/** Monta o relatório de vendas: cada pedido finalizado e os totais, também por forma de pagamento */
export function montarRelatorioVendas(linhas: LinhaVenda[]): { pedidos: VendaRelatorio[]; resumo: ResumoVendas } {
  const pedidos = linhas.map((l) => ({
    numero: Number(l.numero),
    data: new Date(l.criado_em).toISOString(),
    modo: l.modo,
    pagamento: l.pagamento || "Não informado",
    pix_confirmado: l.pagamento === "Pix" ? l.pagamento_status === "pago" : null,
    total: reais(Number(l.total)),
  }));

  const formas = new Map<string, { quantidade: number; total: number }>();
  for (const p of pedidos) {
    const atual = formas.get(p.pagamento) ?? { quantidade: 0, total: 0 };
    formas.set(p.pagamento, { quantidade: atual.quantidade + 1, total: reais(atual.total + p.total) });
  }

  const total = reais(pedidos.reduce((soma, p) => soma + p.total, 0));
  return {
    pedidos,
    resumo: {
      quantidade: pedidos.length,
      total,
      ticket_medio: pedidos.length > 0 ? reais(total / pedidos.length) : 0,
      por_pagamento: [...formas.entries()].map(([forma, v]) => ({ forma, ...v })).sort((a, b) => b.total - a.total),
    },
  };
}
