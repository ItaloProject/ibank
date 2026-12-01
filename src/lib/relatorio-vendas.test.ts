import { describe, expect, it } from "vitest";
import { mesValido, montarRelatorioVendas } from "@/lib/relatorio-vendas";

describe("mês do relatório", () => {
  it("aceita AAAA-MM, como o seletor de mês envia", () => {
    expect(mesValido("2026-12")).toBe(true);
    expect(mesValido("2027-01")).toBe(true);
  });

  it("recusa formatos e meses inválidos", () => {
    for (const mes of ["", "2026-13", "2026-00", "2026-1", "dezembro", "2026-12-01"]) expect(mesValido(mes)).toBe(false);
  });
});

const linha = (numero: number, pagamento: string, total: string, pagamento_status = "pendente") => ({
  numero,
  criado_em: "2026-12-01T14:31:00.000Z",
  modo: "entrega",
  pagamento,
  pagamento_status,
  total,
});

describe("relatório de vendas", () => {
  it("soma os pedidos e separa por forma de pagamento", () => {
    const { pedidos, resumo } = montarRelatorioVendas([
      linha(26, "Dinheiro", "43.00"),
      linha(27, "Pix", "48.00", "pago"),
      linha(28, "Dinheiro", "33.50"),
    ]);
    expect(pedidos).toHaveLength(3);
    expect(resumo.quantidade).toBe(3);
    expect(resumo.total).toBe(124.5);
    expect(resumo.ticket_medio).toBe(41.5);
    expect(resumo.por_pagamento).toEqual([
      { forma: "Dinheiro", quantidade: 2, total: 76.5 },
      { forma: "Pix", quantidade: 1, total: 48 },
    ]);
  });

  it("marca o Pix confirmado e deixa as outras formas sem marcação", () => {
    const { pedidos } = montarRelatorioVendas([linha(1, "Pix", "10.00", "pago"), linha(2, "Pix", "10.00"), linha(3, "Cartão de crédito", "10.00")]);
    expect(pedidos.map((p) => p.pix_confirmado)).toEqual([true, false, null]);
  });

  it("mês sem vendas devolve tudo zerado", () => {
    expect(montarRelatorioVendas([]).resumo).toEqual({ quantidade: 0, total: 0, ticket_medio: 0, por_pagamento: [] });
  });
});
