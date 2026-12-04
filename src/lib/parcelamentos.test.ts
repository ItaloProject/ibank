import { describe, expect, it } from "vitest";
import { HISTORICO_RESUMIDO, parcelaLabel, registroDePagamentos, verMaisLabel } from "./parcelamentos";

describe("parcelaLabel", () => {
  it("usa o mês da parcela quando há data de início", () => {
    expect(parcelaLabel("2026-12-01", 0)).toBe("Dezembro 2026");
    expect(parcelaLabel("2026-12-01T00:00:00.000Z", 1)).toBe("Janeiro 2027");
    expect(parcelaLabel("2026-11", 14)).toBe("Janeiro 2028");
  });

  it("cai para o número da parcela sem data válida", () => {
    expect(parcelaLabel(null, 0)).toBe("1ª parcela");
    expect(parcelaLabel("", 2)).toBe("3ª parcela");
    expect(parcelaLabel("2026-13-01", 0)).toBe("1ª parcela");
  });
});

describe("registroDePagamentos", () => {
  const plan = { installments: 12, paid_installments: 5, start_date: "2026-01-10" };

  it("mostra as 3 mais recentes e conta as ocultas", () => {
    const r = registroDePagamentos(plan, false);
    expect(r.visiveis).toEqual(["Maio 2026", "Abril 2026", "Março 2026"]);
    expect(HISTORICO_RESUMIDO).toBe(3);
    expect(r.ocultos).toBe(2);
    expect(r.ultimaPaga).toBe("Maio 2026");
    expect(r.proxima).toBe("Junho 2026");
  });

  it("expandido mostra tudo", () => {
    const r = registroDePagamentos(plan, true);
    expect(r.visiveis).toHaveLength(5);
    expect(r.ocultos).toBe(0);
  });

  it("quitado não tem próxima parcela", () => {
    const r = registroDePagamentos({ ...plan, paid_installments: 12 }, false);
    expect(r.proxima).toBeNull();
    expect(r.ultimaPaga).toBe("Dezembro 2026");
  });

  it("sem pagamentos não há registro", () => {
    const r = registroDePagamentos({ ...plan, paid_installments: 0 }, false);
    expect(r.visiveis).toEqual([]);
    expect(r.ultimaPaga).toBeNull();
    expect(r.proxima).toBe("Janeiro 2026");
  });

  it("limita o contador ao total de parcelas", () => {
    expect(registroDePagamentos({ ...plan, paid_installments: 99 }, true).visiveis).toHaveLength(12);
  });
});

describe("verMaisLabel", () => {
  it("concorda no singular e no plural", () => {
    expect(verMaisLabel(1)).toBe("Ver mais 1 pago");
    expect(verMaisLabel(4)).toBe("Ver mais 4 pagos");
  });
});
