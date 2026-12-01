import { describe, expect, it } from "vitest";
import { assinarSessaoConta, lerSessaoConta } from "@/lib/conta-sessao";
import { assinarSessaoGarcom } from "@/lib/garcom-sessao";

describe("sessão da conta do cardápio", () => {
  it("lê de volta a conta assinada", async () => {
    const token = await assinarSessaoConta({ contaId: "c1", email: "primos@gmail.com", nome: "Primos" });
    expect(await lerSessaoConta(token)).toEqual({ kind: "conta", contaId: "c1", email: "primos@gmail.com", nome: "Primos" });
  });

  it("não aceita o token de um garçom como conta", async () => {
    const token = await assinarSessaoGarcom({ garcomId: "g1", slug: "dos-primos", nome: "Ana" });
    expect(await lerSessaoConta(token)).toBeNull();
  });

  it("não aceita token inválido", async () => {
    expect(await lerSessaoConta("token-qualquer")).toBeNull();
  });
});
