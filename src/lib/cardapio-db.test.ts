import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db", () => ({ default: vi.fn() }));

const original = process.env.CARDAPIO_DATABASE_URL;

beforeEach(() => {
  delete process.env.CARDAPIO_DATABASE_URL;
  delete (globalThis as { __cardapioSql?: unknown }).__cardapioSql;
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  if (original === undefined) delete process.env.CARDAPIO_DATABASE_URL;
  else process.env.CARDAPIO_DATABASE_URL = original;
  vi.restoreAllMocks();
});

describe("cardapio-db sem CARDAPIO_DATABASE_URL", () => {
  it("importar o módulo não lança", async () => {
    await expect(import("@/lib/cardapio-db")).resolves.toBeDefined();
  });

  it("a primeira query lança erro claro e loga", async () => {
    const { default: cardapioSql, CardapioDbNaoConfiguradaError } = await import("@/lib/cardapio-db");
    expect(() => cardapioSql`SELECT 1`).toThrow(CardapioDbNaoConfiguradaError);
    expect(console.error).toHaveBeenCalled();
  });

  it("a rota responde 500 com mensagem em vez de derrubar", async () => {
    const { default: cardapioSql } = await import("@/lib/cardapio-db");
    const { comBancoCardapio } = await import("@/lib/cardapio-handler");
    const handler = comBancoCardapio(async () => {
      await cardapioSql`SELECT 1`;
      return new Response("ok");
    });
    const res = await handler();
    expect(res.status).toBe(500);
    expect((await res.json()).error).toContain("CARDAPIO_DATABASE_URL");
  });

  it("outros erros continuam subindo", async () => {
    const { comBancoCardapio } = await import("@/lib/cardapio-handler");
    const handler = comBancoCardapio(async () => {
      throw new Error("falha real");
    });
    await expect(handler()).rejects.toThrow("falha real");
  });
});
