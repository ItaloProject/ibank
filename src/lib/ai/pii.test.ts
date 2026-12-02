import { describe, expect, it } from "vitest";
import { containsPii, firstName, redactNames, redactPii, sanitizePii } from "@/lib/ai/pii";

describe("sanitizador de PII", () => {
  it("troca CPF válido, com ou sem pontuação, e ignora números que não são CPF", () => {
    expect(redactPii("meu cpf é 529.982.247-25")).toBe("meu cpf é [CPF]");
    expect(redactPii("52998224725")).toBe("[CPF]");
    expect(redactPii("111.111.111-11")).toBe("111.111.111-11");
    expect(redactPii("123.456.789-00")).toBe("123.456.789-00");
  });

  it("troca CNPJ válido", () => {
    expect(redactPii("empresa 11.222.333/0001-81")).toBe("empresa [CNPJ]");
    expect(redactPii("11222333000181")).toBe("[CNPJ]");
  });

  it("troca e-mails", () => {
    const r = sanitizePii("fala com Ana.Silva+muvo@gmail.com.br ou joao@x.io");
    expect(r.text).toBe("fala com [EMAIL] ou [EMAIL]");
    expect(r.found).toEqual(["email"]);
  });

  it("troca telefones brasileiros em formatos comuns", () => {
    expect(redactPii("(11) 91234-5678")).toBe("[TELEFONE]");
    expect(redactPii("+55 11 91234-5678")).toBe("[TELEFONE]");
    expect(redactPii("11912345678")).toBe("[TELEFONE]");
    expect(redactPii("5511912345678")).toBe("[TELEFONE]");
    expect(redactPii("zap 21 98765-4321 obrigado")).toBe("zap [TELEFONE] obrigado");
    expect(redactPii("fixo (31) 3456-7890")).toBe("fixo [TELEFONE]");
  });

  it("troca cartão de crédito (Luhn) mas não valores nem números aleatórios", () => {
    expect(redactPii("cartão 4111 1111 1111 1111")).toBe("cartão [CARTAO]");
    expect(redactPii("4111111111111111")).toBe("[CARTAO]");
    expect(redactPii("1234567890123456")).toBe("1234567890123456");
  });

  it("troca chave Pix aleatória, chaves de API, tokens e senhas ditas no texto", () => {
    expect(redactPii("pix 123e4567-e89b-12d3-a456-426614174000")).toBe("pix [CHAVE_PIX]");
    expect(redactPii("minha chave sk-ant-abcdefghijklmnop1234")).toBe("minha chave [SEGREDO]");
    expect(redactPii("Authorization: Bearer abcdefghijklmnopqrstuvwxyz")).toBe("Authorization: [SEGREDO]");
    expect(redactPii("a senha é minhaSenha123")).toBe("a senha é [SEGREDO]");
    expect(redactPii("senha: abc123")).toBe("senha: [SEGREDO]");
  });

  it("não mexe em perguntas financeiras normais, valores em reais, prazos e tickers", () => {
    const frases = [
      "Quanto me rende os 4000 mil em 30 dias?",
      "quanto rende R$ 1.234.567,89 em 12 meses no CDB 100% do CDI",
      "tenho R$ 11.912.345,67 investidos",
      "meu aporte de 11999 reais",
      "comprei 100 cotas de HGLG11 e 200 de ITUB4",
      "CDI a 14,15% a.a. em 2027",
      "1000000000",
      "Qual a Selic de 12/2026?",
    ];
    for (const f of frases) expect(sanitizePii(f)).toEqual({ text: f, found: [] });
  });

  it("é idempotente e diz o que encontrou", () => {
    const uma = sanitizePii("ana@x.com 529.982.247-25 (11) 91234-5678");
    expect(uma.found.sort()).toEqual(["cpf", "email", "telefone"]);
    expect(sanitizePii(uma.text)).toEqual({ text: uma.text, found: [] });
    expect(containsPii("oi")).toBe(false);
    expect(containsPii("a@b.co")).toBe(true);
  });

  it("primeiro nome: só ele vai para o modelo", () => {
    expect(firstName("Maria da Silva Souza")).toBe("Maria");
    expect(firstName("  joão ")).toBe("joão");
    expect(firstName(null)).toBe("");
    expect(firstName("Ana123 Lima")).toBe("Ana");
  });

  it("troca sobrenomes conhecidos da conta e mantém o primeiro nome", () => {
    expect(redactNames("Maria Silva Souza pagou a conta de Souza", "Maria da Silva Souza")).toBe("Maria [NOME] [NOME] pagou a conta de [NOME]");
    expect(redactNames("Maria Silva", "Maria da Silva", { keepFirst: false })).toBe("[NOME] [NOME]");
    expect(redactNames("Silvana gastou", "Maria Silva")).toBe("Silvana gastou");
  });
});
